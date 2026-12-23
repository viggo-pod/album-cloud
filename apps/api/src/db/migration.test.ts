import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import {
  albumFolderChainIsPublicSql,
  folderChainIsPublicSql,
} from '../modules/album-lifecycle.js';

import {
  albumItemTypeEnum,
  albumItems,
  albumShareLinks,
  albumVisibilityEnum,
  albums,
  folderVisibilityEnum,
  folders,
  gridDensityEnum,
  newArrivalCampaignItems,
  newArrivalCampaigns,
  photoSortOrderEnum,
  pushDeliveries,
  recycleResourceTypeEnum,
  schema,
  shareTargetTypeEnum,
} from './schema.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));
const BASELINE_PATH = join(MIGRATIONS_DIR, '0000_baseline.sql');
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');

const LEGACY_TABLES = [
  'stripe_webhook_events',
  'order_items',
  'orders',
  'coupons',
  'product_price_rules',
  'product_media',
  'product_variants',
  'products',
  'batch_jobs',
  'reactions',
  'comments',
  'leads',
  'analytics_events',
  'social_saved_albums',
  'entity_taxonomies',
  'taxonomies',
] as const;

const LEGACY_ENUMS = [
  'product_status',
  'product_availability',
  'taxonomy_type',
  'taxonomy_entity_type',
  'batch_job_type',
  'batch_job_status',
  'product_media_role',
  'target_type',
  'reaction_type',
  'comment_status',
  'lead_status',
  'order_status',
  'order_payment_status',
  'order_payment_method',
  'coupon_discount_type',
] as const;

