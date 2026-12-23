import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  enqueueGdriveCloudBackup,
  getGoogleDriveAccessToken,
  uploadCloudAlbumSnapshotToGdrive,
  type CloudAlbumBackupSnapshot,
} from './gdrive-backup.js';
import type { TaskQueue } from '../infra/task-queue.js';

describe('gdrive-backup (v2 Cloudflare R2 + Google Drive reuse)', () => {
  it('exchanges OAuth2 refresh token for access token cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ access_token: 'ya29.test-token' }), {
        status: 200,
      }),
    );

    const token = await getGoogleDriveAccessToken(
      {
        folderId: 'root-folder-1',
        oauthClientId: 'client-id',
        oauthClientSecret: 'client-secret',
        oauthRefreshToken: 'refresh-token',
      },
      fetchMock,
    );

    expect(token).toBe('ya29.test-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://oauth2.googleapis.com/token');
  });

  it('rejects service account keys with non-Google token_uri', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const saJson = JSON.stringify({
      client_email: 'backup@example.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: 'https://evil.example.test/oauth/token',
    });
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      getGoogleDriveAccessToken(
        {
          folderId: 'root-folder-1',
          serviceAccountJsonBase64: Buffer.from(saJson, 'utf8').toString('base64'),
        },
        fetchMock,
      ),
    ).rejects.toThrow('Unexpected Google Service Account token_uri');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates monthly subfolder and uploads idempotent cloud album snapshot', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. OAuth refresh
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'ya29.token' }), {
          status: 200,
        }),
      )
      // 2. Monthly subfolder lookup -> not found
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [] }), { status: 200 }),
      )
      // 3. Monthly subfolder create
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'month-folder-2026-12' }), {
          status: 200,
        }),
      )
      // 4. Snapshot file lookup -> not found
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [] }), { status: 200 }),
      )
      // 5. Multipart upload create
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'drive-file-1' }), { status: 200 }),
      );

    const snapshot: CloudAlbumBackupSnapshot = {
      schemaVersion: 'v2.0',
      organizationId: 'org-1',
      storageDriver: 's3',
      generatedAt: '2026-12-19T12:00:00.000Z',
      counts: { folders: 1, albums: 2, media: 5 },
      folders: [],
      albums: [],
      media: [],
    };

    const result = await uploadCloudAlbumSnapshotToGdrive({
      snapshot,
      config: {
        folderId: 'root-folder-1',
        oauthClientId: 'cid',
        oauthClientSecret: 'csec',
        oauthRefreshToken: 'rtok',
      },
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      fileName: 'album-cloud-snapshot-2026-12-19.json',
      monthKey: '2026-12',
      folderCount: 1,
      albumCount: 2,
      mediaCount: 5,
      backedUpAt: '2026-12-19T12:00:00.000Z',
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('enqueues idempotent gdrive-cloud-backup task', async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const queue = { enqueue } as unknown as TaskQueue;

    await enqueueGdriveCloudBackup(queue, 'org-1', '2026-12-19');

    expect(enqueue).toHaveBeenCalledWith({
      organizationId: 'org-1',
      kind: 'report',
      payload: {
        task: 'gdrive-cloud-backup',
        organizationId: 'org-1',
        versionTag: '2026-12-19',
      },
      idempotencyKey: 'gdrive-cloud-backup:org-1:2026-12-19',
      maxAttempts: 5,
    });
  });
});
