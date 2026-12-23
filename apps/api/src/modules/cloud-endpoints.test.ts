import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WATERMARK_POSITIONS,
  apiPaths,
  cloudShareCreateSchema,
  publicDirectoryQuerySchema,
  subscriptionSettingsUpdateSchema,
} from '@album-cloud/contracts';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import {
  albumItems,
  albums,
  folders,
  media,
  schema,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  createPositionedWatermarkSvg,
  renderWatermarkedImage,
} from '../infra/image-processing.js';
import { isMediaPubliclyAccessible } from '../infra/r2-public-media.js';
import type { StorageAdapter } from '../infra/storage.js';
import { buildAttachmentDisposition } from './public-cloud.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const MIGRATIONS_DIR = resolve(__dirname, '../db/migrations');
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta/_journal.json');
const APP_ORIGIN = 'http://localhost:5173';
const liveDatabaseUrl = process.env.DATABASE_URL?.trim();

function createMemoryBackedDiskStorage(rootDir: string) {
  const objects = new Map<string, Buffer>();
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
      if (buf) await putBuffer(targetKey, Buffer.from(buf));
    },
    async delete(key: string) {
      objects.delete(key);
    },
    async deletePrefix(prefix: string) {
      for (const existingKey of Array.from(objects.keys())) {
        if (existingKey === prefix || existingKey.startsWith(`${prefix}/`)) {
          objects.delete(existingKey);
        }
      }
    },
  };
  return { adapter, objects, putBuffer };
}

describe('V2-S2-03 unit tests (watermark, disposition, schemas)', () => {
  it('generates positioned watermark SVG for all 9 positions and renders watermarked image without mutating source buffer', async () => {
    for (const position of WATERMARK_POSITIONS) {
      const svg = createPositionedWatermarkSvg(800, 600, {
        text: 'Studio <Demo> & Co',
        position,
        opacity: 0.4,
        fontSize: 24,
      });
      expect(svg.toString('utf8')).toContain('Studio &lt;Demo&gt; &amp; Co');
    }

    const original = await sharp({
      create: {
        width: 240,
        height: 180,
        channels: 3,
        background: { r: 220, g: 230, b: 245 },
      },
    })
      .png()
      .toBuffer();
    const originalSha = createHash('sha256').update(original).digest('hex');

    const rendered = await renderWatermarkedImage(original, {
      text: 'Album Cloud',
      position: 'bottom-right',
      opacity: 0.5,
      fontSize: 20,
    });
    expect(rendered.data.byteLength).toBeGreaterThan(0);
    expect(rendered.contentType).toBe('image/png');
    expect(rendered.extension).toBe('.png');
    // Original buffer must remain byte-for-byte untouched
    expect(createHash('sha256').update(original).digest('hex')).toBe(
      originalSha,
    );
  });

  it('sanitizes Content-Disposition filename against header injection', () => {
    const header = buildAttachmentDisposition('2026 春夏 "demo"\r\nX-Inject: 1.jpg');
    expect(header).toContain('attachment; filename="');
    expect(header).not.toContain('\r');
    expect(header).not.toContain('\n');
    expect(header).toContain("filename*=UTF-8''");
  });

  it('validates V2-S2-03 request schemas strictly', () => {
    expect(
      subscriptionSettingsUpdateSchema.safeParse({
        enabled: true,
        debounceMinutes: 10,
      }).success,
    ).toBe(true);
    expect(
      subscriptionSettingsUpdateSchema.safeParse({
        enabled: true,
        debounceMinutes: 1,
      }).success,
    ).toBe(false);
    expect(
      cloudShareCreateSchema.safeParse({
        targetType: 'folder',
        targetId: '11111111-1111-4111-8111-111111111111',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        password: 'password123',
      }).success,
    ).toBe(true);
    expect(
      publicDirectoryQuerySchema.safeParse({ folderSlug: 'root' }).success,
    ).toBe(true);
  });
});

