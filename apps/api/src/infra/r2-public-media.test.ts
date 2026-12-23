import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  albums,
  folders,
  media,
  storeSettings,
} from '../db/schema.js';
import type { Database } from './database.js';
import {
  listPublicEdgeVariants,
  purgeCloudflareEdgeCache,
  syncMediaPublicEdgeVisibility,
  toPublicEdgeKey,
} from './r2-public-media.js';
import type { StorageAdapter } from './storage.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('r2-public-media helpers and Cloudflare Worker', () => {
  it('blocks original objects from entering the public R2 prefix', () => {
    expect(toPublicEdgeKey('media/abc/medium.webp')).toBe(
      'public/media/abc/medium.webp',
    );
    expect(() => toPublicEdgeKey('media/abc/original.jpg')).toThrow(
      'Only non-original media variants may enter public R2 prefix',
    );
    expect(() => toPublicEdgeKey('private/abc/medium.webp')).toThrow(
      'Only non-original media variants may enter public R2 prefix',
    );

    expect(
      listPublicEdgeVariants({
        storageKey: 'media/abc/original.jpg',
        kind: 'image',
      }).map((entry) => entry.publicKey),
    ).toEqual(['public/media/abc/thumbnail.webp', 'public/media/abc/medium.webp']);
    expect(
      listPublicEdgeVariants({
        storageKey: 'media/vid/original.mp4',
        kind: 'video',
      }).map((entry) => entry.publicKey),
    ).toEqual(['public/media/vid/poster.webp', 'public/media/vid/video.mp4']);
  });

  it('chunks Cloudflare Cache Purge requests by 30 URLs and validates response status', async () => {
    const requests: Array<{ url: string; body: { files: string[] }; auth: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? '{}')) as { files: string[] },
        auth: (init?.headers as Record<string, string>)?.Authorization ?? '',
      });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const urls = Array.from(
      { length: 35 },
      (_, idx) => `https://media.example.com/public/media/id-${idx}/medium.webp`,
    );
    const purged = await purgeCloudflareEdgeCache(
      { zoneId: 'zone-1', purgeToken: 'secret-token' },
      [...urls, urls[0]!],
      mockFetch as unknown as typeof fetch,
    );

    expect(purged).toHaveLength(35);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.body.files).toHaveLength(30);
    expect(requests[1]?.body.files).toHaveLength(5);
    expect(requests[0]?.auth).toBe('Bearer secret-token');
    expect(requests[0]?.url).toBe(
      'https://api.cloudflare.com/client/v4/zones/zone-1/purge_cache',
    );
  });

  it('publishes variants to public/ prefix and deletes + purges edge cache when album turns private', async () => {
    const mediaId = '11111111-1111-4111-8111-111111111111';
    const orgId = '00000000-0000-4000-8000-000000000001';
    let isPublic = true;
    const objects = new Map<string, string>([
      [`media/${mediaId}/thumbnail.webp`, 'thumb'],
      [`media/${mediaId}/medium.webp`, 'med'],
      [`media/${mediaId}/original.jpg`, 'orig'],
    ]);

    const storage: StorageAdapter = {
      put: async () => undefined,
      openRead: (key) => Readable.from([objects.get(key) ?? '']),
      openReadRange: (key) => Readable.from([objects.get(key) ?? '']),
      stat: async (key) =>
        objects.has(key) ? { size: objects.get(key)!.length } : null,
      delete: async (key) => {
        objects.delete(key);
      },
      exists: async (key) => objects.has(key),
      deletePrefix: async (prefix) => {
        for (const key of Array.from(objects.keys())) {
          if (key.startsWith(`${prefix.replace(/\/+$/, '')}/`)) {
            objects.delete(key);
          }
        }
      },
      copyObject: async (src, dst) => {
        const val = objects.get(src);
        if (val !== undefined) objects.set(dst, val);
      },
    };

    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === media) {
            return createChain([
              {
                id: mediaId,
                kind: 'image',
                storageKey: `media/${mediaId}/original.jpg`,
                publicationStatus: 'published',
                processingStatus: 'ready',
                deletedAt: null,
              },
            ]);
          }
          if (table === albums) {
            return createChain(
              isPublic ? [{ coverMediaId: mediaId, itemMediaId: null }] : [],
            );
          }
          if (table === folders) return createChain([]);
          if (table === storeSettings) return createChain([]);
          return createChain([]);
        },
      })),
    } as unknown as Database;

    const purgedPayloads: string[][] = [];
    const mockFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { files: string[] };
      purgedPayloads.push(body.files);
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const pubResult = await syncMediaPublicEdgeVisibility({
      database,
      storage,
      organizationId: orgId,
      mediaIds: [mediaId],
      r2PublicWorkerOrigin: 'https://media.example.test',
      publicBaseUrl: 'https://album.example.test',
      cloudflarePurge: { zoneId: 'z1', purgeToken: 'tok1' },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(pubResult.publishedCount).toBe(2);
    expect(objects.has(`public/media/${mediaId}/thumbnail.webp`)).toBe(true);
    expect(objects.has(`public/media/${mediaId}/medium.webp`)).toBe(true);
    expect(objects.has(`public/media/${mediaId}/original.jpg`)).toBe(false);

    // 切换为私密/归档后：立即删除 R2 public/ 前缀并主动调用 Cloudflare Edge Cache Purge
    isPublic = false;
    const revResult = await syncMediaPublicEdgeVisibility({
      database,
      storage,
      organizationId: orgId,
      mediaIds: [mediaId],
      r2PublicWorkerOrigin: 'https://media.example.test',
      publicBaseUrl: 'https://album.example.test',
      cloudflarePurge: { zoneId: 'z1', purgeToken: 'tok1' },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(revResult.revokedCount).toBe(1);
    expect(objects.has(`public/media/${mediaId}/thumbnail.webp`)).toBe(false);
    expect(objects.has(`public/media/${mediaId}/medium.webp`)).toBe(false);
    expect(objects.has(`media/${mediaId}/original.jpg`)).toBe(true);
    expect(purgedPayloads[0]).toEqual(
      expect.arrayContaining([
        `https://media.example.test/public/media/${mediaId}/thumbnail.webp`,
        `https://media.example.test/public/media/${mediaId}/medium.webp`,
        `https://album.example.test/media/${mediaId}/thumbnail`,
        `https://album.example.test/media/${mediaId}/medium`,
      ]),
    );
  });

  it('batches database visibility queries in O(1) calls instead of N+1 per mediaId', async () => {
    const mediaIds = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ];
    const orgId = '00000000-0000-4000-8000-000000000001';
    const objects = new Map<string, string>();
    for (const id of mediaIds) {
      objects.set(`media/${id}/thumbnail.webp`, 'thumb');
      objects.set(`media/${id}/medium.webp`, 'med');
    }
    const storage: StorageAdapter = {
      put: async () => undefined,
      openRead: (key) => Readable.from([objects.get(key) ?? '']),
      openReadRange: (key) => Readable.from([objects.get(key) ?? '']),
      stat: async (key) => (objects.has(key) ? { size: objects.get(key)!.length } : null),
      delete: async (key) => {
        objects.delete(key);
      },
      exists: async (key) => objects.has(key),
      deletePrefix: async (prefix) => {
        for (const key of Array.from(objects.keys())) {
          if (key.startsWith(`${prefix.replace(/\/+$/, '')}/`)) objects.delete(key);
        }
      },
      copyObject: async (src, dst) => {
        const val = objects.get(src);
        if (val !== undefined) objects.set(dst, val);
      },
    };
    const selectSpy = vi.fn().mockImplementation(() => ({
      from: (table: unknown) => {
        if (table === media) {
          return createChain(
            mediaIds.map((id) => ({
              id,
              kind: 'image',
              storageKey: `media/${id}/original.jpg`,
              publicationStatus: 'published',
              processingStatus: 'ready',
              deletedAt: null,
            })),
          );
        }
        if (table === albums) {
          return createChain([{ coverMediaId: mediaIds[0], itemMediaId: mediaIds[1] }]);
        }
        if (table === folders) {
          return createChain([]);
        }
        if (table === storeSettings) {
          return createChain([{ value: `/media/${mediaIds[2]}/thumbnail` }]);
        }
        return createChain([]);
      },
    }));
    const database = { select: selectSpy } as unknown as Database;

    const result = await syncMediaPublicEdgeVisibility({
      database,
      storage,
      organizationId: orgId,
      mediaIds,
      r2PublicWorkerOrigin: 'https://media.example.test',
    });

    // 3 条媒资合计仅触发 4 次批量查询（media + logoUrl + public albums + public folders），杜绝 N+1
    expect(selectSpy).toHaveBeenCalledTimes(4);
    expect(result.publishedCount).toBe(6);
    expect(result.revokedCount).toBe(0);
  });

  it('enforces Cloudflare R2 Worker prefix isolation, Range 206, bot blocking, and hotlink protection', async () => {
    const workerModule = (await import(
      '../../../../deploy/cloudflare-r2-worker/worker.mjs' as string
    )) as {
      handlePublicMediaRequest: (
        request: Request,
        env: Record<string, unknown>,
        ctx?: { waitUntil?: (p: Promise<unknown>) => void },
        options?: { cache?: { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> } },
      ) => Promise<Response>;
    };

    const mediaId = '22222222-2222-4222-8222-222222222222';
    const videoKey = `public/media/${mediaId}/video.mp4`;
    const sampleBytes = new TextEncoder().encode('0123456789abcdef');
    const mockBucket = {
      head: async (key: string) =>
        key === videoKey
          ? {
              size: sampleBytes.byteLength,
              httpEtag: '"v1"',
              httpMetadata: { contentType: 'video/mp4' },
            }
          : null,
      get: async (
        key: string,
        opts?: { range?: { offset: number; length: number } },
      ) => {
        if (key !== videoKey) return null;
        const offset = opts?.range?.offset ?? 0;
        const length = opts?.range?.length ?? sampleBytes.byteLength;
        const slice = sampleBytes.subarray(offset, offset + length);
        return {
          size: sampleBytes.byteLength,
          httpEtag: '"v1"',
          httpMetadata: { contentType: 'video/mp4' },
          body: slice,
        };
      },
    };
    const memoryCache = new Map<string, Response>();
    const fakeCache = {
      match: async (req: Request) => memoryCache.get(req.url),
      put: async (req: Request, res: Response) => {
        memoryCache.set(req.url, res);
      },
    };
    const env = {
      MEDIA_BUCKET: mockBucket,
      ALLOWED_REFERER_HOSTS: 'shop.example.com,media.example.com',
    };

    // 1) 拦截原图、私密前缀、路径穿越、POST
    const origRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/public/media/${mediaId}/original.mp4`),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(origRes.status).toBe(404);

    const traversalRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/public/media/%2e%2e/secret.jpg`),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(traversalRes.status).toBe(404);

    const postRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, { method: 'POST' }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(postRes.status).toBe(405);

    // 2) 拦截搜索引擎，放行私域聊天预览 UA 与合法 Referer
    const googleBotRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' },
      }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(googleBotRes.status).toBe(403);

    const whatsappRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, {
        headers: {
          'user-agent': 'WhatsApp/2.24.0 A',
          referer: 'https://foreign.evil.org/',
        },
      }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(whatsappRes.status).toBe(200);
    expect(whatsappRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // 3) 防盗链拦截外站 Referer
    const hotlinkRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, {
        headers: {
          'user-agent': 'Mozilla/5.0',
          referer: 'https://scraper.evil.com/page',
        },
      }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(hotlinkRes.status).toBe(403);

    // 4) HTTP Range 206 与 416
    const rangeRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, {
        headers: {
          range: 'bytes=4-9',
          referer: 'https://shop.example.com/albums/one',
        },
      }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeRes.headers.get('content-range')).toBe('bytes 4-9/16');
    expect(rangeRes.headers.get('content-length')).toBe('6');
    expect(await rangeRes.text()).toBe('456789');

    const badRangeRes = await workerModule.handlePublicMediaRequest(
      new Request(`https://media.example.com/${videoKey}`, {
        headers: { range: 'bytes=999-' },
      }),
      env,
      undefined,
      { cache: fakeCache },
    );
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get('content-range')).toBe('bytes */16');
  });
});
