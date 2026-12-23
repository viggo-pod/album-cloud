import { and, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { randomUUID } from 'node:crypto';
import { FOLDER_MAX_DEPTH } from '@album-cloud/contracts';

import {
  albumItems,
  albumShareLinks,
  albums,
  auditLogs,
  folders,
  media,
  taskQueueTasks,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  collectAlbumMediaIds,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskRecord } from '../infra/task-queue.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export function albumNotExpired(now = new Date()) {
  return or(isNull(albums.expiresAt), gt(albums.expiresAt, now));
}

/**
 * 校验文件夹节点及其沿 parent_id 到根节点的完整祖先链（深度 <= 8，防环）均满足
 * visibility = 'public' 且 deleted_at IS NULL，防止私密/隐藏/已删父文件夹下的子项泄漏至公域。
 */
export function folderChainIsPublicSql(folderIdExpr: AnyPgColumn | SQL) {
  return sql`EXISTS (
    WITH RECURSIVE ancestor_chain(id, parent_id, depth, path) AS (
      SELECT f.id, f.parent_id, 1, ARRAY[f.id]
      FROM ${folders} f
      WHERE f.id = ${folderIdExpr}
        AND f.visibility = 'public'
        AND f.deleted_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, c.depth + 1, c.path || p.id
      FROM ${folders} p
      INNER JOIN ancestor_chain c ON p.id = c.parent_id
      WHERE c.depth < ${FOLDER_MAX_DEPTH}
        AND NOT (p.id = ANY(c.path))
        AND p.visibility = 'public'
        AND p.deleted_at IS NULL
    )
    SELECT 1 FROM ancestor_chain WHERE parent_id IS NULL
  )`;
}

/** 校验相册所在文件夹祖先链公开可达：根目录相册（folder_id IS NULL）直接通过，否则要求完整祖先链公开未删。 */
export function albumFolderChainIsPublicSql() {
  return sql`(${albums.folderId} IS NULL OR ${folderChainIsPublicSql(albums.folderId)})`;
}

/**
 * 校验文件夹节点及其沿 parent_id 到根节点的完整祖先链（深度 <= 8，防环）均满足
 * visibility <> 'hidden' 且 deleted_at IS NULL，防止「仅商家可见」目录内的私密分享链接或已兑换会话越权访问。
 */
export function folderChainNotHiddenOrDeletedSql(folderIdExpr: AnyPgColumn | SQL) {
  return sql`EXISTS (
    WITH RECURSIVE ancestor_chain(id, parent_id, depth, path) AS (
      SELECT f.id, f.parent_id, 1, ARRAY[f.id]
      FROM ${folders} f
      WHERE f.id = ${folderIdExpr}
        AND f.visibility <> 'hidden'
        AND f.deleted_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, c.depth + 1, c.path || p.id
      FROM ${folders} p
      INNER JOIN ancestor_chain c ON p.id = c.parent_id
      WHERE c.depth < ${FOLDER_MAX_DEPTH}
        AND NOT (p.id = ANY(c.path))
        AND p.visibility <> 'hidden'
        AND p.deleted_at IS NULL
    )
    SELECT 1 FROM ancestor_chain WHERE parent_id IS NULL
  )`;
}

/** 校验相册所在文件夹祖先链不含 hidden 或已删节点（根目录相册直接通过）。 */
export function albumFolderChainNotHiddenOrDeletedSql() {
  return sql`(${albums.folderId} IS NULL OR ${folderChainNotHiddenOrDeletedSql(albums.folderId)})`;
}

/**
 * 校验文件夹自身或其沿 parent_id 到根节点的祖先链（深度 <= 8，防环）是否任一开启文字水印保护。
 */
export function folderChainHasWatermarkSql(folderIdExpr: AnyPgColumn | SQL) {
  return sql`EXISTS (
    WITH RECURSIVE ancestor_chain(id, parent_id, watermark_enabled, depth, path) AS (
      SELECT f.id, f.parent_id, f.watermark_enabled, 1, ARRAY[f.id]
      FROM ${folders} f
      WHERE f.id = ${folderIdExpr}
        AND f.deleted_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, p.watermark_enabled, c.depth + 1, c.path || p.id
      FROM ${folders} p
      INNER JOIN ancestor_chain c ON p.id = c.parent_id
      WHERE c.depth < ${FOLDER_MAX_DEPTH}
        AND NOT (p.id = ANY(c.path))
        AND p.deleted_at IS NULL
    )
    SELECT 1 FROM ancestor_chain WHERE watermark_enabled = true
  )`;
}

