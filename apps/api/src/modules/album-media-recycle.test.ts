import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import cookie from '@fastify/cookie';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import {
  albumItems,
  albums,
  folders,
  media,
  organizations,
  recycleBinItems,
  schema,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { StorageAdapter } from '../infra/storage.js';
import {
  formatDateInTimeZone,
  groupAlbumItemsByDate,
  registerAlbumRoutes,
} from './albums.js';
import { registerFolderRoutes } from './folders.js';
import {
  registerMediaRoutes,
  sanitizeArchiveEntryName,
} from './media.js';
import { registerStorageLifecycleRoutes } from './storage-lifecycle.js';

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../db/migrations', import.meta.url),
);
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');

describe('v2 album date-grouping & ZIP entry filename pure helpers', () => {
  it('formats dates across time zones and groups album items in desc and asc order deterministically', () => {
    const t1 = new Date('2026-12-18T16:30:00.000Z'); // UTC 12-18, Asia/Shanghai 12-19
    const t2 = new Date('2026-12-18T02:00:00.000Z'); // UTC 12-18, Asia/Shanghai 12-18
    const t3 = new Date('2026-12-17T20:00:00.000Z'); // UTC 12-17, Asia/Shanghai 12-18

    expect(formatDateInTimeZone(t1, 'UTC')).toBe('2026-12-18');
    expect(formatDateInTimeZone(t1, 'Asia/Shanghai')).toBe('2026-12-19');
    expect(formatDateInTimeZone(t3, 'Asia/Shanghai')).toBe('2026-12-18');

    const rawItems = [
      { mediaId: 'm-b', sortOrder: 2, createdAt: t2, mediaCreatedAt: t2 },
      { mediaId: 'm-a', sortOrder: 1, createdAt: t2, mediaCreatedAt: t2 },
      { mediaId: 'm-c', sortOrder: 0, createdAt: t1, mediaCreatedAt: t1 },
      { mediaId: 'm-d', sortOrder: 3, createdAt: t3, mediaCreatedAt: t3 },
    ];

    const descGrouped = groupAlbumItemsByDate(
      rawItems,
      'Asia/Shanghai',
      'desc',
    );
    expect(descGrouped.dateGroups.map((g) => g.date)).toEqual([
      '2026-12-19',
      '2026-12-18',
    ]);
    expect(descGrouped.dateGroups[0]?.items.map((i) => i.mediaId)).toEqual([
      'm-c',
    ]);
    // 同日内按时间倒序，同时间戳按 sortOrder 升序（m-a 在 m-b 前），更早的 t3 在最后
    expect(descGrouped.dateGroups[1]?.items.map((i) => i.mediaId)).toEqual([
      'm-a',
      'm-b',
      'm-d',
    ]);

    const ascGrouped = groupAlbumItemsByDate(rawItems, 'Asia/Shanghai', 'asc');
    expect(ascGrouped.dateGroups.map((g) => g.date)).toEqual([
      '2026-12-18',
      '2026-12-19',
    ]);
    expect(ascGrouped.dateGroups[0]?.items.map((i) => i.mediaId)).toEqual([
      'm-d',
      'm-a',
      'm-b',
    ]);
  });

  it('sanitizes archive entry names against Zip Slip and deduplicates collisions', () => {
    const used = new Set<string>();
    const first = sanitizeArchiveEntryName(
      '../../etc/passwd.jpg',
      '11111111-1111-4111-8111-111111111111',
      'media/11111111/original.jpg',
      used,
    );
    expect(first).toBe('passwd.jpg');
    expect(first.includes('/')).toBe(false);
    expect(first.includes('..')).toBe(false);

    const dup = sanitizeArchiveEntryName(
      'passwd.jpg',
      '22222222-2222-4222-8222-222222222222',
      'media/22222222/original.jpg',
      used,
    );
    expect(dup).toBe('passwd-22222222.jpg');

    const fallback = sanitizeArchiveEntryName(
      '...',
      '33333333-3333-4333-8333-333333333333',
      'media/33333333/original.mp4',
      used,
    );
    expect(fallback).toBe('33333333-3333-4333-8333-333333333333.mp4');
  });
});

