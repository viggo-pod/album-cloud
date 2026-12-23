import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  albumItems,
  albums,
  folders,
  media,
  storeSettings,
} from '../db/schema.js';
import type { Database } from './database.js';
import type { StorageAdapter } from './storage.js';
import {
  albumFolderChainIsPublicSql,
  albumNotExpired,
  albumOrFolderChainHasWatermarkSql,
  folderChainHasWatermarkSql,
  folderChainIsPublicSql,
} from '../modules/album-lifecycle.js';

export interface CloudflarePurgeConfig {
  zoneId: string;
  purgeToken: string;
}

export interface R2PublicEdgeConfig {
  r2PublicWorkerOrigin?: string;
  publicBaseUrl?: string;
  cloudflarePurge?: CloudflarePurgeConfig;
}

export interface R2PublicEdgeStorageOptions extends R2PublicEdgeConfig {
  storage?: StorageAdapter;
}

export interface PublicEdgeVariant {
  canonicalKey: string;
  publicKey: string;
  contentType: string;
  variant: 'thumbnail' | 'medium';
}

const CANONICAL_PUBLIC_KEY_PREFIX = 'media/';
const FORBIDDEN_ORIGINAL_SEGMENT = '/original.';
const CLOUDFLARE_PURGE_BATCH_SIZE = 30;

function mediaPrefix(storageKey: string): string {
  const lastSlash = storageKey.lastIndexOf('/');
  return lastSlash > 0 ? storageKey.slice(0, lastSlash) : storageKey;
}

/** 将内部规范媒体键映射到 R2 Worker 仅允许读取的 `public/` 前缀（严禁暴露原图 `original.*`）。 */
export function toPublicEdgeKey(canonicalKey: string): string {
  if (
    !canonicalKey.startsWith(CANONICAL_PUBLIC_KEY_PREFIX) ||
    canonicalKey.includes(FORBIDDEN_ORIGINAL_SEGMENT)
  ) {
    throw new Error('Only non-original media variants may enter public R2 prefix');
  }
  return `public/${canonicalKey}`;
}

/** 列举媒体对象可进入公开 Worker 前缀的派生变体（图片为 thumbnail/medium，视频为 poster/video.mp4）。 */
export function listPublicEdgeVariants(record: {
  storageKey: string;
  kind: string;
}): PublicEdgeVariant[] {
  const prefix = mediaPrefix(record.storageKey);
  if (record.kind === 'video') {
    const posterCanonical = `${prefix}/poster.webp`;
    const videoCanonical = `${prefix}/video.mp4`;
    return [
      {
        canonicalKey: posterCanonical,
        publicKey: toPublicEdgeKey(posterCanonical),
        contentType: 'image/webp',
        variant: 'thumbnail',
      },
      {
        canonicalKey: videoCanonical,
        publicKey: toPublicEdgeKey(videoCanonical),
        contentType: 'video/mp4',
        variant: 'medium',
      },
    ];
  }
  const thumbnailCanonical = `${prefix}/thumbnail.webp`;
  const mediumCanonical = `${prefix}/medium.webp`;
  return [
    {
      canonicalKey: thumbnailCanonical,
      publicKey: toPublicEdgeKey(thumbnailCanonical),
      contentType: 'image/webp',
      variant: 'thumbnail',
    },
    {
      canonicalKey: mediumCanonical,
      publicKey: toPublicEdgeKey(mediumCanonical),
      contentType: 'image/webp',
      variant: 'medium',
    },
  ];
}

/** 收集指定相册封面与包含的全部媒体 ID，用于可见性变更时同步边缘前缀。 */
export async function collectAlbumMediaIds(
  database: Database,
  organizationId: string,
  albumId: string,
): Promise<string[]> {
  const [albumRow] = await database
    .select({ coverMediaId: albums.coverMediaId })
    .from(albums)
    .where(and(eq(albums.id, albumId), eq(albums.organizationId, organizationId)))
    .limit(1);
  if (!albumRow) {
    return [];
  }

  const itemRows = await database
    .select({
      mediaId: albumItems.mediaId,
    })
    .from(albumItems)
    .where(eq(albumItems.albumId, albumId));

  const ids = new Set<string>();
  if (albumRow?.coverMediaId) ids.add(albumRow.coverMediaId);
  for (const row of itemRows) {
    if (row.mediaId) ids.add(row.mediaId);
  }
  return Array.from(ids);
}

