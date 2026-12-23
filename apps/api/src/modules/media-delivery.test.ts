import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

const {
  orgId,
  publicMediaId,
  privateMediaId,
  publicAlbumId,
  privateAlbumId,
  hasPrivateAccessMock,
} = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  publicMediaId: '11111111-1111-4111-8111-111111111111',
  privateMediaId: '22222222-2222-4222-8222-222222222222',
  publicAlbumId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  privateAlbumId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  hasPrivateAccessMock: vi.fn().mockResolvedValue(true),
}));

vi.mock('./private-album-shares.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./private-album-shares.js')>();
  return {
    ...actual,
    hasPrivateAlbumAccess: hasPrivateAccessMock,
  };
});

import { buildApp } from '../app.js';
import {
  albums,
  folders,
  media,
  organizations,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  LocalStorageAdapter,
  type StorageAdapter,
} from '../infra/storage.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

function createMediaDeliveryDatabase(options: {
  mediaRecord: typeof media.$inferSelect;
  albumVisibility: 'public' | 'private';
  allowDownload?: boolean;
}): Database {
  return {
    select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        if (table === organizations) {
          return createChain([{ id: orgId }]);
        }
        if (table === media) {
          return createChain([options.mediaRecord]);
        }
        if (table === albums) {
          if (projection && 'organizationId' in projection && !('visibility' in projection)) {
            return createChain([{ organizationId: orgId }]);
          }
          return createChain([
            {
              id:
                options.albumVisibility === 'public'
                  ? publicAlbumId
                  : privateAlbumId,
              allowDownload: options.allowDownload ?? true,
              visibility: options.albumVisibility,
              chainPublic: options.albumVisibility === 'public',
            },
          ]);
        }
        if (table === folders) {
          return createChain([]);
        }
        if (table === storeSettings) {
          return createChain([{ key: 'featureFlags', value: { downloads: true } }]);
        }
        return createChain([]);
      },
    })),
  } as unknown as Database;
}