describe('v2 album media batch & recycle-bin route security guards', () => {
  it('enforces authentication and CSRF origin checks before database access', async () => {
    const app = buildApp({
      appOrigin: 'http://localhost:5173',
      database: {} as Database,
      mediaRoot: '/tmp/test-v2-media-guards',
      maxUploadBytes: 16 * 1024 * 1024,
      publicBaseUrl: 'http://localhost:5173',
    });

    const unauthRecycle = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/recycle-bin',
    });
    expect(unauthRecycle.statusCode).toBe(401);

    // Fail-Closed：带合法 Origin 与非法 body 的未登录批量请求必须先返回 401，绝不泄露 400/404
    const unauthAlbumBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/albums/not-a-uuid/media/batch',
      headers: { origin: 'http://localhost:5173' },
      payload: { action: 'invalid' },
    });
    expect(unauthAlbumBatch.statusCode).toBe(401);

    const unauthMediaBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/batch',
      headers: { origin: 'http://localhost:5173' },
      payload: { action: 'invalid' },
    });
    expect(unauthMediaBatch.statusCode).toBe(401);

    const csrfAttach = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/albums/11111111-1111-4111-8111-111111111111/media',
      headers: { origin: 'https://evil.example.test' },
      payload: { mediaIds: ['22222222-2222-4222-8222-222222222222'] },
    });
    expect(csrfAttach.statusCode).toBe(403);

    const csrfMediaBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media/batch',
      headers: { origin: 'https://evil.example.test' },
      payload: { action: 'trash', mediaIds: ['22222222-2222-4222-8222-222222222222'] },
    });
    expect(csrfMediaBatch.statusCode).toBe(403);

    const csrfEmptyRecycle = await app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/recycle-bin',
      headers: { origin: 'https://evil.example.test' },
    });
    expect(csrfEmptyRecycle.statusCode).toBe(403);

    await app.close();
  });
});

const liveDatabaseUrl = process.env.DATABASE_URL?.trim();