/** 判定媒资当前是否仍被任一已发布、未过期、公开可见的相册、公开文件夹封面或店铺 Logo 引用。 */
export async function isMediaPubliclyAccessible(
  database: Database,
  organizationId: string,
  mediaId: string,
): Promise<boolean> {
  const [record] = await database
    .select({
      id: media.id,
      publicationStatus: media.publicationStatus,
      processingStatus: media.processingStatus,
      deletedAt: media.deletedAt,
    })
    .from(media)
    .where(and(eq(media.id, mediaId), eq(media.organizationId, organizationId)))
    .limit(1);

  if (
    !record ||
    record.deletedAt !== null ||
    record.publicationStatus !== 'published' ||
    record.processingStatus !== 'ready'
  ) {
    return false;
  }

  const [publicAlbumRow, publicFolderRow, logoSettingRow] = await Promise.all([
    database
      .select({ id: albums.id })
      .from(albums)
      .leftJoin(albumItems, eq(albumItems.albumId, albums.id))
      .where(
        and(
          eq(albums.organizationId, organizationId),
          eq(albums.status, 'published'),
          eq(albums.visibility, 'public'),
          albumNotExpired(),
          isNull(albums.deletedAt),
          albumFolderChainIsPublicSql(),
          sql`NOT (${albumOrFolderChainHasWatermarkSql()})`,
          or(eq(albumItems.mediaId, mediaId), eq(albums.coverMediaId, mediaId)),
        ),
      )
      .limit(1),
    database
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.organizationId, organizationId),
          eq(folders.visibility, 'public'),
          isNull(folders.deletedAt),
          folderChainIsPublicSql(folders.id),
          sql`NOT (${folderChainHasWatermarkSql(folders.id)})`,
          eq(folders.coverMediaId, mediaId),
        ),
      )
      .limit(1),
    database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, organizationId),
          eq(storeSettings.key, 'logoUrl'),
        ),
      )
      .limit(1),
  ]);

  if (publicAlbumRow.length > 0 || publicFolderRow.length > 0) {
    return true;
  }
  const logoValue = logoSettingRow[0]?.value;
  return (
    typeof logoValue === 'string' &&
    logoValue.trim().startsWith(`/media/${mediaId}/`)
  );
}

