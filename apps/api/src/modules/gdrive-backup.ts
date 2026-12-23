import { createSign, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { albums, folders, media } from '../db/schema.js';
import { sendLocalizedError } from '../i18n/index.js';
import type { Database } from '../infra/database.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import {
  sendFeishuWebhookMessage,
  type FeishuWebhookConfig,
} from './feishu-webhook.js';

export interface GdriveBackupConfig {
  folderId: string;
  serviceAccountJsonBase64?: string;
  serviceAccountKeyFile?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  oauthRefreshToken?: string;
}

export interface CloudAlbumBackupSnapshot {
  schemaVersion: 'v2.0';
  organizationId: string;
  storageDriver: string;
  generatedAt: string;
  counts: {
    folders: number;
    albums: number;
    media: number;
  };
  folders: Array<{
    id: string;
    parentId: string | null;
    slug: string;
    name: unknown;
    visibility: string;
    isPinned: boolean;
    sortOrder: number;
    createdAt: string;
  }>;
  albums: Array<{
    id: string;
    folderId: string | null;
    slug: string;
    title: string;
    status: string;
    visibility: string;
    coverMediaId: string | null;
    isPinned: boolean;
    sortOrder: number;
    createdAt: string;
  }>;
  media: Array<{
    id: string;
    storageKey: string;
    originalName: string;
    kind: string;
    mimeType: string;
    byteSize: number;
    width: number;
    height: number;
    sha256: string;
    createdAt: string;
  }>;
}

export interface GdriveBackupResult {
  fileName: string;
  monthKey: string;
  folderCount: number;
  albumCount: number;
  mediaCount: number;
  backedUpAt: string;
}

const GOOGLE_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function encodeBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** 从 Service Account（Base64 JSON 或只读密钥文件）或 OAuth2 Refresh Token 换取 Google Drive Access Token。 */
export async function getGoogleDriveAccessToken(
  config: GdriveBackupConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (config.serviceAccountJsonBase64 || config.serviceAccountKeyFile) {
    const rawJson = config.serviceAccountJsonBase64
      ? Buffer.from(config.serviceAccountJsonBase64, 'base64').toString('utf8')
      : await readFile(config.serviceAccountKeyFile!, 'utf8');
    const sa = JSON.parse(rawJson) as {
      client_email?: string;
      private_key?: string;
      token_uri?: string;
    };
    if (!sa.client_email || !sa.private_key) {
      throw new Error('Invalid Google Service Account key payload');
    }
    const tokenUri = GOOGLE_OAUTH_TOKEN_URI;
    if (sa.token_uri && sa.token_uri !== tokenUri) {
      throw new Error('Unexpected Google Service Account token_uri');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = encodeBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = encodeBase64Url(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/drive.file',
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const unsigned = `${header}.${claims}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = encodeBase64Url(signer.sign(sa.private_key));
    const response = await fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Google OAuth token exchange failed (${response.status})`);
    }
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new Error('Google OAuth response missing access_token');
    }
    return data.access_token;
  }

  if (
    config.oauthClientId &&
    config.oauthClientSecret &&
    config.oauthRefreshToken
  ) {
    const response = await fetchImpl(GOOGLE_OAUTH_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.oauthClientId,
        client_secret: config.oauthClientSecret,
        refresh_token: config.oauthRefreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Google OAuth refresh failed (${response.status})`);
    }
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new Error('Google OAuth refresh missing access_token');
    }
    return data.access_token;
  }

  throw new Error('Google Drive credentials are not configured');
}

export async function ensureGdriveSubfolder(
  accessToken: string,
  parentFolderId: string,
  folderName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const safeParent = parentFolderId.replace(/'/g, "\\'");
  const safeName = folderName.replace(/'/g, "\\'");
  const query = `name='${safeName}' and '${safeParent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const listRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!listRes.ok) {
    throw new Error(`Google Drive folder lookup failed (${listRes.status})`);
  }
  const listed = (await listRes.json()) as { files?: Array<{ id?: string }> };
  if (listed.files?.[0]?.id) return listed.files[0].id;

  const createRes = await fetchImpl(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentFolderId],
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!createRes.ok) {
    throw new Error(`Google Drive folder creation failed (${createRes.status})`);
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) throw new Error('Google Drive folder creation missing id');
  return created.id;
}

