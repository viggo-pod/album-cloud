import 'dotenv/config';

import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';

import {
  albums,
  albumItems,
  media,
  organizations,
  storeSettings,
} from '../db/schema.js';
import {
  createImageVariants,
  readImageMetadata,
} from '../infra/image-processing.js';
import { createDatabaseConnection } from '../infra/database.js';
import { normalizePhone } from '../modules/auth.js';

const ids = {
  publicAlbum: '00000000-0000-4000-8000-000000000010',
  privateAlbum: '00000000-0000-4000-8000-000000000011',
  publicMedia: '00000000-0000-4000-8000-000000000020',
} as const;

const email = (process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@example.com')
  .trim()
  .toLowerCase();
const phoneInput = process.env.E2E_ADMIN_PHONE;
const phone = phoneInput ? normalizePhone(phoneInput) : undefined;
const password = process.env.E2E_ADMIN_PASSWORD ?? 'e2e-password-12345';
const databaseUrl = process.env.DATABASE_URL;
const mediaRoot = process.env.MEDIA_ROOT ?? './data/media';
const databaseName = process.env.E2E_DATABASE_NAME;
let organizationId: string;

if (!databaseUrl) throw new Error('DATABASE_URL is required');
if (process.env.E2E_SEED !== '1')
  throw new Error('E2E_SEED=1 is required to run the E2E seed');
if (!databaseName || !/_e2e$/i.test(databaseName))
  throw new Error('E2E_DATABASE_NAME must end with _e2e');
if (!email.includes('@')) throw new Error('E2E_ADMIN_EMAIL must be valid');
if (phoneInput && !phone) throw new Error('E2E_ADMIN_PHONE must be valid');
if (password.length < 12)
  throw new Error('E2E_ADMIN_PASSWORD must contain at least 12 characters');

const database = createDatabaseConnection(databaseUrl);

async function seedMedia() {
  const directory = join(mediaRoot, 'media', 'e2e-public');
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-cloud-e2e-'),
  );
  const inputPath = join(temporaryDirectory, 'seed.png');
  try {
    const artwork = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800" viewBox="0 0 640 800"><defs><linearGradient id="bg" x2="0" y2="1"><stop stop-color="#f6f2eb"/><stop offset="1" stop-color="#e8e1d7"/></linearGradient><linearGradient id="knit" x2="1" y2="1"><stop stop-color="#a8b9a3"/><stop offset="1" stop-color="#718b73"/></linearGradient><filter id="shadow"><feGaussianBlur stdDeviation="18"/></filter></defs><rect width="640" height="800" fill="url(#bg)"/><ellipse cx="320" cy="670" rx="178" ry="24" fill="#b9afa2" opacity=".55" filter="url(#shadow)"/><path d="M225 190 160 220 105 370l82 38 26-55v245q107 38 214 0V353l26 55 82-38-55-150-65-30-38-44h-114z" fill="url(#knit)"/><path d="M264 176q56 75 112 0l20 25q-76 105-152 0z" fill="#6f8b71"/><path d="M238 280v265m164-265v265M185 410l54 14m162 0 54-14" fill="none" stroke="#96ad96" stroke-width="8" opacity=".45"/><circle cx="518" cy="120" r="90" fill="#fff" opacity=".22"/></svg>`,
    );
    await sharp(artwork).png().toFile(inputPath);
    const bytes = await readFile(inputPath);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const metadata = await readImageMetadata(inputPath);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'original.png'), bytes);
    await createImageVariants(inputPath, directory);

    const [existing] = await database.db
      .select({ id: media.id })
      .from(media)
      .where(eq(media.id, ids.publicMedia))
      .limit(1);
    const values = {
      id: ids.publicMedia,
      organizationId,
      storageKey: 'media/e2e-public/original.png',
      originalName: 'sage-knit-pullover.png',
      mimeType: 'image/png',
      byteSize: bytes.byteLength,
      width: metadata.width,
      height: metadata.height,
      sha256: digest,
      processingStatus: 'ready' as const,
      processingError: null,
      kind: 'image' as const,
      deletedAt: null,
    };
    if (existing) {
      await database.db
        .update(media)
        .set(values)
        .where(eq(media.id, ids.publicMedia));
    } else {
      await database.db.insert(media).values(values);
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function seedAdmin() {
  // 管理员认证已由环境变量 ADMIN_EMAIL / ADMIN_PASSWORD 托管，此处保留空操作以兼容历史种子流程
}

async function ensureSeedOrganization() {
  const [existing] = await database.db
    .select({ id: organizations.id })
    .from(organizations)
    .limit(1);
  if (existing) {
    organizationId = existing.id;
    return;
  }
  const [organization] = await database.db
    .insert(organizations)
    .values({ name: 'North Coast Studio' })
    .returning({ id: organizations.id });
  if (!organization) throw new Error('E2E organization was not created');
  organizationId = organization.id;
}

async function seedStorageAccounting() {
  const [totals] = await database.db
    .select({
      usedBytes: sql<number>`coalesce(sum(${media.byteSize}), 0)`,
      mediaCount: sql<number>`count(${media.id})`,
    })
    .from(media)
    .where(eq(media.organizationId, organizationId));
  await database.db
    .update(organizations)
    .set({
      usedBytes: Number(totals?.usedBytes ?? 0),
      mediaCount: Number(totals?.mediaCount ?? 0),
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, organizationId));
}

async function seedCatalog() {
  const [existingPublicAlbum] = await database.db
    .select({ id: albums.id })
    .from(albums)
    .where(eq(albums.id, ids.publicAlbum))
    .limit(1);
  const publicAlbumValues = {
    id: ids.publicAlbum,
    organizationId,
    title: 'Spring knit collection',
    slug: 'e2e-public-album',
    description: 'Easy layers in soft cotton and natural tones.',
    status: 'published' as const,
    visibility: 'public' as const,
    coverMediaId: ids.publicMedia,
    allowDownload: true,
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    updatedAt: new Date(),
  };
  if (existingPublicAlbum) {
    await database.db
      .update(albums)
      .set(publicAlbumValues)
      .where(eq(albums.id, ids.publicAlbum));
  } else {
    await database.db.insert(albums).values(publicAlbumValues);
  }
  await database.db
    .delete(albumItems)
    .where(eq(albumItems.albumId, ids.publicAlbum));
  await database.db.insert(albumItems).values([
    {
      albumId: ids.publicAlbum,
      itemType: 'media',
      mediaId: ids.publicMedia,
      caption: 'Soft sage cotton knit',
      sortOrder: 0,
    },
  ]);

  const [existingPrivateAlbum] = await database.db
    .select({ id: albums.id })
    .from(albums)
    .where(eq(albums.id, ids.privateAlbum))
    .limit(1);
  const privateAlbumValues = {
    id: ids.privateAlbum,
    organizationId,
    title: 'E2E Private Album',
    slug: 'e2e-private-album',
    description: 'Private draft used by access tests.',
    status: 'draft' as const,
    visibility: 'private' as const,
    coverMediaId: null,
    allowDownload: false,
    publishedAt: null,
    deletedAt: null,
    updatedAt: new Date(),
  };
  if (existingPrivateAlbum) {
    await database.db
      .update(albums)
      .set(privateAlbumValues)
      .where(eq(albums.id, ids.privateAlbum));
  } else {
    await database.db.insert(albums).values(privateAlbumValues);
  }
}

async function seedSettings() {
  const settings = {
    storeName: 'North Coast Studio',
    socialLinks: [
      { platform: 'WhatsApp', handleOrUrl: '+61400000000' },
      { platform: 'Phone', handleOrUrl: '+61400000000' },
      { platform: 'Email', handleOrUrl: 'e2e@example.com' },
    ],
  };
  for (const [key, value] of Object.entries(settings)) {
    await database.db
      .insert(storeSettings)
      .values({
        organizationId,
        key,
        value,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [storeSettings.organizationId, storeSettings.key],
        set: { value, updatedAt: new Date() },
      });
  }
}

try {
  await seedAdmin();
  await ensureSeedOrganization();
  await seedMedia();
  await seedStorageAccounting();
  await seedCatalog();
  await seedSettings();
  console.log('E2E seed completed');
} finally {
  await database.close();
}