describe('v2 final-state database schema & single baseline migration', () => {
  it('registers v2 schema with final-state defaults and zero legacy v1 e-commerce tables', () => {
    expect(schema.folders).toBe(folders);
    expect(Object.keys(schema)).toHaveLength(20);
    for (const legacyTable of [
      'products',
      'productVariants',
      'productMedia',
      'productPriceRules',
      'taxonomies',
      'entityTaxonomies',
      'batchJobs',
      'reactions',
      'comments',
      'leads',
      'orders',
      'orderItems',
      'coupons',
      'stripeWebhookEvents',
      'analyticsEvents',
      'socialSavedAlbums',
    ]) {
      expect(legacyTable in schema).toBe(false);
    }

    expect(folderVisibilityEnum.enumValues).toEqual([
      'public',
      'private',
      'hidden',
    ]);
    expect(albumVisibilityEnum.enumValues).toEqual([
      'public',
      'private',
      'hidden',
    ]);
    expect(gridDensityEnum.enumValues).toEqual(['small', 'medium']);
    expect(photoSortOrderEnum.enumValues).toEqual(['desc', 'asc']);
    expect(shareTargetTypeEnum.enumValues).toEqual(['album', 'folder']);
    expect(albumItemTypeEnum.enumValues).toEqual(['media']);
    expect(recycleResourceTypeEnum.enumValues).toEqual([
      'media',
      'album',
      'folder',
    ]);

    expect(albums.folderId.name).toBe('folder_id');
    expect(albums.status.default).toBe('published');
    expect(albums.visibility.default).toBe('public');
    expect(albums.isPinned.default).toBe(false);
    expect(albums.sortOrder.default).toBe(0);
    expect(albums.showContactButton.default).toBe(true);
    expect(albums.watermarkEnabled.default).toBe(false);
    expect(albums.allowDownload.default).toBe(true);
    expect(albums.allowShare.default).toBe(true);
    expect(albums.defaultGridDensity.default).toBe('small');
    expect(albums.photoSortOrder.default).toBe('desc');
    expect(albums.publicFirstPublishedAt.name).toBe('public_first_published_at');

    expect(albumShareLinks.targetType.default).toBe('album');
    expect(albumShareLinks.targetId.notNull).toBe(true);
    expect(albumShareLinks.albumId.notNull).toBe(false);
    expect(albumShareLinks.folderId.name).toBe('folder_id');

    expect(albumItems.mediaId.notNull).toBe(true);
    expect(newArrivalCampaigns.triggerSource.default).toBe('album_publish');
    expect(newArrivalCampaignItems.albumId.name).toBe('album_id');
    expect(pushDeliveries.albumId.name).toBe('album_id');
  });

  it('registers exactly one final-state 0000_baseline migration in Drizzle journal', () => {
    const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries).toHaveLength(1);
    expect(journal.entries[0]?.idx).toBe(0);
    expect(journal.entries[0]?.tag).toBe('0000_baseline');

    const baselineSql = readFileSync(BASELINE_PATH, 'utf8');
    expect(baselineSql).not.toContain('DROP TABLE');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS "folders"');
    expect(baselineSql).toContain('CREATE TABLE IF NOT EXISTS "albums"');
    expect(baselineSql).toContain('"status" "public"."album_status" DEFAULT \'published\' NOT NULL');
    expect(baselineSql).toContain('"visibility" "public"."album_visibility" DEFAULT \'public\' NOT NULL');
    expect(baselineSql).toContain('album_share_links_target_consistency_check');
    expect(baselineSql).toContain('album_items_media_only_check');
    expect(baselineSql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "album_items_album_media_uidx"');
    for (const table of LEGACY_TABLES) {
      expect(baselineSql).not.toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
  });

  const liveTestDbUrl = process.env.V2_MIGRATION_TEST_DATABASE_URL;
  const runLivePg = liveTestDbUrl ? it : it.skip;

  runLivePg(
    'applies 0000_baseline cleanly and idempotently on fresh PostgreSQL 17 with zero legacy objects',
    async () => {
      const client = postgres(liveTestDbUrl!, { max: 1 });
      try {
        const content = readFileSync(BASELINE_PATH, 'utf8');
        const statements = content
          .split('--> statement-breakpoint')
          .map((part) => part.trim())
          .filter(Boolean);

        const applyBaseline = async () => {
          await client.begin(async (tx) => {
            for (const stmt of statements) {
              await tx.unsafe(stmt);
            }
          });
        };

        // 1. Fresh deploy + idempotent re-execution
        await applyBaseline();
        await applyBaseline();

        // 2. Verify all 20 v2 tables exist and zero legacy tables/enums exist
        const tables = await client<Array<{ table_name: string }>>`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        `;
        const tableNames = new Set(tables.map((t) => t.table_name));
        expect(tableNames.size).toBe(20);
        for (const legacy of LEGACY_TABLES) {
          expect(tableNames.has(legacy)).toBe(false);
        }

        const enums = await client<Array<{ typname: string }>>`
          SELECT t.typname FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = 'public' AND t.typtype = 'e'
        `;
        const enumNames = new Set(enums.map((e) => e.typname));
        for (const legacy of LEGACY_ENUMS) {
          expect(enumNames.has(legacy)).toBe(false);
        }

        // 3. Verify final-state defaults on albums (published + public)
        const [org] = await client<Array<{ id: string }>>`
          INSERT INTO "organizations" ("name") VALUES ('v2-fresh-store') RETURNING "id"
        `;
        const orgId = org!.id;

        const [pubFolder] = await client<Array<{ id: string }>>`
          INSERT INTO "folders" ("organization_id", "slug", "name")
          VALUES (${orgId}, 'public-root', '{"zh-CN":"公开目录","en-US":"Public Root"}'::jsonb)
          RETURNING "id"
        `;
        const [privFolder] = await client<Array<{ id: string }>>`
          INSERT INTO "folders" ("organization_id", "parent_id", "slug", "name", "visibility")
          VALUES (${orgId}, ${pubFolder!.id}, 'private-child', '{"zh-CN":"私密目录","en-US":"Private Child"}'::jsonb, 'private')
          RETURNING "id"
        `;

        const [defaultAlbum] = await client<
          Array<{ id: string; status: string; visibility: string }>
        >`
          INSERT INTO "albums" ("organization_id", "folder_id", "title", "slug")
          VALUES (${orgId}, ${pubFolder!.id}, 'Default Published Album', 'PubDef1')
          RETURNING "id", "status", "visibility"
        `;
        expect(defaultAlbum?.status).toBe('published');
        expect(defaultAlbum?.visibility).toBe('public');

        await client`
          INSERT INTO "albums" ("organization_id", "folder_id", "title", "slug")
          VALUES (${orgId}, ${privFolder!.id}, 'Under Private Folder', 'PrivCh1')
        `;

        // 4. Verify folder chain SQL helpers work on fresh schema
        const db = drizzle(client, { schema });
        const visibleFolders = await db
          .select({ id: folders.id })
          .from(folders)
          .where(
            and(
              eq(folders.organizationId, orgId),
              eq(folders.visibility, 'public'),
              isNull(folders.deletedAt),
              folderChainIsPublicSql(folders.id),
            ),
          );
        expect(visibleFolders.map((r) => r.id)).toEqual([pubFolder!.id]);

        const visibleAlbums = await db
          .select({ id: albums.id })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, orgId),
              eq(albums.status, 'published'),
              eq(albums.visibility, 'public'),
              isNull(albums.deletedAt),
              albumFolderChainIsPublicSql(),
            ),
          );
        expect(visibleAlbums.map((r) => r.id)).toEqual([defaultAlbum!.id]);
      } finally {
        await client.end({ timeout: 5 });
      }
    },
  );
});