/** 构造 v2 云相册目录、相册与 R2 媒体索引快照，用于上传至 Google Drive。 */
export async function buildCloudAlbumBackupSnapshot(
  database: Database,
  organizationId: string,
  storageDriver = 's3',
): Promise<CloudAlbumBackupSnapshot> {
  const [folderRows, albumRows, mediaRows] = await Promise.all([
    database
      .select()
      .from(folders)
      .where(
        and(eq(folders.organizationId, organizationId), isNull(folders.deletedAt)),
      ),
    database
      .select()
      .from(albums)
      .where(
        and(eq(albums.organizationId, organizationId), isNull(albums.deletedAt)),
      ),
    database
      .select()
      .from(media)
      .where(
        and(eq(media.organizationId, organizationId), isNull(media.deletedAt)),
      ),
  ]);

  return {
    schemaVersion: 'v2.0',
    organizationId,
    storageDriver,
    generatedAt: new Date().toISOString(),
    counts: {
      folders: folderRows.length,
      albums: albumRows.length,
      media: mediaRows.length,
    },
    folders: folderRows.map((row) => ({
      id: row.id,
      parentId: row.parentId,
      slug: row.slug,
      name: row.name,
      visibility: row.visibility,
      isPinned: row.isPinned,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt.toISOString(),
    })),
    albums: albumRows.map((row) => ({
      id: row.id,
      folderId: row.folderId,
      slug: row.slug,
      title: row.title,
      status: row.status,
      visibility: row.visibility,
      coverMediaId: row.coverMediaId,
      isPinned: row.isPinned,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt.toISOString(),
    })),
    media: mediaRows.map((row) => ({
      id: row.id,
      storageKey: row.storageKey,
      originalName: row.originalName,
      kind: row.kind,
      mimeType: row.mimeType,
      byteSize: row.byteSize,
      width: row.width,
      height: row.height,
      sha256: row.sha256,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/** 按 YYYY-MM/album-cloud-snapshot-<YYYY-MM-DD>.json 幂等写入或更新 Google Drive 云端快照。 */
export async function uploadCloudAlbumSnapshotToGdrive(options: {
  snapshot: CloudAlbumBackupSnapshot;
  config: GdriveBackupConfig;
  fetchImpl?: typeof fetch;
}): Promise<GdriveBackupResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const accessToken = await getGoogleDriveAccessToken(options.config, fetchImpl);
  const dateKey = options.snapshot.generatedAt.slice(0, 10);
  const monthKey = options.snapshot.generatedAt.slice(0, 7);
  const monthFolderId = await ensureGdriveSubfolder(
    accessToken,
    options.config.folderId,
    monthKey,
    fetchImpl,
  );
  const fileName = `album-cloud-snapshot-${dateKey}.json`;
  const searchQuery = `name='${fileName}' and '${monthFolderId}' in parents and trashed=false`;
  const searchRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(searchQuery)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!searchRes.ok) {
    throw new Error(`Google Drive file search failed (${searchRes.status})`);
  }
  const existing = (await searchRes.json()) as {
    files?: Array<{ id?: string }>;
  };
  const jsonContent = `${JSON.stringify(options.snapshot, null, 2)}\n`;
  const existingFileId = existing.files?.[0]?.id;

  if (existingFileId) {
    const updateRes = await fetchImpl(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json; charset=UTF-8',
        },
        body: jsonContent,
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!updateRes.ok) {
      throw new Error(`Google Drive file update failed (${updateRes.status})`);
    }
  } else {
    const boundary = `ac_gdrive_${randomUUID()}`;
    const multipartBody = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify({
        name: fileName,
        parents: [monthFolderId],
        mimeType: 'application/json',
      }),
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      jsonContent,
      `--${boundary}--`,
    ].join('\r\n');

    const uploadRes = await fetchImpl(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!uploadRes.ok) {
      throw new Error(`Google Drive file create failed (${uploadRes.status})`);
    }
  }

  return {
    fileName,
    monthKey,
    folderCount: options.snapshot.counts.folders,
    albumCount: options.snapshot.counts.albums,
    mediaCount: options.snapshot.counts.media,
    backedUpAt: options.snapshot.generatedAt,
  };
}

export async function enqueueGdriveCloudBackup(
  taskQueue: TaskQueue | undefined,
  organizationId: string,
  versionTag: string,
): Promise<void> {
  if (!taskQueue) return;
  await taskQueue.enqueue({
    organizationId,
    kind: 'report',
    payload: {
      task: 'gdrive-cloud-backup',
      organizationId,
      versionTag,
    },
    idempotencyKey: `gdrive-cloud-backup:${organizationId}:${versionTag}`,
    maxAttempts: 5,
  });
}

/** 脱敏提取 Google Drive 备份失败原因，避免将本地密钥路径或底层异常原文推送至飞书。 */
function formatSafeGdriveErrorReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const statusMatch = /(?:HTTP\s+|status\s*[:=]?\s*)(\d{3})/i.exec(raw);
  if (statusMatch) return `HTTP ${statusMatch[1]}`;
  if (error instanceof SyntaxError || /\bJSON\b/i.test(raw)) {
    return 'invalid JSON configuration or response';
  }
  if (/\b(ENOENT|EACCES|EPERM)\b/.test(raw)) {
    return 'credential file unreadable';
  }
  return 'unexpected error (see server logs)';
}