/** 校验相册自身或其任一祖先文件夹是否开启文字水印保护。 */
export function albumOrFolderChainHasWatermarkSql() {
  return sql`(${albums.watermarkEnabled} = true OR (${albums.folderId} IS NOT NULL AND ${folderChainHasWatermarkSql(albums.folderId)}))`;
}

export interface PublicAlbumItemCounts {
  mediaCount: number;
}

/** 批量统计公开相册关联的已发布图片/视频数（与详情页口径一致，零 N+1）。 */
export async function loadBatchPublicAlbumItemCounts(
  database: Database,
  albumIds: string[],
): Promise<Map<string, PublicAlbumItemCounts>> {
  const result = new Map<string, PublicAlbumItemCounts>();
  if (albumIds.length === 0) return result;
  const uniqueIds = Array.from(new Set(albumIds));
  const mediaCountRows = await database
    .select({
      albumId: albumItems.albumId,
      count: sql<number>`count(*)`,
    })
    .from(albumItems)
    .innerJoin(media, eq(albumItems.mediaId, media.id))
    .where(
      and(
        inArray(albumItems.albumId, uniqueIds),
        eq(albumItems.itemType, 'media'),
        eq(media.processingStatus, 'ready'),
        eq(media.publicationStatus, 'published'),
        isNull(media.deletedAt),
      ),
    )
    .groupBy(albumItems.albumId);
  for (const id of uniqueIds) {
    result.set(id, { mediaCount: 0 });
  }
  for (const row of mediaCountRows) {
    result.set(row.albumId, { mediaCount: Number(row.count) });
  }
  return result;
}

/** 在当前事务内吊销指定相册尚未作废的私密分享链接及会话并写入审计日志。 */
export async function revokeAlbumShareLinks(
  transaction: Transaction,
  organizationId: string,
  adminUserId: string | null,
  albumId: string,
  reason: string,
): Promise<void> {
  const now = new Date();
  const revoked = await transaction
    .update(albumShareLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(albumShareLinks.organizationId, organizationId),
        eq(albumShareLinks.albumId, albumId),
        isNull(albumShareLinks.revokedAt),
      ),
    )
    .returning({ id: albumShareLinks.id });
  if (revoked.length === 0) return;
  await transaction.insert(auditLogs).values({
    organizationId,
    adminUserId,
    action: 'album_share.revoke_all',
    targetType: 'album',
    targetId: albumId,
    summary: { count: revoked.length, reason },
    createdAt: now,
  });
}