/** 按 Cloudflare Cache Purge 单次最多 30 条上限分批清理公开媒资边缘缓存（不泄露 Bearer Token）。 */
export async function purgeCloudflareEdgeCache(
  config: CloudflarePurgeConfig,
  urls: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const uniqueUrls = Array.from(
    new Set(urls.map((url) => url.trim()).filter(Boolean)),
  );
  if (uniqueUrls.length === 0) return [];

  const endpoint = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(config.zoneId)}/purge_cache`;
  for (let index = 0; index < uniqueUrls.length; index += CLOUDFLARE_PURGE_BATCH_SIZE) {
    const chunk = uniqueUrls.slice(index, index + CLOUDFLARE_PURGE_BATCH_SIZE);
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.purgeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ files: chunk }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(
        `Cloudflare edge cache purge failed with HTTP ${response.status}`,
      );
    }
    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
    } | null;
    if (!payload?.success) {
      throw new Error('Cloudflare edge cache purge returned unsuccessful status');
    }
  }
  return uniqueUrls;
}

/** 将公开变体同步写入 R2 `public/` 前缀，或在相册/媒资转私密/下架/过期时立即移出公开前缀并清理边缘缓存。 */
export async function syncMediaPublicEdgeVisibility(
  input: R2PublicEdgeConfig & {
    database: Database;
    storage: StorageAdapter;
    organizationId: string;
    mediaIds: string[];
    fetchImpl?: typeof fetch;
  },
): Promise<{ publishedCount: number; revokedCount: number; purgedUrls: string[] }> {
  const workerOrigin = input.r2PublicWorkerOrigin?.trim().replace(/\/+$/, '');
  if (!workerOrigin || !input.storage.copyObject) {
    return { publishedCount: 0, revokedCount: 0, purgedUrls: [] };
  }
  const uniqueIds = Array.from(new Set(input.mediaIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { publishedCount: 0, revokedCount: 0, purgedUrls: [] };
  }

  const normalizedPublicBase = input.publicBaseUrl?.trim().replace(/\/+$/, '');
  const urlsToPurge: string[] = [];
  let publishedCount = 0;
  let revokedCount = 0;

  // 批量查询目标媒资与店铺 Logo，消除逐条循环 N+1 数据库查询
  const [mediaRows, logoSettingRows] = await Promise.all([
    input.database
      .select({
        id: media.id,
        kind: media.kind,
        storageKey: media.storageKey,
        publicationStatus: media.publicationStatus,
        processingStatus: media.processingStatus,
        deletedAt: media.deletedAt,
      })
      .from(media)
      .where(
        and(
          inArray(media.id, uniqueIds),
          eq(media.organizationId, input.organizationId),
        ),
      ),
    input.database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, input.organizationId),
          eq(storeSettings.key, 'logoUrl'),
        ),
      )
      .limit(1),
  ]);

  if (mediaRows.length === 0) {
    return { publishedCount: 0, revokedCount: 0, purgedUrls: [] };
  }

  const logoValue =
    typeof logoSettingRows[0]?.value === 'string'
      ? logoSettingRows[0].value.trim()
      : '';
  const candidateIds = mediaRows
    .filter(
      (record) =>
        record.deletedAt === null &&
        record.publicationStatus === 'published' &&
        record.processingStatus === 'ready',
    )
    .map((record) => record.id);

  const publiclyAccessibleIds = new Set<string>();
  if (candidateIds.length > 0) {
    const candidateIdSet = new Set(candidateIds);
    for (const candidateId of candidateIds) {
      if (logoValue.startsWith(`/media/${candidateId}/`)) {
        publiclyAccessibleIds.add(candidateId);
      }
    }
    const [publicAlbumRows, publicFolderRows] = await Promise.all([
      input.database
        .select({
          coverMediaId: albums.coverMediaId,
          itemMediaId: albumItems.mediaId,
        })
        .from(albums)
        .leftJoin(albumItems, eq(albumItems.albumId, albums.id))
        .where(
          and(
            eq(albums.organizationId, input.organizationId),
            eq(albums.status, 'published'),
            eq(albums.visibility, 'public'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            albumFolderChainIsPublicSql(),
            sql`NOT (${albumOrFolderChainHasWatermarkSql()})`,
            or(
              inArray(albumItems.mediaId, candidateIds),
              inArray(albums.coverMediaId, candidateIds),
            ),
          ),
        ),
      input.database
        .select({
          coverMediaId: folders.coverMediaId,
        })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, input.organizationId),
            eq(folders.visibility, 'public'),
            isNull(folders.deletedAt),
            folderChainIsPublicSql(folders.id),
            sql`NOT (${folderChainHasWatermarkSql(folders.id)})`,
            inArray(folders.coverMediaId, candidateIds),
          ),
        ),
    ]);
    for (const row of publicAlbumRows) {
      if (row.coverMediaId && candidateIdSet.has(row.coverMediaId)) {
        publiclyAccessibleIds.add(row.coverMediaId);
      }
      if (row.itemMediaId && candidateIdSet.has(row.itemMediaId)) {
        publiclyAccessibleIds.add(row.itemMediaId);
      }
    }
    for (const row of publicFolderRows) {
      if (row.coverMediaId && candidateIdSet.has(row.coverMediaId)) {
        publiclyAccessibleIds.add(row.coverMediaId);
      }
    }
  }

  for (const record of mediaRows) {
    const mediaId = record.id;
    const variants = listPublicEdgeVariants(record);
    const publiclyAccessible = publiclyAccessibleIds.has(mediaId);

    if (publiclyAccessible) {
      for (const variant of variants) {
        const [canonicalExists, publicExists] = await Promise.all([
          input.storage.exists(variant.canonicalKey),
          input.storage.exists(variant.publicKey),
        ]);
        if (canonicalExists && !publicExists) {
          await input.storage.copyObject(
            variant.canonicalKey,
            variant.publicKey,
            variant.contentType,
          );
          publishedCount += 1;
        }
      }
    } else {
      // 先删除 R2 公开前缀对象，即使后续 Purge API 瞬时抖动也保证边缘回源立即 404
      for (const variant of variants) {
        await input.storage.delete(variant.publicKey);
        urlsToPurge.push(`${workerOrigin}/${variant.publicKey}`);
      }
      const prefix = mediaPrefix(record.storageKey);
      if (prefix.startsWith(CANONICAL_PUBLIC_KEY_PREFIX)) {
        await input.storage.deletePrefix(`public/${prefix}`);
      }
      if (normalizedPublicBase) {
        urlsToPurge.push(
          `${normalizedPublicBase}/media/${encodeURIComponent(mediaId)}/thumbnail`,
          `${normalizedPublicBase}/media/${encodeURIComponent(mediaId)}/medium`,
        );
      }
      revokedCount += 1;
    }
  }

  let purgedUrls: string[] = [];
  if (input.cloudflarePurge && urlsToPurge.length > 0) {
    purgedUrls = await purgeCloudflareEdgeCache(
      input.cloudflarePurge,
      urlsToPurge,
      input.fetchImpl,
    );
  }

  return { publishedCount, revokedCount, purgedUrls };
}

/** 回收站物理销毁媒资时同步清理 R2 `public/media/<id>` 前缀及边缘缓存。 */
export async function revokePublicPrefixForDeletedMedia(
  input: R2PublicEdgeConfig & {
    storage: StorageAdapter;
    storagePrefix: string;
    mediaId?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<string[]> {
  const workerOrigin = input.r2PublicWorkerOrigin?.trim().replace(/\/+$/, '');
  if (!workerOrigin || !input.storagePrefix.startsWith(CANONICAL_PUBLIC_KEY_PREFIX)) {
    return [];
  }
  await input.storage.deletePrefix(`public/${input.storagePrefix}`);
  if (!input.cloudflarePurge) return [];

  const purgeTargets = [
    `${workerOrigin}/public/${input.storagePrefix}/thumbnail.webp`,
    `${workerOrigin}/public/${input.storagePrefix}/medium.webp`,
    `${workerOrigin}/public/${input.storagePrefix}/poster.webp`,
    `${workerOrigin}/public/${input.storagePrefix}/video.mp4`,
  ];
  const normalizedPublicBase = input.publicBaseUrl?.trim().replace(/\/+$/, '');
  if (normalizedPublicBase && input.mediaId) {
    purgeTargets.push(
      `${normalizedPublicBase}/media/${encodeURIComponent(input.mediaId)}/thumbnail`,
      `${normalizedPublicBase}/media/${encodeURIComponent(input.mediaId)}/medium`,
    );
  }
  return purgeCloudflareEdgeCache(
    input.cloudflarePurge,
    purgeTargets,
    input.fetchImpl,
  );
}