describe('GET /media/:id/:variant local Range & R2 edge/Presigned routing', () => {
  it('serves 200, 206 Partial Content, and 416 Range Not Satisfiable in local mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-media-range-'));
    try {
      const storage = new LocalStorageAdapter(root);
      await storage.put({
        key: `media/${publicMediaId}/video.mp4`,
        body: Readable.from(['0123456789ABCDEF']),
        contentLength: 16,
        contentType: 'video/mp4',
      });
      const database = createMediaDeliveryDatabase({
        albumVisibility: 'public',
        mediaRecord: {
          id: publicMediaId,
          organizationId: orgId,
          kind: 'video',
          storageKey: `media/${publicMediaId}/original.mp4`,
          originalName: 'demo.mp4',
          mimeType: 'video/mp4',
          byteSize: 16,
          sha256: '0'.repeat(64),
          width: 720,
          height: 1280,
          copyText: null,
          sortOrder: 0,
          publicationStatus: 'published',
          processingStatus: 'ready',
          processingError: null,
          deletedAt: null,
          createdAt: new Date(),
        },
      });
      const app = buildApp({
        appOrigin: 'https://album.example.test',
        publicBaseUrl: 'https://album.example.test',
        database,
        maxUploadBytes: 1024 * 1024,
        mediaRoot: root,
        storageAdapter: storage,
      });

      const fullRes = await app.inject({
        method: 'GET',
        url: `/media/${publicMediaId}/medium`,
      });
      expect(fullRes.statusCode).toBe(200);
      expect(fullRes.headers['accept-ranges']).toBe('bytes');
      expect(fullRes.headers['content-length']).toBe('16');
      expect(fullRes.headers['cache-control']).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(fullRes.body).toBe('0123456789ABCDEF');

      const partialRes = await app.inject({
        method: 'GET',
        url: `/media/${publicMediaId}/medium`,
        headers: { range: 'bytes=4-7' },
      });
      expect(partialRes.statusCode).toBe(206);
      expect(partialRes.headers['accept-ranges']).toBe('bytes');
      expect(partialRes.headers['content-range']).toBe('bytes 4-7/16');
      expect(partialRes.headers['content-length']).toBe('4');
      expect(partialRes.body).toBe('4567');

      const outOfRangeRes = await app.inject({
        method: 'GET',
        url: `/media/${publicMediaId}/medium`,
        headers: { range: 'bytes=999-' },
      });
      expect(outOfRangeRes.statusCode).toBe(416);
      expect(outOfRangeRes.headers['content-range']).toBe('bytes */16');

      await app.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('routes public variants to R2 Worker, and routes private albums & originals to short-lived Presigned URLs', async () => {
    const objects = new Set([
      `media/${publicMediaId}/medium.webp`,
      `media/${publicMediaId}/original.jpg`,
      `media/${privateMediaId}/medium.webp`,
    ]);
    const copied: Array<[string, string]> = [];
    const signedCalls: Array<{ key: string; expiresInSeconds?: number }> = [];

    const mockS3Storage: StorageAdapter = {
      put: async () => undefined,
      openRead: () => Readable.from([]),
      openReadRange: () => Readable.from([]),
      stat: async (key) => (objects.has(key) ? { size: 128 } : null),
      delete: async (key) => {
        objects.delete(key);
      },
      exists: async (key) => objects.has(key),
      deletePrefix: async () => undefined,
      copyObject: async (src, dst) => {
        copied.push([src, dst]);
        objects.add(dst);
      },
      getSignedUrl: async (key, opts) => {
        signedCalls.push({ key, expiresInSeconds: opts?.expiresInSeconds });
        return `https://acct.r2.cloudflarestorage.com/album-private/${key}?X-Amz-Expires=${opts?.expiresInSeconds ?? 120}`;
      },
    };

    const publicDb = createMediaDeliveryDatabase({
      albumVisibility: 'public',
      allowDownload: true,
      mediaRecord: {
        id: publicMediaId,
        organizationId: orgId,
        kind: 'image',
        storageKey: `media/${publicMediaId}/original.jpg`,
        originalName: 'look.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        sha256: '1'.repeat(64),
        width: 800,
        height: 800,
        copyText: null,
        sortOrder: 0,
        publicationStatus: 'published',
        processingStatus: 'ready',
        processingError: null,
        deletedAt: null,
        createdAt: new Date(),
      },
    });

    const publicApp = buildApp({
      appOrigin: 'https://album.example.test',
      publicBaseUrl: 'https://album.example.test',
      database: publicDb,
      maxUploadBytes: 1024 * 1024,
      mediaRoot: '/tmp/unused',
      storageAdapter: mockS3Storage,
      r2PublicWorkerOrigin: 'https://media.example.test',
      r2PresignedUrlTtlSeconds: 120,
    });

    const workerRedirect = await publicApp.inject({
      method: 'GET',
      url: `/media/${publicMediaId}/medium`,
    });
    expect(workerRedirect.statusCode).toBe(302);
    expect(workerRedirect.headers.location).toBe(
      `https://media.example.test/public/media/${publicMediaId}/medium.webp`,
    );
    expect(copied).toEqual([
      [
        `media/${publicMediaId}/medium.webp`,
        `public/media/${publicMediaId}/medium.webp`,
      ],
    ]);

    const originalRedirect = await publicApp.inject({
      method: 'GET',
      url: `/media/${publicMediaId}/original`,
    });
    expect(originalRedirect.statusCode).toBe(302);
    expect(originalRedirect.headers.location).toContain(
      `https://acct.r2.cloudflarestorage.com/album-private/media/${publicMediaId}/original.jpg`,
    );
    expect(originalRedirect.headers.location).not.toContain('media.example.test');
    expect(originalRedirect.headers['cache-control']).toBe('private, no-store');
    expect(originalRedirect.headers['referrer-policy']).toBe('no-referrer');
    await publicApp.close();

    // 私密相册变体：强制 302 短时 Presigned URL（严禁走公开 Worker 域）
    const privateDb = createMediaDeliveryDatabase({
      albumVisibility: 'private',
      mediaRecord: {
        id: privateMediaId,
        organizationId: orgId,
        kind: 'image',
        storageKey: `media/${privateMediaId}/original.jpg`,
        originalName: 'vip.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        sha256: '2'.repeat(64),
        width: 800,
        height: 800,
        copyText: null,
        sortOrder: 0,
        publicationStatus: 'published',
        processingStatus: 'ready',
        processingError: null,
        deletedAt: null,
        createdAt: new Date(),
      },
    });
    const privateApp = buildApp({
      appOrigin: 'https://album.example.test',
      publicBaseUrl: 'https://album.example.test',
      database: privateDb,
      maxUploadBytes: 1024 * 1024,
      mediaRoot: '/tmp/unused',
      storageAdapter: mockS3Storage,
      r2PublicWorkerOrigin: 'https://media.example.test',
      r2PresignedUrlTtlSeconds: 150,
    });
    const privateRedirect = await privateApp.inject({
      method: 'GET',
      url: `/media/${privateMediaId}/medium`,
    });
    expect(privateRedirect.statusCode).toBe(302);
    expect(privateRedirect.headers.location).toContain(
      `https://acct.r2.cloudflarestorage.com/album-private/media/${privateMediaId}/medium.webp?X-Amz-Expires=150`,
    );
    expect(privateRedirect.headers.location).not.toContain('media.example.test');
    expect(privateRedirect.headers['cache-control']).toBe('private, no-store');
    expect(privateRedirect.headers.vary).toBe('Cookie');
    await privateApp.close();
  });
});