/** 在当前事务内批量吊销多个相册尚未作废的私密分享链接并写入审计日志。 */
export async function revokeAlbumsShareLinks(
  transaction: Transaction,
  organizationId: string,
  adminUserId: string | null,
  albumIds: readonly string[],
  reason: string,
): Promise<void> {
  const uniqueIds = Array.from(new Set(albumIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  const now = new Date();
  const revoked = await transaction
    .update(albumShareLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(albumShareLinks.organizationId, organizationId),
        eq(albumShareLinks.targetType, 'album'),
        inArray(albumShareLinks.targetId, uniqueIds),
        isNull(albumShareLinks.revokedAt),
      ),
    )
    .returning({ id: albumShareLinks.id });
  if (revoked.length === 0) return;
  await transaction.insert(auditLogs).values({
    organizationId,
    adminUserId,
    action: 'album_share.revoke_all',
    targetType: 'album',
    targetId: uniqueIds[0]!,
    summary: { count: revoked.length, albumCount: uniqueIds.length, reason },
    createdAt: now,
  });
}

/** 在当前事务内吊销指定文件夹列表尚未作废的私密分享链接并写入审计日志（命中 album_share_links_target_idx）。 */
export async function revokeFolderShareLinks(
  transaction: Transaction,
  organizationId: string,
  adminUserId: string | null,
  folderIds: readonly string[],
  reason: string,
): Promise<void> {
  const uniqueIds = Array.from(new Set(folderIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  const now = new Date();
  const revoked = await transaction
    .update(albumShareLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(albumShareLinks.organizationId, organizationId),
        eq(albumShareLinks.targetType, 'folder'),
        inArray(albumShareLinks.targetId, uniqueIds),
        isNull(albumShareLinks.revokedAt),
      ),
    )
    .returning({ id: albumShareLinks.id, folderId: albumShareLinks.folderId });
  if (revoked.length === 0) return;
  await transaction.insert(auditLogs).values({
    organizationId,
    adminUserId,
    action: 'folder_share.revoke_all',
    targetType: 'folder',
    targetId: uniqueIds[0]!,
    summary: { count: revoked.length, folderCount: uniqueIds.length, reason },
    createdAt: now,
  });
}

export async function scheduleAlbumExpiration(
  transaction: Transaction,
  input: {
    albumId: string;
    expiresAt: Date | null;
    organizationId: string;
  },
): Promise<void> {
  await transaction
    .update(taskQueueTasks)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(
      and(
        eq(taskQueueTasks.organizationId, input.organizationId),
        eq(taskQueueTasks.kind, 'report'),
        inArray(taskQueueTasks.status, ['queued', 'retry']),
        sql`${taskQueueTasks.payload}->>'task' = 'album-expiration'`,
        sql`${taskQueueTasks.payload}->>'albumId' = ${input.albumId}`,
      ),
    );

  if (!input.expiresAt) return;
  const [active] = await transaction
    .select({ id: taskQueueTasks.id })
    .from(taskQueueTasks)
    .where(
      and(
        eq(taskQueueTasks.organizationId, input.organizationId),
        eq(taskQueueTasks.kind, 'report'),
        inArray(taskQueueTasks.status, ['queued', 'retry']),
        sql`${taskQueueTasks.payload}->>'task' = 'album-expiration'`,
        sql`${taskQueueTasks.payload}->>'albumId' = ${input.albumId}`,
        sql`${taskQueueTasks.payload}->>'expiresAt' = ${input.expiresAt.toISOString()}`,
      ),
    )
    .limit(1);
  if (active) return;

  await transaction.insert(taskQueueTasks).values({
    organizationId: input.organizationId,
    kind: 'report',
    payload: {
      task: 'album-expiration',
      albumId: input.albumId,
      expiresAt: input.expiresAt.toISOString(),
    },
    idempotencyKey: `album-expiration:${input.albumId}:${input.expiresAt.toISOString()}:${randomUUID()}`,
    availableAt: input.expiresAt,
    maxAttempts: 5,
  });
}

export async function runAlbumExpirationTask(
  input: R2PublicEdgeStorageOptions & {
    assertLease: () => Promise<void>;
    database: Database;
    task: TaskRecord;
  },
): Promise<void> {
  const albumId = input.task.payload.albumId;
  const expiresAtValue = input.task.payload.expiresAt;
  if (typeof albumId !== 'string' || typeof expiresAtValue !== 'string') {
    throw new Error('Album expiration task payload is invalid');
  }
  const expectedExpiry = new Date(expiresAtValue);
  if (!Number.isFinite(expectedExpiry.getTime())) {
    throw new Error('Album expiration task expiry is invalid');
  }

  await input.assertLease();
  const expiredAlbum = await input.database.transaction(async (transaction) => {
    const [album] = await transaction
      .select()
      .from(albums)
      .where(eq(albums.id, albumId))
      .for('update');
    if (
      !album ||
      album.status !== 'published' ||
      album.deletedAt ||
      !album.expiresAt ||
      album.expiresAt.getTime() !== expectedExpiry.getTime() ||
      album.expiresAt.getTime() > Date.now()
    ) {
      return null;
    }

    const now = new Date();
    const [archived] = await transaction
      .update(albums)
      .set({ status: 'archived', updatedAt: now })
      .where(
        and(
          eq(albums.id, albumId),
          eq(albums.status, 'published'),
          eq(albums.expiresAt, expectedExpiry),
          isNull(albums.deletedAt),
        ),
      )
      .returning({ id: albums.id });
    if (!archived) return null;
    await transaction.insert(auditLogs).values({
      organizationId: album.organizationId,
      adminUserId: null,
      action: 'album.expire',
      targetType: 'album',
      targetId: album.id,
      summary: { expiresAt: expectedExpiry.toISOString(), source: 'task' },
      createdAt: now,
    });
    await revokeAlbumShareLinks(
      transaction,
      album.organizationId,
      null,
      album.id,
      'album_expired',
    );
    return { organizationId: album.organizationId, albumId: album.id };
  });

  if (expiredAlbum && input.storage && input.r2PublicWorkerOrigin) {
    const mediaIds = await collectAlbumMediaIds(
      input.database,
      expiredAlbum.organizationId,
      expiredAlbum.albumId,
    );
    await syncMediaPublicEdgeVisibility({
      database: input.database,
      storage: input.storage,
      organizationId: expiredAlbum.organizationId,
      mediaIds,
      r2PublicWorkerOrigin: input.r2PublicWorkerOrigin,
      publicBaseUrl: input.publicBaseUrl,
      cloudflarePurge: input.cloudflarePurge,
    });
  }
}