export async function runGdriveCloudBackupTask(options: {
  database: Database;
  task: TaskRecord;
  config?: GdriveBackupConfig;
  storageDriver?: string;
  feishuWebhook?: FeishuWebhookConfig;
  storeName?: string;
  assertLease: () => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  await options.assertLease();
  if (!options.config?.folderId) return;
  const organizationId =
    typeof options.task.payload.organizationId === 'string'
      ? options.task.payload.organizationId
      : options.task.organizationId;
  if (!organizationId) return;

  const storeLabel = options.storeName?.trim() || 'Album Cloud';
  try {
    const snapshot = await buildCloudAlbumBackupSnapshot(
      options.database,
      organizationId,
      options.storageDriver,
    );
    const result = await uploadCloudAlbumSnapshotToGdrive({
      snapshot,
      config: options.config,
      fetchImpl: options.fetchImpl,
    });
    if (options.feishuWebhook?.webhookUrl) {
      await sendFeishuWebhookMessage(
        options.feishuWebhook,
        `[${storeLabel}] Google Drive 云端快照备份成功：${result.monthKey}/${result.fileName}（文件夹 ${result.folderCount} · 相册 ${result.albumCount} · 媒体 ${result.mediaCount}）`,
        options.fetchImpl,
      ).catch(() => undefined);
    }
  } catch (error) {
    if (options.feishuWebhook?.webhookUrl) {
      await sendFeishuWebhookMessage(
        options.feishuWebhook,
        `[${storeLabel}] Google Drive 云端快照备份失败：${formatSafeGdriveErrorReason(error)}`,
        options.fetchImpl,
      ).catch(() => undefined);
    }
    throw error;
  }
}

/** 注册商家端手动触发 Google Drive 云端快照备份接口。 */
export function registerGdriveBackupRoutes(
  app: FastifyInstance,
  options: {
    database: Database;
    appOrigin?: string;
    gdriveBackup?: GdriveBackupConfig;
    storageDriver?: string;
    feishuWebhook?: FeishuWebhookConfig;
    storeName?: string;
    fetchImpl?: typeof fetch;
  },
): void {
  const trustedOrigin = requireTrustedAppOrigin(options.appOrigin);

  app.post('/api/v1/admin/backups/gdrive/snapshot', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'settings.write',
    );
    if (!admin) return;
    if (!options.gdriveBackup?.folderId) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'GDRIVE_BACKUP_UNCONFIGURED',
        messageKey: 'api.gdrive.unconfigured',
        requestId: request.id,
      });
      return;
    }
    const storeLabel = options.storeName?.trim() || 'Album Cloud';
    try {
      const snapshot = await buildCloudAlbumBackupSnapshot(
        options.database,
        admin.organizationId!,
        options.storageDriver,
      );
      const result = await uploadCloudAlbumSnapshotToGdrive({
        snapshot,
        config: options.gdriveBackup,
        fetchImpl: options.fetchImpl,
      });
      if (options.feishuWebhook?.webhookUrl) {
        await sendFeishuWebhookMessage(
          options.feishuWebhook,
          `[${storeLabel}] 手动触发 Google Drive 云端快照备份成功：${result.monthKey}/${result.fileName}（文件夹 ${result.folderCount} · 相册 ${result.albumCount} · 媒体 ${result.mediaCount}）`,
          options.fetchImpl,
        ).catch(() => undefined);
      }
      return reply.code(200).send({ data: { ok: true, ...result } });
    } catch (error) {
      request.log.warn({ err: error }, 'Google Drive cloud backup snapshot failed');
      if (options.feishuWebhook?.webhookUrl) {
        await sendFeishuWebhookMessage(
          options.feishuWebhook,
          `[${storeLabel}] 手动触发 Google Drive 云端快照备份失败：${formatSafeGdriveErrorReason(error)}`,
          options.fetchImpl,
        ).catch(() => undefined);
      }
      sendLocalizedError(reply, {
        status: 502,
        code: 'GDRIVE_BACKUP_FAILED',
        messageKey: 'api.gdrive.backupFailed',
        requestId: request.id,
      });
      return;
    }
  });
}