describe.skipIf(!liveDatabaseUrl)(
  'V2-S2-03 cloud shares, public store/directory/download, watermark guard & subscriptions integration (PG17)',
  () => {
    async function setupFreshEnv() {
      const dbName = `v2_s203_${randomBytes(4).toString('hex')}`;
      const adminClient = postgres(liveDatabaseUrl!, { max: 2 });
      const tempDir = await mkdtemp(join(tmpdir(), 'album-v2-s203-test-'));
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
        for (const stmt of sqlText.split('--> statement-breakpoint')) {
          const trimmed = stmt.trim();
          if (trimmed) await scopedClient.unsafe(trimmed);
        }
      }
      const database = drizzle(scopedClient, { schema }) as unknown as Database;
      const storage = createMemoryBackedDiskStorage(tempDir);

      const orgId = '00000000-0000-4000-8000-000000000301';
      const adminId = '00000000-0000-4000-8000-000000000302';
      const sessionToken = randomBytes(24).toString('hex');
      const sessionTokenHash = createHash('sha256')
        .update(sessionToken)
        .digest('hex');
      await scopedClient.unsafe(
        `INSERT INTO organizations (id, name, used_bytes, media_count) VALUES ($1, 'Cloud Test Org', 0, 0)`,
        [orgId],
      );
      await scopedClient.unsafe(
        `INSERT INTO sessions (token_hash, admin_user_id, organization_id, expires_at)
         VALUES ($1, $2, $3, now() + interval '1 day')`,
        [sessionTokenHash, adminId, orgId],
      );

      const app = buildApp({
        appOrigin: APP_ORIGIN,
        database,
        mediaRoot: tempDir,
        maxUploadBytes: 10 * 1024 * 1024,
        storageAdapter: storage.adapter,
      });

      const cleanup = async () => {
        await app.close();
        await scopedClient.end({ timeout: 5 });
        await adminClient.unsafe(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
        );
        await adminClient.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`);
        await adminClient.end({ timeout: 5 });
        await rm(tempDir, { recursive: true, force: true });
      };

      return {
        app,
        database,
        storage,
        orgId,
        adminCookie: `album_session=${sessionToken}`,
        cleanup,
      };
    }

    it('enforces store empty-state protection, social-links, subscriptions, download 403, and watermark edge exclusion', async () => {
      const env = await setupFreshEnv();
      try {
        const { app, database, storage, orgId, adminCookie } = env;

        // 1. Admin social-links & subscriptions CRUD
        const socialRes = await app.inject({
          method: 'PUT',
          url: apiPaths.admin.socialLinks,
          headers: { cookie: adminCookie, origin: APP_ORIGIN },
          payload: {
            socialLinks: [
              { platform: 'WeChat', handleOrUrl: 'studio_wechat_id' },
              { platform: 'Website', handleOrUrl: 'https://studio.example.com' },
            ],
          },
        });
        expect(socialRes.statusCode).toBe(200);
        expect(socialRes.json().data.socialLinks).toEqual([
          { platform: 'WeChat', handleOrUrl: 'studio_wechat_id' },
          { platform: 'Website', handleOrUrl: 'https://studio.example.com' },
        ]);

        const subPutRes = await app.inject({
          method: 'PUT',
          url: apiPaths.admin.subscriptions,
          headers: { cookie: adminCookie, origin: APP_ORIGIN },
          payload: { enabled: true, debounceMinutes: 15 },
        });
        expect(subPutRes.statusCode).toBe(200);
        expect(subPutRes.json().data.settings).toEqual({
          enabled: true,
          debounceMinutes: 15,
        });

        const subGetRes = await app.inject({
          method: 'GET',
          url: apiPaths.admin.subscriptions,
          headers: { cookie: adminCookie },
        });
        expect(subGetRes.statusCode).toBe(200);
        expect(subGetRes.json().data.settings.debounceMinutes).toBe(15);

        // 2. Empty-store protection on GET /api/v1/public/store
        await database.insert(storeSettings).values([
          { organizationId: orgId, key: 'storeName', value: 'Secret Seed Store' },
          {
            organizationId: orgId,
            key: 'watermarkConfig',
            value: {
              text: 'PROTECTED WM',
              position: 'center',
              opacity: 0.45,
              fontSize: 24,
            },
          },
        ]);
        const emptyStoreRes = await app.inject({
          method: 'GET',
          url: apiPaths.public.store,
        });
        expect(emptyStoreRes.statusCode).toBe(200);
        expect(emptyStoreRes.json().data.hasPublicCatalog).toBe(false);
        expect(emptyStoreRes.json().data.storeName).toBeUndefined();

        // 3. Seed media + watermarked public album + no-download folder/album + private folder/album
        const pngBytes = await sharp({
          create: {
            width: 160,
            height: 120,
            channels: 3,
            background: { r: 100, g: 140, b: 200 },
          },
        })
          .png()
          .toBuffer();
        const originalSha = createHash('sha256').update(pngBytes).digest('hex');

        const [wmMedia] = await database
          .insert(media)
          .values({
            organizationId: orgId,
            kind: 'image',
            originalName: 'wm-photo.png',
            mimeType: 'image/png',
            byteSize: pngBytes.byteLength,
            width: 160,
            height: 120,
            sha256: originalSha,
            storageKey: 'media/wm-test/original.png',
            processingStatus: 'ready',
            publicationStatus: 'published',
          })
          .returning();
        const webpBytes = await sharp(pngBytes).webp().toBuffer();
        await storage.putBuffer('media/wm-test/original.png', pngBytes);
        await storage.putBuffer('media/wm-test/medium.webp', webpBytes);

        const [wmAlbum] = await database
          .insert(albums)
          .values({
            organizationId: orgId,
            title: 'Watermarked Public Album',
            slug: 'WmPub1',
            status: 'published',
            visibility: 'public',
            allowDownload: true,
            watermarkEnabled: true,
          })
          .returning();
        await database.insert(albumItems).values({
          albumId: wmAlbum!.id,
          itemType: 'media',
          mediaId: wmMedia!.id,
          sortOrder: 0,
        });

        // Public store now exposes storeName because a published public album exists
        const activeStoreRes = await app.inject({
          method: 'GET',
          url: apiPaths.public.store,
        });
        expect(activeStoreRes.statusCode).toBe(200);
        expect(activeStoreRes.json().data.hasPublicCatalog).toBe(true);
        expect(activeStoreRes.json().data.storeName).toBe('Secret Seed Store');

        // Watermark-enabled public album must NEVER be eligible for R2 public/ edge sync
        expect(
          await isMediaPubliclyAccessible(database, orgId, wmMedia!.id),
        ).toBe(false);

        // Public preview & download both render watermarked bytes while original stays untouched
        const previewRes = await app.inject({
          method: 'GET',
          url: `/media/${wmMedia!.id}/medium`,
        });
        expect(previewRes.statusCode).toBe(200);
        expect(previewRes.headers['content-type']).toBe('image/webp');
        expect(previewRes.headers['cache-control']).toBe('private, no-store');

        const dlRes = await app.inject({
          method: 'GET',
          url: apiPaths.public.mediaDownload(wmMedia!.id),
        });
        expect(dlRes.statusCode).toBe(200);
        expect(dlRes.headers['content-disposition']).toContain('attachment;');
        expect(
          createHash('sha256')
            .update(storage.objects.get('media/wm-test/original.png')!)
            .digest('hex'),
        ).toBe(originalSha);

        // 4. Ancestor folder allowDownload=false blocks download with 403
        const [noDlFolder] = await database
          .insert(folders)
          .values({
            organizationId: orgId,
            slug: 'NoDlF1',
            name: { 'zh-CN': '禁下载目录' },
            visibility: 'public',
            allowDownload: false,
          })
          .returning();
        const [noDlAlbum] = await database
          .insert(albums)
          .values({
            organizationId: orgId,
            folderId: noDlFolder!.id,
            title: 'Child Album',
            slug: 'NoDlA1',
            status: 'published',
            visibility: 'public',
            allowDownload: true,
          })
          .returning();
        const [noDlMedia] = await database
          .insert(media)
          .values({
            organizationId: orgId,
            kind: 'image',
            originalName: 'blocked.png',
            mimeType: 'image/png',
            byteSize: pngBytes.byteLength,
            width: 160,
            height: 120,
            sha256: `${originalSha.slice(0, 62)}ff`,
            storageKey: 'media/nodl-test/original.png',
            processingStatus: 'ready',
            publicationStatus: 'published',
          })
          .returning();
        await storage.putBuffer('media/nodl-test/original.png', pngBytes);
        await database.insert(albumItems).values({
          albumId: noDlAlbum!.id,
          itemType: 'media',
          mediaId: noDlMedia!.id,
          sortOrder: 0,
        });
        const blockedDlRes = await app.inject({
          method: 'GET',
          url: apiPaths.public.mediaDownload(noDlMedia!.id),
        });
        expect(blockedDlRes.statusCode).toBe(403);

      } finally {
        await env.cleanup();
      }
    });
  },
);