function createMemoryBackedDiskStorage(rootDir: string) {
  const objects = new Map<string, Buffer>();
  const deletedKeys: string[] = [];
  const deletedPrefixes: string[] = [];

  const filePathFor = (key: string) => join(rootDir, key.replace(/\//g, '__'));

  const putBuffer = async (key: string, data: Buffer) => {
    objects.set(key, data);
    await writeFile(filePathFor(key), data);
  };

  const adapter: StorageAdapter = {
    async put(input) {
      const chunks: Buffer[] = [];
      for await (const chunk of input.body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      await putBuffer(input.key, Buffer.concat(chunks));
    },
    openRead(key: string) {
      return createReadStream(filePathFor(key));
    },
    openReadRange(key: string, start: number, end: number) {
      return createReadStream(filePathFor(key), { start, end });
    },
    async stat(key: string) {
      const buf = objects.get(key);
      return buf ? { size: buf.byteLength } : null;
    },
    async exists(key: string) {
      return objects.has(key);
    },
    async copyObject(sourceKey: string, targetKey: string) {
      const buf = objects.get(sourceKey);
      if (buf) {
        await putBuffer(targetKey, Buffer.from(buf));
      }
    },
    async delete(key: string) {
      deletedKeys.push(key);
      objects.delete(key);
    },
    async deletePrefix(prefix: string) {
      deletedPrefixes.push(prefix);
      for (const existingKey of Array.from(objects.keys())) {
        if (existingKey === prefix || existingKey.startsWith(`${prefix}/`)) {
          objects.delete(existingKey);
        }
      }
    },
  };

  return { adapter, objects, deletedKeys, deletedPrefixes, putBuffer };
}

describe.skipIf(!liveDatabaseUrl)(
  'v2 album date-grouping, batch photo ops, two-mode delete & recycle-bin integration (PG17)',
  () => {
    async function setupFreshSchema() {
      const dbName = `v2_s202_${randomBytes(4).toString('hex')}`;
      const adminClient = postgres(liveDatabaseUrl!, { max: 2 });
      const tempDir = await mkdtemp(join(tmpdir(), 'album-v2-s202-test-'));
      await mkdir(tempDir, { recursive: true });
      await adminClient.unsafe(`CREATE DATABASE "${dbName}"`);

      const testUrl = new URL(liveDatabaseUrl!);
      testUrl.pathname = `/${dbName}`;
      const scopedClient = postgres(testUrl.toString(), { max: 4 });
      const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')) as {
        entries: Array<{ tag: string }>;
      };
      for (const entry of journal.entries) {
        const sqlText = readFileSync(
          join(MIGRATIONS_DIR, `${entry.tag}.sql`),
          'utf8',
        );
        const statements = sqlText
          .split('--> statement-breakpoint')
          .map((part) => part.trim())
          .filter(Boolean);
        await scopedClient.begin(async (tx) => {
          for (const stmt of statements) {
            await tx.unsafe(stmt);
          }
        });
      }

      const database = drizzle(scopedClient, { schema }) as unknown as Database;
      const orgId = '00000000-0000-4000-8000-000000000201';
      const adminId = '00000000-0000-4000-8000-000000000202';
      const sessionToken = randomBytes(24).toString('hex');
      const tokenHash = createHash('sha256')
        .update(sessionToken)
        .digest('hex');

      await scopedClient.unsafe(
        `INSERT INTO organizations (id, name, used_bytes, media_count) VALUES ($1, 'V2 S202 Store', 0, 0)`,
        [orgId],
      );
      await scopedClient.unsafe(
        `INSERT INTO sessions (token_hash, admin_user_id, organization_id, expires_at)
         VALUES ($1, $2, $3, now() + interval '1 day')`,
        [tokenHash, adminId, orgId],
      );

      const memStorage = createMemoryBackedDiskStorage(tempDir);
      const app = buildApp();
      await app.register(cookie);
      const edgeOpts = {
        storage: memStorage.adapter,
        mediaRoot: tempDir,
        maxUploadBytes: 32 * 1024 * 1024,
        r2PublicWorkerOrigin: 'https://media.example.test',
        publicBaseUrl: 'https://album.example.test',
      };
      registerFolderRoutes(app, database, 'http://localhost:5173', edgeOpts);
      registerAlbumRoutes(app, database, 'http://localhost:5173', edgeOpts);
      registerMediaRoutes(app, {
        database,
        appOrigin: 'http://localhost:5173',
        ...edgeOpts,
      });
      registerStorageLifecycleRoutes(app, {
        database,
        appOrigin: 'http://localhost:5173',
        ...edgeOpts,
      });

      const headers = {
        cookie: `album_session=${sessionToken}`,
        origin: 'http://localhost:5173',
      };

      const seedReadyMedia = async (
        mediaId: string,
        originalName: string,
        createdAtIso: string,
        options: { publishPublicEdge?: boolean; processingStatus?: 'ready' | 'pending' } = {},
      ) => {
        const content = Buffer.from(`JPEG_PAYLOAD_${mediaId}_${originalName}`);
        const storageKey = `media/${mediaId}/original.jpg`;
        const thumbKey = `media/${mediaId}/thumbnail.webp`;
        const mediumKey = `media/${mediaId}/medium.webp`;
        await memStorage.putBuffer(storageKey, content);
        await memStorage.putBuffer(thumbKey, Buffer.from(`THUMB_${mediaId}`));
        await memStorage.putBuffer(mediumKey, Buffer.from(`MED_${mediaId}`));
        if (options.publishPublicEdge) {
          await memStorage.putBuffer(`public/${thumbKey}`, Buffer.from(`THUMB_${mediaId}`));
          await memStorage.putBuffer(`public/${mediumKey}`, Buffer.from(`MED_${mediaId}`));
        }
        await scopedClient.unsafe(
          `INSERT INTO media (id, organization_id, storage_key, original_name, mime_type, kind, publication_status, sort_order, byte_size, width, height, sha256, processing_status, created_at)
           VALUES ($1, $2, $3, $4, 'image/jpeg', 'image', 'published', 0, $5, 800, 600, $6, $7, $8::timestamptz)`,
          [
            mediaId,
            orgId,
            storageKey,
            originalName,
            content.byteLength,
            createHash('sha256').update(content).digest('hex'),
            options.processingStatus ?? 'ready',
            createdAtIso,
          ],
        );
        await scopedClient.unsafe(
          `UPDATE organizations SET used_bytes = used_bytes + $1, media_count = media_count + 1 WHERE id = $2`,
          [content.byteLength, orgId],
        );
        return { mediaId, storageKey, byteSize: content.byteLength };
      };

      const cleanup = async () => {
        await app.close();
        await scopedClient.end({ timeout: 5 });
        await adminClient.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
        await adminClient.end({ timeout: 5 });
        await rm(tempDir, { recursive: true, force: true });
      };

      return {
        app,
        database,
        scopedClient,
        orgId,
        headers,
        memStorage,
        seedReadyMedia,
        cleanup,
      };
    }

    it('supports album date grouping, breadcrumbs, media attach, batch move/copy/remove/download ZIP, and All Photos batch', async () => {
      const ctx = await setupFreshSchema();
      try {
        // 创建 2 级文件夹并挂载相册 A1 与目标相册 A2
        const f1Res = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/folders',
          headers: ctx.headers,
          payload: { name: '2026春夏', visibility: 'public' },
        });
        expect(f1Res.statusCode).toBe(201);
        const f1Id = f1Res.json().data.id as string;

        const f2Res = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/folders',
          headers: ctx.headers,
          payload: { parentId: f1Id, name: 'Toys', visibility: 'public' },
        });
        expect(f2Res.statusCode).toBe(201);
        const f2Id = f2Res.json().data.id as string;

        const m1 = '10000000-0000-4000-8000-000000000001';
        const m2 = '10000000-0000-4000-8000-000000000002';
        const m3 = '10000000-0000-4000-8000-000000000003';
        await ctx.seedReadyMedia(m1, 'photo-new.jpg', '2026-12-18T17:00:00.000Z', { publishPublicEdge: true });
        await ctx.seedReadyMedia(m2, 'photo-mid.jpg', '2026-12-18T03:00:00.000Z', { publishPublicEdge: true });
        await ctx.seedReadyMedia(m3, 'photo-old.jpg', '2026-12-17T08:00:00.000Z', { publishPublicEdge: true });

        const a1Res = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: ctx.headers,
          payload: {
            folderId: f2Id,
            title: 'Lookbook A1',
            visibility: 'public',
            coverMediaId: m2,
            photoSortOrder: 'desc',
          },
        });
        expect(a1Res.statusCode).toBe(201);
        const a1Id = a1Res.json().data.id as string;

        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/publish`,
          headers: ctx.headers,
          payload: {},
        });

        const a2Res = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: ctx.headers,
          payload: {
            folderId: null,
            title: 'Target A2',
            visibility: 'private',
          },
        });
        expect(a2Res.statusCode).toBe(201);
        const a2Id = a2Res.json().data.id as string;

        // 1. 挂载照片到相册（并验证重复挂载幂等跳过）
        const attachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media`,
          headers: ctx.headers,
          payload: { mediaIds: [m1, m2, m3] },
        });
        expect(attachRes.statusCode).toBe(200);
        expect(attachRes.json().data).toMatchObject({
          addedCount: 3,
          skippedCount: 0,
        });

        const dupAttachRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media`,
          headers: ctx.headers,
          payload: { mediaIds: [m1, m2] },
        });
        expect(dupAttachRes.statusCode).toBe(200);
        expect(dupAttachRes.json().data).toMatchObject({
          addedCount: 0,
          skippedCount: 2,
        });

        // 2. 验证日期分组 + 面包屑 + desc/asc 排序
        const detailDesc = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/admin/albums/${a1Id}?tz=Asia/Shanghai`,
          headers: ctx.headers,
        });
        expect(detailDesc.statusCode).toBe(200);
        const descData = detailDesc.json().data;
        expect(descData.breadcrumbs.map((b: { id: string }) => b.id)).toEqual([
          f1Id,
          f2Id,
        ]);
        expect(descData.photoCount).toBe(3);
        expect(descData.timeZone).toBe('Asia/Shanghai');
        expect(descData.dateGroups.map((g: { date: string }) => g.date)).toEqual([
          '2026-12-19',
          '2026-12-18',
          '2026-12-17',
        ]);

        // 切换 photoSortOrder = asc
        const patchAsc = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/albums/${a1Id}`,
          headers: ctx.headers,
          payload: { photoSortOrder: 'asc' },
        });
        expect(patchAsc.statusCode).toBe(200);
        const detailAsc = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/admin/albums/${a1Id}?tz=Asia/Shanghai`,
          headers: ctx.headers,
        });
        expect(
          detailAsc.json().data.dateGroups.map((g: { date: string }) => g.date),
        ).toEqual(['2026-12-17', '2026-12-18', '2026-12-19']);

        // 3. 相册内批量打包下载原图 ZIP（验证 ZIP 魔数 PK\x03\x04）
        const zipRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media/batch`,
          headers: ctx.headers,
          payload: { action: 'download', mediaIds: [m1, m2] },
        });
        expect(zipRes.statusCode).toBe(200);
        expect(zipRes.headers['content-type']).toBe('application/zip');
        expect(zipRes.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');

        // 4. 复制 m1 到 A2，验证 A1 与 A2 均持有 m1
        const copyRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media/batch`,
          headers: ctx.headers,
          payload: { action: 'copy', targetAlbumId: a2Id, mediaIds: [m1] },
        });
        expect(copyRes.statusCode).toBe(200);
        expect(copyRes.json().data).toMatchObject({
          action: 'copy',
          succeededCount: 1,
          addedCount: 1,
        });

        // 5. 移动 m2（原 A1 封面）到 A2，验证 A1 移出 m2 且封面自动清空、A2 收到 m2
        const moveRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media/batch`,
          headers: ctx.headers,
          payload: { action: 'move', targetAlbumId: a2Id, mediaIds: [m2] },
        });
        expect(moveRes.statusCode).toBe(200);
        expect(moveRes.json().data).toMatchObject({
          action: 'move',
          succeededCount: 1,
          addedCount: 1,
        });
        const [a1AfterMove] = await ctx.database
          .select({ coverMediaId: albums.coverMediaId })
          .from(albums)
          .where(eq(albums.id, a1Id));
        expect(a1AfterMove?.coverMediaId).toBeNull();
        // m2 移入私密相册 A2 且不再被公开相册 A1 引用，其 R2 public/ 前缀必须已被撤回
        expect(ctx.memStorage.objects.has(`public/media/${m2}/thumbnail.webp`)).toBe(false);

        // 6. 仅移出相册 m3：照片仍存活于「所有照片」，但 R2 public/ 前缀同步清理
        const removeRes = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${a1Id}/media/batch`,
          headers: ctx.headers,
          payload: { action: 'remove_from_album', mediaIds: [m3] },
        });
        expect(removeRes.statusCode).toBe(200);
        const [m3Row] = await ctx.database
          .select({ deletedAt: media.deletedAt })
          .from(media)
          .where(eq(media.id, m3));
        expect(m3Row?.deletedAt).toBeNull();
        expect(ctx.memStorage.objects.has(`public/media/${m3}/thumbnail.webp`)).toBe(false);

        // 7. 「所有照片」批量加入相册 + 批量下载 ZIP
        const allAddRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/media/batch',
          headers: ctx.headers,
          payload: {
            action: 'add_to_album',
            targetAlbumId: a1Id,
            mediaIds: [m3],
          },
        });
        expect(allAddRes.statusCode).toBe(200);
        expect(allAddRes.json().data).toMatchObject({
          action: 'add_to_album',
          addedCount: 1,
        });
        // m3 回到已发布公开相册 A1，R2 public/ 前缀自动同步上架
        expect(ctx.memStorage.objects.has(`public/media/${m3}/thumbnail.webp`)).toBe(true);

        const allZipRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/media/batch',
          headers: ctx.headers,
          payload: { action: 'download', mediaIds: [m1, m3] },
        });
        expect(allZipRes.statusCode).toBe(200);
        expect(allZipRes.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');

        // 8. 验证 GET /api/v1/admin/media 分页查询与 hasMore
        const page1Res = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/admin/media?limit=2&offset=0&sort=newest',
          headers: ctx.headers,
        });
        expect(page1Res.statusCode).toBe(200);
        expect(page1Res.json().data).toHaveLength(2);
        expect(page1Res.json().pagination).toEqual({
          total: 3,
          limit: 2,
          offset: 0,
          hasMore: true,
        });

        const page2Res = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/admin/media?limit=2&offset=2&sort=newest',
          headers: ctx.headers,
        });
        expect(page2Res.statusCode).toBe(200);
        expect(page2Res.json().data).toHaveLength(1);
        expect(page2Res.json().pagination).toEqual({
          total: 3,
          limit: 2,
          offset: 2,
          hasMore: false,
        });

        // 9. 验证未就绪媒资（pending）加入相册返回 409 CONFLICT
        const mPending = '10000000-0000-4000-8000-000000000099';
        await ctx.seedReadyMedia(mPending, 'pending.jpg', '2026-12-18T12:00:00.000Z', {
          processingStatus: 'pending',
        });
        const pendingAddRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/media/batch',
          headers: ctx.headers,
          payload: {
            action: 'add_to_album',
            targetAlbumId: a1Id,
            mediaIds: [mPending],
          },
        });
        expect(pendingAddRes.statusCode).toBe(409);
      } finally {
        await ctx.cleanup();
      }
    }, 30_000);

    it('enforces two-mode album deletion (album_only vs with_media), ordered batch restore, parent fallback, batch purge & empty recycle bin with R2 cleanup', async () => {
      const ctx = await setupFreshSchema();
      try {
        const parentRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/folders',
          headers: ctx.headers,
          payload: { name: 'Parent Folder', visibility: 'public' },
        });
        const parentId = parentRes.json().data.id as string;

        const childRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/folders',
          headers: ctx.headers,
          payload: { parentId, name: 'Child Folder', visibility: 'public' },
        });
        const childId = childRes.json().data.id as string;

        const mKeep = '20000000-0000-4000-8000-000000000001';
        const mWithAlbum = '20000000-0000-4000-8000-000000000002';
        const mPurge = '20000000-0000-4000-8000-000000000003';
        const mShared = '20000000-0000-4000-8000-000000000004';
        await ctx.seedReadyMedia(mKeep, 'keep.jpg', '2026-12-18T01:00:00.000Z', { publishPublicEdge: true });
        await ctx.seedReadyMedia(mWithAlbum, 'with-album.jpg', '2026-12-18T02:00:00.000Z', { publishPublicEdge: true });
        const seededPurge = await ctx.seedReadyMedia(mPurge, 'to-purge.jpg', '2026-12-18T03:00:00.000Z', { publishPublicEdge: true });
        await ctx.seedReadyMedia(mShared, 'shared.jpg', '2026-12-18T04:00:00.000Z', { publishPublicEdge: true });

        // 活跃保护相册：引用共享照片 mShared，用于验证 with_media 删除不会误毁跨相册共享媒资
        const albumSharedHolderRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: ctx.headers,
          payload: { folderId: null, title: 'Active Shared Holder', visibility: 'public' },
        });
        const albumSharedHolderId = albumSharedHolderRes.json().data.id as string;
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumSharedHolderId}/publish`,
          headers: ctx.headers,
          payload: {},
        });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumSharedHolderId}/media`,
          headers: ctx.headers,
          payload: { mediaIds: [mShared] },
        });

        const albumOnlyRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: ctx.headers,
          payload: { folderId: childId, title: 'Delete Album Only', visibility: 'public' },
        });
        const albumOnlyId = albumOnlyRes.json().data.id as string;
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumOnlyId}/publish`,
          headers: ctx.headers,
          payload: {},
        });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumOnlyId}/media`,
          headers: ctx.headers,
          payload: { mediaIds: [mKeep] },
        });

        const albumWithRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: ctx.headers,
          payload: { folderId: parentId, title: 'Delete With Media', visibility: 'public' },
        });
        const albumWithId = albumWithRes.json().data.id as string;
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumWithId}/publish`,
          headers: ctx.headers,
          payload: {},
        });
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/admin/albums/${albumWithId}/media`,
          headers: ctx.headers,
          payload: { mediaIds: [mWithAlbum, mShared] },
        });

        // 1. 非法删除模式返回 400
        const badModeRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/albums/${albumOnlyId}?mode=invalid_mode`,
          headers: ctx.headers,
          payload: {},
        });
        expect(badModeRes.statusCode).toBe(400);

        // 2. mode=album_only：仅删相册，mKeep 保留在「所有照片」，且清理 R2 public/ 前缀
        const delOnlyRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/albums/${albumOnlyId}?mode=album_only`,
          headers: ctx.headers,
          payload: {},
        });
        expect(delOnlyRes.statusCode).toBe(200);
        expect(delOnlyRes.json().data).toMatchObject({
          ok: true,
          mode: 'album_only',
          trashedMediaCount: 0,
        });
        const [mKeepRow] = await ctx.database
          .select({ deletedAt: media.deletedAt })
          .from(media)
          .where(eq(media.id, mKeep));
        expect(mKeepRow?.deletedAt).toBeNull();
        expect(ctx.memStorage.objects.has(`public/media/${mKeep}/thumbnail.webp`)).toBe(false);

        // 3. mode=with_media：独占照片 mWithAlbum 移入回收站，共享照片 mShared 仅解除关联且在另一活跃相册毫发无损
        const delWithRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/albums/${albumWithId}?mode=with_media`,
          headers: ctx.headers,
          payload: {},
        });
        expect(delWithRes.statusCode).toBe(200);
        expect(delWithRes.json().data).toMatchObject({
          ok: true,
          mode: 'with_media',
          trashedMediaCount: 1,
          skippedSharedMediaIds: [mShared],
        });
        const [mWithRow] = await ctx.database
          .select({ deletedAt: media.deletedAt })
          .from(media)
          .where(eq(media.id, mWithAlbum));
        expect(mWithRow?.deletedAt).not.toBeNull();
        expect(ctx.memStorage.objects.has(`public/media/${mWithAlbum}/thumbnail.webp`)).toBe(false);
        const [mSharedRow] = await ctx.database
          .select({ deletedAt: media.deletedAt })
          .from(media)
          .where(eq(media.id, mShared));
        expect(mSharedRow?.deletedAt).toBeNull();
        expect(ctx.memStorage.objects.has(`public/media/${mShared}/thumbnail.webp`)).toBe(true);

        // 4. 软删 Parent 文件夹（连带 Child 进回收站）
        const delParentRes = await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/folders/${parentId}`,
          headers: ctx.headers,
        });
        expect(delParentRes.statusCode).toBe(200);

        // 5. GET /api/v1/admin/recycle-bin 展示 daysRemaining 与全部 trashed 条目
        const binRes = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/admin/recycle-bin',
          headers: ctx.headers,
        });
        expect(binRes.statusCode).toBe(200);
        const binItems = binRes.json().data as Array<{
          id: string;
          resourceType: string;
          resourceId: string;
          daysRemaining: number;
        }>;
        const binByResource = new Map(binItems.map((row) => [row.resourceId, row]));
        expect(binByResource.get(albumOnlyId)?.daysRemaining).toBeGreaterThan(0);

        // 6. 单独还原 albumOnly（其原父目录 Child 仍在回收站）：自动回退到根目录 folderId=null
        const restoreOrphanRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/recycle-bin/restore',
          headers: ctx.headers,
          payload: { ids: [binByResource.get(albumOnlyId)!.id] },
        });
        expect(restoreOrphanRes.statusCode).toBe(200);
        const [restoredOrphanAlbum] = await ctx.database
          .select({ folderId: albums.folderId, status: albums.status, deletedAt: albums.deletedAt })
          .from(albums)
          .where(eq(albums.id, albumOnlyId));
        expect(restoredOrphanAlbum).toMatchObject({
          folderId: null,
          status: 'archived',
          deletedAt: null,
        });

        // 7. 逆序批量还原 [mWithAlbum, albumWith, child, parent]：服务端必须按 folder(浅->深)->album->media 还原
        const batchRestoreRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/recycle-bin/restore',
          headers: ctx.headers,
          payload: {
            ids: [
              binByResource.get(mWithAlbum)!.id,
              binByResource.get(albumWithId)!.id,
              binByResource.get(childId)!.id,
              binByResource.get(parentId)!.id,
            ],
          },
        });
        expect(batchRestoreRes.statusCode).toBe(200);
        expect(batchRestoreRes.json().data).toMatchObject({
          succeededCount: 4,
          failedCount: 0,
        });

        // 验证父子文件夹层级、相册归属原文件夹、照片重挂回原相册均完整恢复
        const [restoredChild] = await ctx.database
          .select({ parentId: folders.parentId, visibility: folders.visibility })
          .from(folders)
          .where(eq(folders.id, childId));
        expect(restoredChild).toEqual({ parentId, visibility: 'hidden' });

        const [restoredAlbumWith] = await ctx.database
          .select({ folderId: albums.folderId, status: albums.status })
          .from(albums)
          .where(eq(albums.id, albumWithId));
        expect(restoredAlbumWith).toEqual({ folderId: parentId, status: 'archived' });

        const relinkedItems = await ctx.database
          .select({ mediaId: albumItems.mediaId })
          .from(albumItems)
          .where(
            and(
              eq(albumItems.albumId, albumWithId),
              eq(albumItems.mediaId, mWithAlbum),
            ),
          );
        expect(relinkedItems).toHaveLength(1);
        // mWithAlbum 还原回原 publicationStatus=published 以便后续正常复用，但因所属相册为 archived 仍绝不静默曝光至 R2 public/
        const [restoredMWith] = await ctx.database
          .select({ publicationStatus: media.publicationStatus })
          .from(media)
          .where(eq(media.id, mWithAlbum));
        expect(restoredMWith?.publicationStatus).toBe('published');
        expect(ctx.memStorage.objects.has(`public/media/${mWithAlbum}/thumbnail.webp`)).toBe(false);

        // 8. 软删 mPurge 后显式批量彻底删除，验证数据库物理删除、存储配额扣减与 canonical + R2 public/ 清理
        const trashPurgeRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/media/batch',
          headers: ctx.headers,
          payload: { action: 'trash', mediaIds: [mPurge] },
        });
        expect(trashPurgeRes.statusCode).toBe(200);
        // 人为留一份残余 public/ 对象测试 purge 兜底清理
        await ctx.memStorage.putBuffer(
          `public/media/${mPurge}/thumbnail.webp`,
          Buffer.from('RESIDUAL'),
        );
        const [orgBeforePurge] = await ctx.database
          .select({ usedBytes: organizations.usedBytes, mediaCount: organizations.mediaCount })
          .from(organizations)
          .where(eq(organizations.id, ctx.orgId));

        const [purgeBinRow] = await ctx.database
          .select({ id: recycleBinItems.id })
          .from(recycleBinItems)
          .where(
            and(
              eq(recycleBinItems.organizationId, ctx.orgId),
              eq(recycleBinItems.resourceId, mPurge),
            ),
          );

        const batchPurgeRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/admin/recycle-bin/purge',
          headers: ctx.headers,
          payload: { ids: [purgeBinRow!.id] },
        });
        expect(batchPurgeRes.statusCode).toBe(200);
        expect(batchPurgeRes.json().data).toMatchObject({
          succeededCount: 1,
          failedCount: 0,
        });

        const [purgedMediaRow] = await ctx.database
          .select({ id: media.id })
          .from(media)
          .where(eq(media.id, mPurge));
        expect(purgedMediaRow).toBeUndefined();
        expect(ctx.memStorage.objects.has(seededPurge.storageKey)).toBe(false);
        expect(ctx.memStorage.objects.has(`public/media/${mPurge}/thumbnail.webp`)).toBe(false);
        expect(ctx.memStorage.deletedPrefixes).toContain(`media/${mPurge}`);
        expect(ctx.memStorage.deletedPrefixes).toContain(`public/media/${mPurge}`);

        const [orgAfterPurge] = await ctx.database
          .select({ usedBytes: organizations.usedBytes, mediaCount: organizations.mediaCount })
          .from(organizations)
          .where(eq(organizations.id, ctx.orgId));
        expect(orgAfterPurge!.usedBytes).toBe(
          orgBeforePurge!.usedBytes - seededPurge.byteSize,
        );
        expect(orgAfterPurge!.mediaCount).toBe(orgBeforePurge!.mediaCount - 1);

        // 9. 再软删相册与文件夹，验证 DELETE /api/v1/admin/recycle-bin 一键清空
        await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/albums/${albumOnlyId}?mode=album_only`,
          headers: ctx.headers,
          payload: {},
        });
        await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/folders/${parentId}`,
          headers: ctx.headers,
        });

        const emptyRes = await ctx.app.inject({
          method: 'DELETE',
          url: '/api/v1/admin/recycle-bin',
          headers: ctx.headers,
        });
        expect(emptyRes.statusCode).toBe(200);
        expect(emptyRes.json().data.purgedCount).toBeGreaterThanOrEqual(3);
        expect(emptyRes.json().data.failedCount).toBe(0);

        const afterEmptyBin = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/admin/recycle-bin',
          headers: ctx.headers,
        });
        expect(afterEmptyBin.statusCode).toBe(200);
        expect(afterEmptyBin.json().data).toEqual([]);
      } finally {
        await ctx.cleanup();
      }
    }, 30_000);
  },
);
