import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import multipart from '@fastify/multipart';
import { ZipArchive } from 'archiver';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import {
  allMediaBatchActionSchema,
  watermarkConfigSchema,
} from '@album-cloud/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  folders,
  media,
  organizations,
  recycleBinItems,
  resumableUploadSessions,
  storeSettings,
  taskQueueTasks,
} from '../db/schema.js';
import {
  createImageExportVariants,
  createImageVariants,
  readImageMetadata,
  renderWatermarkedImage,
} from '../infra/image-processing.js';
import type { Database } from '../infra/database.js';
import {
  LocalizedAppError,
  extractLocalizedErrorMeta,
  sendLocalizedError,
} from '../i18n/index.js';
import { hasPrivateAlbumAccess } from './private-album-shares.js';
import {
  albumFolderChainIsPublicSql,
  albumFolderChainNotHiddenOrDeletedSql,
  albumNotExpired,
  albumOrFolderChainHasWatermarkSql,
  folderChainHasWatermarkSql,
  folderChainIsPublicSql,
} from './album-lifecycle.js';
import {
  LocalResumableUploadStore,
  type UploadCompletionContext,
  type ResumableUploadStore,
} from '../infra/resumable-upload.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import { serveStorageObjectWithRange } from '../infra/http-range.js';
import {
  syncMediaPublicEdgeVisibility,
  toPublicEdgeKey,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import {
  approvalOperationSchema,
  assertTrustedOrigin,
  requireAdmin,
  requireApprovedOperation,
  requirePermission,
  requireTrustedAppOrigin,
  roleCan,
} from './auth.js';
import {
  assertStorageCapacity,
  checkAndNotifyStorageQuotaAlert,
  createRecycleBinItem,
  finalizeStorageReservation,
  purgeAtFrom,
  releaseStorageReservation,
  reserveStorage,
  ensureOrganizationEntitlement,
  ensureStorageUsage,
  resolveEffectiveUploadLimits,
  resolveLimitForMediaExtension,
  StorageLimitError,
  UploadSizeExceededError,
} from './storage-lifecycle.js';
import { evaluateAndEnqueuePublicArrivals } from './new-arrivals.js';
import { isFeatureEnabled } from './settings.js';
import { parseUuidParam } from './validation-helpers.js';
import { registerMediaResumableRoutes } from './media-resumable-routes.js';
import type { FeishuWebhookConfig } from './feishu-webhook.js';

const EXPECTED_SHARP_FORMAT: Record<string, string> = {
  '.jpeg': 'jpeg',
  '.jpg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
};

const VALID_MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4A ',
  'qt  ',
  'dash',
]);

/** 仅读取文件前 N 字节魔数头，避免把整份大文件读入 Node 堆内存触发 OOM。 */
async function readFileHeaderBytes(
  filePath: string,
  maxBytes = 64,
): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  const buffer = Buffer.alloc(maxBytes);
  try {
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** 校验证照魔数头与容器特征，拦截脚本木马/SVG/HTML 伪装上传。 */
function assertValidMediaHeader(
  header: Buffer,
  extension: AllowedExtension,
  declaredMime: string,
): void {
  const signature = detectSignature(header.subarray(0, 16));
  if (signature !== declaredMime) {
    throw new LocalizedAppError('api.media.invalidSignature');
  }
  const lowerSnippet = header.toString('utf8').toLowerCase();
  if (
    lowerSnippet.includes('<?php') ||
    lowerSnippet.includes('<script') ||
    lowerSnippet.includes('<svg') ||
    lowerSnippet.includes('<html')
  ) {
    throw new LocalizedAppError('api.media.disallowedMarkup');
  }
  if (extension === '.mp4') {
    const majorBrand = header.subarray(8, 12).toString('ascii');
    if (header.length < 12 || !VALID_MP4_BRANDS.has(majorBrand)) {
      throw new LocalizedAppError('api.media.invalidMp4Brand');
    }
  }
}

const allowedFiles = {
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
} as const;

const mediaExportSchema = z
  .object({
    mediaIds: z.array(z.uuid()).min(1).max(100),
    watermarkText: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
const mediaListQuerySchema = z
  .object({
    ids: z.string().trim().max(4000).optional(),
    q: z.string().trim().max(120).optional(),
    kind: z.enum(['image', 'video']).optional(),
    unassigned: z.enum(['true', 'false']).optional(),
    publicationStatus: z.enum(['draft', 'published', 'archived']).optional(),
    sort: z.enum(['manual', 'name', 'newest']).default('manual'),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();
const mediaBatchPatchSchema = z
  .object({
    mediaIds: z.array(z.uuid()).min(1).max(100),
    copyText: z.string().trim().max(5_000).nullable().optional(),
    publicationStatus: z.enum(['draft', 'published', 'archived']).optional(),
  })
  .strict();
const mediaOrderSchema = z
  .object({
    items: z
      .array(
        z.object({ id: z.uuid(), sortOrder: z.number().int().nonnegative() }),
      )
      .min(1)
      .max(100),
  })
  .strict();
type AllowedExtension = keyof typeof allowedFiles;

async function createMediaExportArchive(
  outputPath: string,
  entries: Array<{ path: string; name: string }>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 0 } });
    const output = createWriteStream(outputPath);
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      archive.abort();
      output.destroy();
      reject(error);
    };
    archive.once('error', fail);
    archive.once('warning', fail);
    output.once('error', fail);
    output.once('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    archive.pipe(output);
    for (const entry of entries) archive.file(entry.path, { name: entry.name });
    void archive.finalize().catch(fail);
  });
}

/** 规范化 ZIP 内条目文件名，剥离路径遍历与控制字符并保证同包唯一。 */
export function sanitizeArchiveEntryName(
  originalName: string,
  mediaId: string,
  storageKey: string,
  usedNames: Set<string>,
): string {
  const rawBase = Array.from(basename(originalName || ''))
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code <= 0x1f || code === 0x7f || '<>:"/\\|?*'.includes(ch)) {
        return '_';
      }
      return ch;
    })
    .join('');
  const trimmed = rawBase.replace(/^\.+/, '').trim();
  const keyExt = extname(storageKey).toLowerCase();
  const baseWithExt = trimmed || `${mediaId}${keyExt || '.bin'}`;
  const currentExt = extname(baseWithExt);
  const safeExt = (currentExt || keyExt).slice(0, 16);
  const stemRaw = currentExt
    ? baseWithExt.slice(0, -currentExt.length)
    : baseWithExt;
  const stem = (stemRaw || mediaId.slice(0, 8)).slice(0, 96);
  let candidate = `${stem}${safeExt}`;
  if (!usedNames.has(candidate.toLowerCase())) {
    usedNames.add(candidate.toLowerCase());
    return candidate;
  }
  const shortId = mediaId.replace(/-/g, '').slice(0, 8);
  candidate = `${stem}-${shortId}${safeExt}`;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${stem}-${shortId}-${suffix}${safeExt}`;
    suffix += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

const MAX_CONCURRENT_ZIP_DOWNLOADS = 3;
let activeZipDownloads = 0;

/** 流式打包并响应多选原图/原视频 ZIP 下载（直接流式输出，零 /tmp 双倍磁盘放大，支持断连中止与字节上限拦截）。 */
export async function streamOriginalMediaZipDownload(input: {
  request: FastifyRequest;
  reply: FastifyReply;
  database: Database;
  storage: StorageAdapter;
  organizationId: string;
  adminId: string;
  maxUploadBytes: number;
  rows: Array<{
    id: string;
    originalName: string;
    storageKey: string;
    byteSize: number;
  }>;
  archiveFileName: string;
}): Promise<void> {
  if (
    !enforceRequestRate(
      input.request,
      input.reply,
      'media-batch-download',
      10,
      60_000,
      input.adminId,
      { keyBy: 'subject' },
    )
  ) {
    return;
  }

  if (activeZipDownloads >= MAX_CONCURRENT_ZIP_DOWNLOADS) {
    sendLocalizedError(input.reply, {
      status: 429,
      code: 'RATE_LIMITED',
      messageKey: 'api.common.tooManyRequests',
      requestId: input.request.id,
    });
    return;
  }

  const entitlement = await ensureOrganizationEntitlement(
    input.database,
    input.organizationId,
  );
  const { maxUploadBytes } = await resolveEffectiveUploadLimits(
    input.database,
    input.organizationId,
    { maxUploadBytes: input.maxUploadBytes },
    entitlement,
  );
  const totalBytes = input.rows.reduce((sum, row) => sum + row.byteSize, 0);
  if (totalBytes > maxUploadBytes * 20) {
    sendLocalizedError(input.reply, {
      status: 413,
      code: 'MEDIA_EXPORT_LIMIT_EXCEEDED',
      messageKey: 'api.media.exportSizeLimit',
      requestId: input.request.id,
    });
    return;
  }

  // 发送 200 响应头前确认全部存储对象存在，避免流式传输中途缺文件
  const existsChecks = await Promise.all(
    input.rows.map((record) => input.storage.exists(record.storageKey)),
  );
  if (existsChecks.some((ok) => !ok)) {
    sendLocalizedError(input.reply, {
      status: 404,
      code: 'NOT_FOUND',
      messageKey: 'api.media.selectedUnavailable',
      requestId: input.request.id,
    });
    return;
  }

  const safeArchiveName =
    input.archiveFileName
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 96) || 'photos-export.zip';
  const finalArchiveName = safeArchiveName.endsWith('.zip')
    ? safeArchiveName
    : `${safeArchiveName}.zip`;

  activeZipDownloads += 1;
  let responseStarted = false;
  let aborted = false;
  const archive = new ZipArchive({ zlib: { level: 0 } });
  const activeStreams = new Set<{ destroy: () => void }>();

  const onClientClose = () => {
    if (!input.reply.raw.writableEnded) {
      aborted = true;
      archive.abort();
      for (const stream of activeStreams) {
        stream.destroy();
      }
    }
  };
  input.request.raw.once('close', onClientClose);

  try {
    const usedNames = new Set<string>();
    const entryPlan = input.rows.map((record) => ({
      record,
      entryName: sanitizeArchiveEntryName(
        record.originalName,
        record.id,
        record.storageKey,
        usedNames,
      ),
    }));

    input.reply.hijack();
    responseStarted = true;
    input.reply.raw.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${finalArchiveName}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });

    const streamFinished = new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      archive.once('error', done);
      archive.once('warning', (warn) => {
        if (warn.code !== 'ENOENT') done(warn);
      });
      input.reply.raw.once('error', done);
      input.reply.raw.once('finish', () => done());
      input.reply.raw.once('close', () => {
        if (aborted) done();
      });
    });

    archive.pipe(input.reply.raw);

    for (const { record, entryName } of entryPlan) {
      if (aborted || input.request.raw.destroyed || input.reply.raw.destroyed) {
        aborted = true;
        archive.abort();
        break;
      }
      const source = input.storage.openRead(record.storageKey);
      const limiter = createByteLimitTransform(record.byteSize);
      activeStreams.add(source);
      activeStreams.add(limiter);
      source.once('error', (err) => limiter.destroy(err));
      limiter.once('close', () => {
        activeStreams.delete(source);
        activeStreams.delete(limiter);
      });
      source.pipe(limiter);
      archive.append(limiter, { name: entryName });
    }

    if (!aborted) {
      await archive.finalize();
    }
    await streamFinished;
  } catch (downloadError) {
    if (!aborted) {
      input.request.log.error(
        { err: downloadError, mediaCount: input.rows.length },
        'Batch media ZIP download failed',
      );
    }
    archive.abort();
    for (const stream of activeStreams) {
      stream.destroy();
    }
    if (responseStarted) {
      input.reply.raw.destroy();
      return;
    }
    sendLocalizedError(input.reply, {
      status: 500,
      code: 'MEDIA_EXPORT_FAILED',
      messageKey: 'api.media.exportCreateFailed',
      requestId: input.request.id,
    });
  } finally {
    input.request.raw.off('close', onClientClose);
    activeZipDownloads = Math.max(0, activeZipDownloads - 1);
  }
}

export interface MediaBatchFailure {
  id: string;
  reason: string;
}

type MediaTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * 在事务内批量软删媒资至回收站，记录原所属相册 ID 供还原重挂，并清理活跃相册引用与封面。
 * 严格遵守全局锁序：folders-tree:<orgId> -> folders(id ASC) -> albums(id ASC) -> media(id ASC) -> recycle_bin_items。
 */
export async function softDeleteMediaBatchInTx(
  transaction: MediaTransaction,
  input: {
    organizationId: string;
    adminId: string;
    deletedByName: string;
    mediaIds: string[];
    deletedAt: Date;
    purgeAt: Date;
    deletedWithAlbumId?: string;
    auditAction?: string;
  },
): Promise<{
  succeededIds: string[];
  failed: MediaBatchFailure[];
}> {
  const uniqueIds = Array.from(new Set(input.mediaIds));
  if (uniqueIds.length === 0) {
    return { succeededIds: [], failed: [] };
  }

  // 1. 事务顾问锁（同一事务可重入，保证与所有目录/相册/回收站写操作无锁序反转）
  await transaction.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${input.organizationId}`}))`,
  );

  // 2. 先按 id ASC 锁定受影响的活跃文件夹封面行
  await transaction
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.organizationId, input.organizationId),
        isNull(folders.deletedAt),
        inArray(folders.coverMediaId, uniqueIds),
      ),
    )
    .orderBy(asc(folders.id))
    .for('update');

  // 3. 按 id ASC 锁定所有受影响的活跃相册行（含封面引用或包含目标媒资的活跃相册）
  const linkedActiveAlbums = await transaction
    .select({ albumId: albumItems.albumId })
    .from(albumItems)
    .innerJoin(albums, eq(albumItems.albumId, albums.id))
    .where(
      and(
        eq(albums.organizationId, input.organizationId),
        isNull(albums.deletedAt),
        inArray(albumItems.mediaId, uniqueIds),
      ),
    );
  const coverActiveAlbums = await transaction
    .select({ id: albums.id })
    .from(albums)
    .where(
      and(
        eq(albums.organizationId, input.organizationId),
        isNull(albums.deletedAt),
        inArray(albums.coverMediaId, uniqueIds),
      ),
    );
  const albumIdsToLock = Array.from(
    new Set([
      ...linkedActiveAlbums.map((row) => row.albumId),
      ...coverActiveAlbums.map((row) => row.id),
      ...(input.deletedWithAlbumId ? [input.deletedWithAlbumId] : []),
    ]),
  ).sort();
  if (albumIdsToLock.length > 0) {
    await transaction
      .select({ id: albums.id })
      .from(albums)
      .where(
        and(
          eq(albums.organizationId, input.organizationId),
          inArray(albums.id, albumIdsToLock),
        ),
      )
      .orderBy(asc(albums.id))
      .for('update');
  }

  // 4. 最后按 id ASC 锁定目标媒资行
  const rows = await transaction
    .select({
      id: media.id,
      kind: media.kind,
      publicationStatus: media.publicationStatus,
      processingStatus: media.processingStatus,
      byteSize: media.byteSize,
      originalName: media.originalName,
    })
    .from(media)
    .where(
      and(
        eq(media.organizationId, input.organizationId),
        inArray(media.id, uniqueIds),
        isNull(media.deletedAt),
      ),
    )
    .orderBy(asc(media.id))
    .for('update');

  const rowById = new Map(rows.map((row) => [row.id, row]));
  const failed: MediaBatchFailure[] = [];
  const deletableRows: typeof rows = [];

  for (const mediaId of uniqueIds) {
    const row = rowById.get(mediaId);
    if (!row) {
      failed.push({ id: mediaId, reason: 'not_found' });
      continue;
    }
    if (row.processingStatus === 'pending') {
      failed.push({ id: mediaId, reason: 'upload_in_progress' });
      continue;
    }
    deletableRows.push(row);
  }

  if (deletableRows.length === 0) {
    return { succeededIds: [], failed };
  }

  const deletableIds = deletableRows.map((row) => row.id);
  const activeAlbumLinks = await transaction
    .select({
      mediaId: albumItems.mediaId,
      albumId: albumItems.albumId,
    })
    .from(albumItems)
    .innerJoin(albums, eq(albumItems.albumId, albums.id))
    .where(
      and(
        eq(albums.organizationId, input.organizationId),
        isNull(albums.deletedAt),
        inArray(albumItems.mediaId, deletableIds),
      ),
    );

  const albumIdsByMedia = new Map<string, Set<string>>();
  for (const link of activeAlbumLinks) {
    const set = albumIdsByMedia.get(link.mediaId) ?? new Set<string>();
    set.add(link.albumId);
    albumIdsByMedia.set(link.mediaId, set);
  }
  if (input.deletedWithAlbumId) {
    for (const mediaId of deletableIds) {
      const set = albumIdsByMedia.get(mediaId) ?? new Set<string>();
      set.add(input.deletedWithAlbumId);
      albumIdsByMedia.set(mediaId, set);
    }
  }

  // 软删媒资，并仅解除其在活跃相册与 deletedWithAlbumId 中的展示项（保留已软删相册的关联以便历史相册恢复）
  await transaction
    .update(media)
    .set({
      deletedAt: input.deletedAt,
      publicationStatus: 'archived',
    })
    .where(
      and(
        eq(media.organizationId, input.organizationId),
        inArray(media.id, deletableIds),
        isNull(media.deletedAt),
      ),
    );

  await transaction
    .delete(albumItems)
    .where(
      and(
        inArray(albumItems.mediaId, deletableIds),
        input.deletedWithAlbumId
          ? sql`EXISTS (SELECT 1 FROM ${albums} a WHERE a.id = ${albumItems.albumId} AND a.organization_id = ${input.organizationId} AND (a.deleted_at IS NULL OR a.id = ${input.deletedWithAlbumId}))`
          : sql`EXISTS (SELECT 1 FROM ${albums} a WHERE a.id = ${albumItems.albumId} AND a.organization_id = ${input.organizationId} AND a.deleted_at IS NULL)`,
      ),
    );

  await transaction
    .update(albums)
    .set({ coverMediaId: null, updatedAt: input.deletedAt })
    .where(
      and(
        eq(albums.organizationId, input.organizationId),
        input.deletedWithAlbumId
          ? or(isNull(albums.deletedAt), eq(albums.id, input.deletedWithAlbumId))
          : isNull(albums.deletedAt),
        inArray(albums.coverMediaId, deletableIds),
      ),
    );

  await transaction
    .update(folders)
    .set({ coverMediaId: null, updatedAt: input.deletedAt })
    .where(
      and(
        eq(folders.organizationId, input.organizationId),
        isNull(folders.deletedAt),
        inArray(folders.coverMediaId, deletableIds),
      ),
    );

  for (const row of deletableRows) {
    const albumIds = Array.from(albumIdsByMedia.get(row.id) ?? []);
    await createRecycleBinItem(transaction, {
      organizationId: input.organizationId,
      resourceType: 'media',
      resourceId: row.id,
      deletedAt: input.deletedAt,
      purgeAt: input.purgeAt,
      deletedBy: input.adminId,
      originalState: {
        kind: row.kind,
        status: row.publicationStatus,
        processingStatus: row.processingStatus,
        byteSize: row.byteSize,
        originalName: row.originalName,
        albumIds,
        ...(input.deletedWithAlbumId
          ? { deletedWithAlbumId: input.deletedWithAlbumId }
          : {}),
        deletedByName: input.deletedByName,
      },
    });
  }

  await transaction.insert(auditLogs).values({
    organizationId: input.organizationId,
    adminUserId: input.adminId,
    action: input.auditAction ?? 'media.batch_delete',
    targetType: input.deletedWithAlbumId ? 'album' : 'media',
    targetId: input.deletedWithAlbumId ?? deletableIds[0],
    summary: {
      mediaCount: deletableIds.length,
      failedCount: failed.length,
      purgeAt: input.purgeAt,
      deletedWithAlbumId: input.deletedWithAlbumId ?? null,
    },
  });

  return { succeededIds: deletableIds, failed };
}

export interface MediaOptions extends R2PublicEdgeStorageOptions {
  database: Database;
  appOrigin?: string;
  maxUploadBytes: number;
  mediaRoot: string;
  resumableUploads?: ResumableUploadStore;
  taskQueue?: TaskQueue;
  r2PresignedUrlTtlSeconds?: number;
  feishuWebhook?: FeishuWebhookConfig;
  storeName?: string;
}

import { canonicalPublicOrganizationId } from './public-organization.js';

export function extensionFor(filename: string): AllowedExtension | null {
  const extension = extname(basename(filename)).toLowerCase();
  return extension in allowedFiles ? (extension as AllowedExtension) : null;
}

export function detectSignature(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'video/mp4';
  }
  return null;
}

async function sha256ForFile(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }
  return digest.digest('hex');
}

function dto(row: typeof media.$inferSelect) {
  return {
    id: row.id,
    storageKey: row.storageKey,
    originalName: row.originalName,
    copyText: row.copyText,
    publicationStatus: row.publicationStatus,
    sortOrder: row.sortOrder,
    mimeType: row.mimeType,
    kind: row.kind,
    byteSize: row.byteSize,
    width: row.width,
    height: row.height,
    processingStatus: row.processingStatus,
    processingError: row.processingError,
    createdAt: row.createdAt,
  };
}

async function cleanupStoragePrefix(
  storage: StorageAdapter,
  prefix: string,
  taskQueue?: TaskQueue,
  organizationId = 'system',
): Promise<void> {
  try {
    await storage.deletePrefix(prefix);
  } catch (error) {
    if (!taskQueue) throw error;
    await taskQueue.enqueue({
      idempotencyKey: `storage-cleanup:${prefix}`,
      kind: 'upload',
      organizationId,
      payload: {
        error:
          error instanceof Error ? error.message : 'Storage cleanup failed',
        prefix,
        task: 'storage-cleanup',
      },
    });
  }
}

function mediaIdFromStorageKey(key: string): string {
  const segments = key.split('/');
  const mediaId = segments[1];
  if (
    segments.length !== 3 ||
    segments[0] !== 'media' ||
    !/^[0-9a-f-]{36}$/.test(mediaId ?? '') ||
    !segments[2]?.startsWith('original.')
  ) {
    throw new LocalizedAppError('api.media.uploadKeyInvalid');
  }
  return mediaId!;
}

function resumableProcessingMarker(sessionId: string): string {
  return `resumable:${sessionId}`;
}

async function assertResumableFinalizationOwner(
  database: Database,
  context: UploadCompletionContext['session'],
): Promise<void> {
  if (!context.finalizationOwner) {
    throw new LocalizedAppError('api.media.finalizationOwnerRequired');
  }
  const now = new Date();
  const [lease] = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(
      and(
        eq(resumableUploadSessions.id, context.id),
        eq(resumableUploadSessions.status, 'finalizing'),
        eq(
          resumableUploadSessions.finalizationOwner,
          context.finalizationOwner,
        ),
        gt(resumableUploadSessions.finalizationLeaseUntil, now),
      ),
    )
    .limit(1);
  if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
}

async function putStorageIfMissing(
  storage: StorageAdapter,
  input: Parameters<StorageAdapter['put']>[0],
): Promise<void> {
  if (await storage.exists(input.key)) return;
  try {
    await storage.put(input);
  } catch (error) {
    if (!(await storage.exists(input.key))) throw error;
  }
}

async function readResumableReservationId(
  database: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = await database
    .select({ reservationId: resumableUploadSessions.reservationId })
    .from(resumableUploadSessions)
    .where(eq(resumableUploadSessions.id, sessionId))
    .limit(1);
  return row?.reservationId ?? null;
}

async function setResumableReservationId(
  database: Database,
  sessionId: string,
  reservationId: string | null,
): Promise<void> {
  await database
    .update(resumableUploadSessions)
    .set({ reservationId, updatedAt: new Date() })
    .where(eq(resumableUploadSessions.id, sessionId));
}

async function abortResumableMedia(
  database: Database,
  storage: StorageAdapter,
  taskQueue: TaskQueue | undefined,
  session: UploadCompletionContext['session'],
): Promise<void> {
  const mediaId = mediaIdFromStorageKey(session.key);
  const [pending] = await database
    .select({
      id: media.id,
      organizationId: media.organizationId,
      storageKey: media.storageKey,
    })
    .from(media)
    .where(
      and(
        eq(media.id, mediaId),
        eq(media.organizationId, session.organizationId),
        eq(media.processingStatus, 'pending'),
        eq(media.processingError, resumableProcessingMarker(session.id)),
      ),
    )
    .limit(1);
  if (!pending) return;
  await cleanupStoragePrefix(
    storage,
    pending.storageKey.slice(0, pending.storageKey.lastIndexOf('/')),
    taskQueue,
    pending.organizationId,
  );
  const reservationId = await readResumableReservationId(database, session.id);
  if (reservationId) {
    await releaseStorageReservation(database, reservationId);
    await setResumableReservationId(database, session.id, null);
  }
  await database.delete(media).where(eq(media.id, pending.id));
}

/** 创建流式字节计数拦截器：只要传输字节超出上限立即中断流，防止伪造请求写满磁盘。 */
export function createByteLimitTransform(maxBytes: number): Transform {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
      if (received > maxBytes) {
        callback(new UploadSizeExceededError(maxBytes, received));
        return;
      }
      callback(null, chunk);
    },
  });
}

async function prepareResumableMedia(
  database: Database,
  context: UploadCompletionContext,
  storage?: StorageAdapter,
  taskQueue?: TaskQueue,
  systemLimits: { maxUploadBytes?: number } = {},
): Promise<void> {
  await context.assertOwner();
  const extension = extensionFor(context.session.originalName);
  if (!extension) throw new LocalizedAppError('api.media.fileTypeNotAllowed');
  const kind = extension === '.mp4' ? 'video' : 'image';
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-cloud-resumable-'),
  );
  const temporaryPath = join(temporaryDirectory, `input${extension}`);
  try {
    await pipeline(context.openRead(), createWriteStream(temporaryPath));
    const sourceStat = await stat(temporaryPath);
    if (sourceStat.size !== context.bytes) {
      throw new LocalizedAppError('api.media.byteCountMismatch');
    }
    const header = await readFileHeaderBytes(temporaryPath, 64);
    assertValidMediaHeader(header, extension, allowedFiles[extension]);
    const digest = await sha256ForFile(temporaryPath);
    if (digest !== context.sha256) throw new LocalizedAppError('api.media.checksumMismatch');
    const metadata =
      kind === 'image'
        ? await readImageMetadata(temporaryPath)
        : { width: 0, height: 0 };
    if (
      kind === 'image' &&
      'format' in metadata &&
      metadata.format !== EXPECTED_SHARP_FORMAT[extension]
    ) {
      throw new LocalizedAppError('api.media.imageExtMismatch');
    }
    const variantsDirectory = join(temporaryDirectory, 'variants');
    let storageBytes = sourceStat.size;
    if (kind === 'image') {
      await mkdir(variantsDirectory, { recursive: true });
      await createImageVariants(temporaryPath, variantsDirectory);
      const [thumbnail, medium] = await Promise.all([
        stat(join(variantsDirectory, 'thumbnail.webp')),
        stat(join(variantsDirectory, 'medium.webp')),
      ]);
      storageBytes += thumbnail.size + medium.size;
    }
    const entitlement = await ensureOrganizationEntitlement(
      database,
      context.session.organizationId,
    );
    const effectiveLimits = await resolveEffectiveUploadLimits(
      database,
      context.session.organizationId,
      systemLimits,
      entitlement,
    );
    const effectiveLimit = resolveLimitForMediaExtension(effectiveLimits, extension);
    if (sourceStat.size > effectiveLimit) {
      throw new UploadSizeExceededError(effectiveLimit, sourceStat.size);
    }
    const singleFileLimit =
      kind === 'video'
        ? Math.min(entitlement.singleFileMaxBytes, entitlement.maxVideoBytes)
        : entitlement.singleFileMaxBytes;
    if (storageBytes > singleFileLimit) {
      throw new StorageLimitError(
        kind === 'video'
          ? 'VIDEO_FILE_LIMIT_EXCEEDED'
          : 'SINGLE_FILE_LIMIT_EXCEEDED',
        'Upload exceeds the membership single-file limit',
        { limit: singleFileLimit, requested: storageBytes },
      );
    }
    const mediaId = mediaIdFromStorageKey(context.session.key);
    const processingMarker = resumableProcessingMarker(context.session.id);
    const reservationFence = context.session.finalizationOwner
      ? {
          sessionId: context.session.id,
          finalizationOwner: context.session.finalizationOwner,
        }
      : undefined;
    const [sameDigest] = await database
      .select()
      .from(media)
      .where(
        and(
          eq(media.organizationId, context.session.organizationId),
          eq(media.sha256, digest),
        ),
      )
      .limit(1);
    if (sameDigest && sameDigest.id !== mediaId) {
      if (sameDigest.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (sameDigest.processingStatus === 'ready') {
        await context.assertOwner();
        context.session.key = sameDigest.storageKey;
        return;
      }
      if (sameDigest.processingStatus === 'failed') {
        const [stale] = await database
          .delete(media)
          .where(
            and(
              eq(media.id, sameDigest.id),
              eq(media.processingStatus, 'failed'),
            ),
          )
          .returning({ storageKey: media.storageKey });
        if (!stale) throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
        if (storage) {
          await cleanupStoragePrefix(
            storage,
            stale.storageKey.slice(0, stale.storageKey.lastIndexOf('/')),
            taskQueue,
            context.session.organizationId,
          );
        }
      } else {
        throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
      }
    }
    const [existing] = await database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, mediaId),
          eq(media.organizationId, context.session.organizationId),
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (existing.sha256 !== digest) {
        throw new LocalizedAppError('api.media.sessionConflict');
      }
      if (existing.processingStatus === 'ready' && !existing.deletedAt) {
        await context.assertOwner();
        return;
      }
      if (existing.processingStatus !== 'pending') {
        throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
      }
      const prevReservationId = await readResumableReservationId(
        database,
        context.session.id,
      );
      if (existing.processingError !== processingMarker && prevReservationId) {
        await releaseStorageReservation(
          database,
          prevReservationId,
          'released',
          new Date(),
          reservationFence,
        ).catch(() => undefined);
      }
      const reservation = await reserveStorage(
        database,
        {
          organizationId: context.session.organizationId,
          bytes: existing.byteSize,
          mediaCount: 1,
          idempotencyKey: `resumable:${context.session.id}`,
        },
        reservationFence,
      );
      await setResumableReservationId(
        database,
        context.session.id,
        reservation.id,
      );
      await database.transaction(async (transaction) => {
        const [lease] = await transaction
          .select({ id: resumableUploadSessions.id })
          .from(resumableUploadSessions)
          .where(
            and(
              eq(resumableUploadSessions.id, context.session.id),
              eq(resumableUploadSessions.status, 'finalizing'),
              eq(
                resumableUploadSessions.finalizationOwner,
                context.session.finalizationOwner!,
              ),
              gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
            ),
          )
          .for('update')
          .limit(1);
        if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
        const [updated] = await transaction
          .update(media)
          .set({
            processingError: processingMarker,
          })
          .where(eq(media.id, existing.id))
          .returning({ id: media.id });
        if (!updated) throw new LocalizedAppError('api.resumable.completeFailed');
      });
      return;
    }
    let reservationId: string | undefined;
    try {
      await context.assertOwner();
      const reservation = await reserveStorage(
        database,
        {
          organizationId: context.session.organizationId,
          bytes: storageBytes,
          mediaCount: 1,
          idempotencyKey: `resumable:${context.session.id}`,
        },
        reservationFence,
      );
      reservationId = reservation.id;
      await setResumableReservationId(
        database,
        context.session.id,
        reservation.id,
      );
      await context.assertOwner();
      const [created] = await database.transaction(async (transaction) => {
        const [lease] = await transaction
          .select({ id: resumableUploadSessions.id })
          .from(resumableUploadSessions)
          .where(
            and(
              eq(resumableUploadSessions.id, context.session.id),
              eq(resumableUploadSessions.status, 'finalizing'),
              eq(
                resumableUploadSessions.finalizationOwner,
                context.session.finalizationOwner!,
              ),
              gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
            ),
          )
          .for('update')
          .limit(1);
        if (!lease) throw new LocalizedAppError('api.media.finalizationLeaseLost');
        return transaction
          .insert(media)
          .values({
            id: mediaId,
            organizationId: context.session.organizationId,
            storageKey: context.session.key,
            originalName: basename(context.session.originalName),
            mimeType: allowedFiles[extension],
            kind,
            byteSize: storageBytes,
            width: metadata.width,
            height: metadata.height,
            sha256: digest,
            processingError: processingMarker,
            processingStatus: 'pending',
          })
          .returning();
      });
      if (!created) throw new LocalizedAppError('api.resumable.completeFailed');
    } catch (error) {
      if (reservationId)
        await releaseStorageReservation(
          database,
          reservationId,
          'released',
          new Date(),
          reservationFence,
        ).catch(() => undefined);
      const [duplicate] = await database
        .select()
        .from(media)
        .where(
          and(
            eq(media.organizationId, context.session.organizationId),
            eq(media.sha256, digest),
          ),
        )
        .limit(1);
      if (duplicate?.deletedAt) {
        throw new LocalizedAppError('api.media.inRecycleBin');
      }
      if (duplicate?.processingStatus === 'ready') {
        context.session.key = duplicate.storageKey;
        return;
      }
      throw error;
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function finalizeResumableMedia(
  database: Database,
  storage: StorageAdapter,
  taskQueue: TaskQueue | undefined,
  session: UploadCompletionContext['session'],
  result: { key: string; bytes: number; sha256: string },
): Promise<typeof media.$inferSelect> {
  await assertResumableFinalizationOwner(database, session);
  const extension = extensionFor(session.originalName);
  if (!extension) throw new LocalizedAppError('api.media.fileTypeNotAllowed');
  const mediaId = mediaIdFromStorageKey(result.key);
  const finalizationOwner = session.finalizationOwner;
  if (!finalizationOwner) {
    throw new LocalizedAppError('api.media.finalizationOwnerRequired');
  }
  const [record] = await database
    .select()
    .from(media)
    .where(
      and(
        eq(media.id, mediaId),
        eq(media.organizationId, session.organizationId),
      ),
    )
    .limit(1);
  if (!record) throw new LocalizedAppError('api.resumable.completeFailed');
  const pendingReservationId = await readResumableReservationId(
    database,
    session.id,
  );
  if (record.processingStatus === 'ready' && !record.deletedAt) {
    if (pendingReservationId) {
      const finalized = await finalizeStorageReservation(
        database,
        pendingReservationId,
        record.byteSize,
        1,
        new Date(),
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return record;
  }
  if (record.kind === 'video') {
    if (!taskQueue) throw new LocalizedAppError('api.media.videoQueueUnavailable');
    await assertResumableFinalizationOwner(database, session);
    const [pending] = await database
      .update(media)
      .set({ processingError: null })
      .where(
        and(
          eq(media.id, record.id),
          eq(media.organizationId, session.organizationId),
          eq(media.processingStatus, 'pending'),
        ),
      )
      .returning();
    if (!pending) throw new LocalizedAppError('api.resumable.completeFailed');
    let responseRecord = pending;
    try {
      await taskQueue.enqueue({
        idempotencyKey: `video-transcode:${record.id}`,
        kind: 'transcode',
        organizationId: record.organizationId,
        payload: { mediaId: record.id, task: 'video' },
      });
    } catch (error) {
      const [failed] = await database
        .update(media)
        .set({
          processingError:
            error instanceof Error
              ? error.message.slice(0, 500)
              : 'Video processing queue is unavailable',
          processingStatus: 'failed',
        })
        .where(eq(media.id, record.id))
        .returning();
      responseRecord = failed ?? pending;
    }
    if (pendingReservationId) {
      const finalized = await finalizeStorageReservation(
        database,
        pendingReservationId,
        record.byteSize,
        1,
        new Date(),
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return responseRecord;
  }
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-cloud-resumable-finalize-'),
  );
  const temporaryPath = join(temporaryDirectory, `input${extension}`);
  try {
    await pipeline(
      storage.openRead(result.key),
      createWriteStream(temporaryPath),
    );
    const fileStat = await stat(temporaryPath);
    const header = await readFileHeaderBytes(temporaryPath, 64);
    if ((await sha256ForFile(temporaryPath)) !== result.sha256) {
      throw new LocalizedAppError('api.media.checksumMismatch');
    }
    assertValidMediaHeader(header, extension, record.mimeType);
    const variantsDirectory = join(temporaryDirectory, 'variants');
    let storageBytes = fileStat.size;
    if (record.kind === 'image') {
      await mkdir(variantsDirectory, { recursive: true });
      await createImageVariants(temporaryPath, variantsDirectory);
      const [thumbnail, medium] = await Promise.all([
        stat(join(variantsDirectory, 'thumbnail.webp')),
        stat(join(variantsDirectory, 'medium.webp')),
      ]);
      storageBytes += thumbnail.size + medium.size;
      const prefix = result.key.slice(0, result.key.lastIndexOf('/'));
      await assertResumableFinalizationOwner(database, session);
      await putStorageIfMissing(storage, {
        key: `${prefix}/thumbnail.webp`,
        body: createReadStream(join(variantsDirectory, 'thumbnail.webp')),
        contentLength: thumbnail.size,
        contentType: 'image/webp',
      });
      await assertResumableFinalizationOwner(database, session);
      await putStorageIfMissing(storage, {
        key: `${prefix}/medium.webp`,
        body: createReadStream(join(variantsDirectory, 'medium.webp')),
        contentLength: medium.size,
        contentType: 'image/webp',
      });
    }
    if (storageBytes !== record.byteSize) {
      throw new LocalizedAppError('api.media.byteCountMismatch');
    }
    await assertResumableFinalizationOwner(database, session);
    const now = new Date();
    const leaseNow = now.toISOString();
    const [ready] = await database
      .update(media)
      .set({
        processingStatus: 'ready',
        processingError: null,
      })
      .where(
        and(
          eq(media.id, record.id),
          eq(media.organizationId, session.organizationId),
          eq(media.processingStatus, 'pending'),
          sql`exists (
              select 1
              from resumable_upload_sessions
              where id = ${session.id}
                and status = 'finalizing'
                and finalization_owner = ${finalizationOwner}
                and finalization_lease_until > ${leaseNow}::timestamptz
            )`,
        ),
      )
      .returning();
    const [latest] = ready
      ? [ready]
      : await database
          .select()
          .from(media)
          .where(eq(media.id, record.id))
          .limit(1);
    const committed = latest;
    if (
      !committed ||
      (committed.processingStatus !== 'ready' && !committed.deletedAt)
    ) {
      throw new LocalizedAppError('api.media.finalizationLeaseLost');
    }
    const committedReservationId = await readResumableReservationId(
      database,
      session.id,
    );
    if (committedReservationId) {
      await assertResumableFinalizationOwner(database, session);
      const finalized = await finalizeStorageReservation(
        database,
        committedReservationId,
        storageBytes,
        1,
        now,
        { sessionId: session.id, finalizationOwner },
      );
      await setResumableReservationId(database, session.id, null);
      if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
    }
    return committed;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function sendMediaUploadError(
  reply: FastifyReply,
  error: unknown,
  requestId: string,
): void {
  if (error instanceof UploadSizeExceededError) {
    sendLocalizedError(reply, {
      status: 413,
      code: error.code,
      messageKey: error.messageKey,
      params: error.messageParams,
      details: { limit: error.limit, received: error.received },
      requestId,
    });
    return;
  }
  if (error instanceof Error && error.message === 'MEDIA_RESTORE_EXPIRED') {
    sendLocalizedError(reply, {
      status: 410,
      code: 'GONE',
      messageKey: 'api.storage.recycleNotRestorable',
      requestId,
    });
    return;
  }
  if (error instanceof StorageLimitError) {
    sendLocalizedError(reply, {
      status: 409,
      code: error.code,
      messageKey: error.messageKey,
      details: error.details,
      requestId,
    });
    return;
  }
  const errorMeta = extractLocalizedErrorMeta(error);
  if (errorMeta.messageKey === 'api.media.uploadAlreadyInProgress') {
    sendLocalizedError(reply, {
      status: 409,
      code: 'MEDIA_UPLOAD_IN_PROGRESS',
      messageKey: 'api.media.uploadAlreadyInProgress',
      params: errorMeta.messageParams,
      requestId,
    });
    return;
  }
  sendLocalizedError(reply, {
    status: 400,
    code: 'UPLOAD_REJECTED',
    messageKey: errorMeta.messageKey ?? 'api.media.uploadRejected',
    params: errorMeta.messageParams,
    requestId,
  });
}

/** 读取组织水印配置并在内存渲染水印图；缺少有效水印文字时 fail-closed 返回 403。 */
export async function renderWatermarkedMediaOrFailClosed(input: {
  database: Database;
  organizationId: string;
  storage: StorageAdapter;
  storageKey: string;
  reply: FastifyReply;
  requestId: string;
}): Promise<Awaited<ReturnType<typeof renderWatermarkedImage>> | null> {
  const [wmSetting] = await input.database
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, input.organizationId),
        eq(storeSettings.key, 'watermarkConfig'),
      ),
    )
    .limit(1);
  const wmConfig = watermarkConfigSchema.safeParse(wmSetting?.value ?? {});
  if (!wmConfig.success || !wmConfig.data.text.trim()) {
    // 启用水印保护但缺少有效水印文本时 fail-closed，严禁回落输出未加水印的图片或原图
    sendLocalizedError(input.reply, {
      status: 403,
      code: 'FORBIDDEN',
      messageKey: 'api.media.watermarkConfigMissing',
      requestId: input.requestId,
    });
    return null;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of input.storage.openRead(input.storageKey)) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return renderWatermarkedImage(Buffer.concat(chunks), {
    text: wmConfig.data.text.trim(),
    position: wmConfig.data.position,
    opacity: wmConfig.data.opacity,
    fontSize: wmConfig.data.fontSize,
  });
}

export function mediaUrl(
  id: string,
  variant: 'original' | 'thumbnail' | 'medium' = 'medium',
): string {
  return `/media/${encodeURIComponent(id)}/${variant}`;
}

const mediaPreflightSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            byteSize: z.number().int().positive(),
            originalName: z.string().trim().min(1).max(255),
            mimeType: z.string().trim().max(120).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

/** 统一为新建或回收站恢复的视频媒资入队转码任务，队列不可用时将状态收敛为 failed 避免假就绪。 */
export async function enqueueVideoTranscodeTask(input: {
  database: Database;
  taskQueue: TaskQueue | undefined;
  organizationId: string;
  mediaRecord: typeof media.$inferSelect;
  idempotencyKey: string;
}): Promise<typeof media.$inferSelect> {
  try {
    if (!input.taskQueue) {
      throw new Error('Video processing queue is unavailable');
    }
    await input.taskQueue.enqueue({
      idempotencyKey: input.idempotencyKey,
      kind: 'transcode',
      organizationId: input.organizationId,
      payload: { mediaId: input.mediaRecord.id, task: 'video' },
    });
    return input.mediaRecord;
  } catch (error) {
    const [failed] = await input.database
      .update(media)
      .set({
        processingError:
          error instanceof Error
            ? error.message.slice(0, 500)
            : 'Video processing queue is unavailable',
        processingStatus: 'failed',
      })
      .where(eq(media.id, input.mediaRecord.id))
      .returning();
    return failed ?? input.mediaRecord;
  }
}

export function registerMediaRoutes(
  app: FastifyInstance,
  options: MediaOptions,
): void {
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);
  const storage: StorageAdapter =
    options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const resumableUploads =
    options.resumableUploads ??
    new LocalResumableUploadStore(
      join(options.mediaRoot, '.uploads'),
      storage,
      options.database,
    );
  app.register(multipart, {
    limits: {
      fileSize: options.maxUploadBytes,
    },
  });

  app.get('/media/:id/:variant', async (request, reply) => {
    const rawParams = request.params as {
      id?: string;
      variant?: string;
    };
    const id = parseUuidParam(rawParams.id);
    const variant = rawParams.variant;
    if (!id || !['original', 'thumbnail', 'medium'].includes(variant ?? '')) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const organizationId = await canonicalPublicOrganizationId(
      options.database,
    );
    if (!organizationId) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const [record] = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, id),
          eq(media.organizationId, organizationId),
          isNull(media.deletedAt),
          eq(media.publicationStatus, 'published'),
          eq(media.processingStatus, 'ready'),
        ),
      )
      .limit(1);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    const [albumRows, publicFolderRows] = await Promise.all([
      options.database
        .select({
          id: albums.id,
          allowDownload: albums.allowDownload,
          visibility: albums.visibility,
          chainPublic: sql<boolean>`${albumFolderChainIsPublicSql()}`,
          watermarkRequired: sql<boolean>`${albumOrFolderChainHasWatermarkSql()}`,
        })
        .from(albums)
        .leftJoin(albumItems, eq(albumItems.albumId, albums.id))
        .where(
          and(
            eq(albums.status, 'published'),
            albumNotExpired(),
            eq(albums.organizationId, organizationId),
            eq(albums.organizationId, record.organizationId),
            isNull(albums.deletedAt),
            inArray(albums.visibility, ['public', 'private']),
            albumFolderChainNotHiddenOrDeletedSql(),
            or(eq(albumItems.mediaId, id), eq(albums.coverMediaId, id)),
          ),
        ),
      options.database
        .select({
          id: folders.id,
          watermarkRequired: sql<boolean>`${folderChainHasWatermarkSql(folders.id)}`,
        })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, organizationId),
            eq(folders.visibility, 'public'),
            isNull(folders.deletedAt),
            folderChainIsPublicSql(folders.id),
            eq(folders.coverMediaId, id),
          ),
        ),
    ]);
    const albumAccess = [];
    let privateShareAccess = false;
    for (const album of albumRows) {
      if (album.visibility === 'public' && album.chainPublic) {
        albumAccess.push(album);
      } else if (await hasPrivateAlbumAccess(options.database, request, album.id)) {
        // 非开放链（私密相册或位于私密文件夹内）经分享会话授权后仅可见缩略图/中图，原图下载强制关闭
        privateShareAccess = true;
        albumAccess.push({ ...album, allowDownload: false });
      }
    }
    const hasPublicFolderCover = publicFolderRows.length > 0;
    let isStoreLogo = false;
    if (!albumAccess.length && !hasPublicFolderCover) {
      if (variant !== 'original') {
        const [logoSetting] = await options.database
          .select({ value: storeSettings.value })
          .from(storeSettings)
          .where(
            and(
              eq(storeSettings.organizationId, record.organizationId),
              eq(storeSettings.key, 'logoUrl'),
            ),
          )
          .limit(1);
        isStoreLogo =
          typeof logoSetting?.value === 'string' &&
          logoSetting.value.trim().startsWith(`/media/${id}/`);
      }
      if (!isStoreLogo) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.notFound',
          requestId: request.id,
        });
        return;
      }
    }
    if (
      variant === 'original' &&
      (privateShareAccess ||
        (record.kind !== 'video' &&
          !albumAccess.some((row) => row.allowDownload)))
    ) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.downloadDisabled',
        requestId: request.id,
      });
      return;
    }
    if (
      variant === 'original' &&
      !(await isFeatureEnabled(options.database, organizationId, 'downloads'))
    ) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.downloadDisabled',
        requestId: request.id,
      });
      return;
    }
    const prefix = record.storageKey.slice(
      0,
      record.storageKey.lastIndexOf('/'),
    );
    const key =
      record.kind === 'video'
        ? variant === 'thumbnail'
          ? `${prefix}/poster.webp`
          : `${prefix}/video.mp4`
        : variant === 'original'
          ? record.storageKey
          : `${prefix}/${variant}.webp`;
    const contentType =
      record.kind === 'video'
        ? variant === 'thumbnail'
          ? 'image/webp'
          : 'video/mp4'
        : variant === 'original'
          ? record.mimeType
          : 'image/webp';
    const requiresWatermark =
      record.kind === 'image' &&
      !isStoreLogo &&
      (albumAccess.some((row) => Boolean(row.watermarkRequired)) ||
        publicFolderRows.some((row) => Boolean(row.watermarkRequired)));

    // 开启文字水印保护的相册图片或水印文件夹封面：禁止走 R2 public/ 或直连原图，实时内存合成带水印图且不破坏私有桶干净原图
    if (requiresWatermark) {
      if (!(await storage.exists(key))) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.variantNotFound',
          requestId: request.id,
        });
        return;
      }
      const rendered = await renderWatermarkedMediaOrFailClosed({
        database: options.database,
        organizationId,
        storage,
        storageKey: key,
        reply,
        requestId: request.id,
      });
      if (!rendered) {
        return;
      }
      reply
        .header('content-type', rendered.contentType)
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(rendered.data);
      return;
    }

    const hasPublicAccess =
      !requiresWatermark &&
      (isStoreLogo ||
        hasPublicFolderCover ||
        albumAccess.some((row) => row.visibility === 'public'));
    const cacheControl =
      !hasPublicAccess || privateShareAccess
        ? 'private, no-store'
        : 'public, max-age=31536000, immutable';

    if (storage.getSignedUrl) {
      if (!(await storage.exists(key))) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.variantNotFound',
          requestId: request.id,
        });
        return;
      }
      const workerOrigin = options.r2PublicWorkerOrigin
        ?.trim()
        .replace(/\/+$/, '');
      if (hasPublicAccess && variant !== 'original' && workerOrigin) {
        const publicKey = toPublicEdgeKey(key);
        if (!(await storage.exists(publicKey)) && storage.copyObject) {
          await storage.copyObject(key, publicKey, contentType);
        }
        return reply
          .code(302)
          .header('cache-control', 'public, max-age=300')
          .header('x-content-type-options', 'nosniff')
          .redirect(`${workerOrigin}/${publicKey}`);
      }
      const signedUrl = await storage.getSignedUrl(key, {
        expiresInSeconds: options.r2PresignedUrlTtlSeconds ?? 120,
        responseContentType: contentType,
        responseCacheControl: 'private, no-store',
      });
      return reply
        .code(302)
        .header('cache-control', 'private, no-store')
        .header('vary', 'Cookie')
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .redirect(signedUrl);
    }

    const served = await serveStorageObjectWithRange(request, reply, {
      storage,
      key,
      contentType,
      cacheControl,
    });
    if (!served) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.variantNotFound',
        requestId: request.id,
      });
      return;
    }
    return reply;
  });

  app.post('/api/v1/admin/media', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(request, reply, 'media-upload', 60, 60_000, admin.id, {
        keyBy: 'subject',
      })
    )
      return;

    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const effectiveLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
      entitlement,
    );
    const { maxUploadBytes } = effectiveLimits;

    const uploaded = [];
    try {
      for await (const file of request.files({
        limits: {
          fileSize: maxUploadBytes,
        },
      })) {
        const extension = extensionFor(file.filename);
        if (!extension || file.mimetype !== allowedFiles[extension]) {
          file.file.resume();
          sendLocalizedError(reply, {
            status: 400,
            code: 'UPLOAD_REJECTED',
            messageKey: 'api.media.mimeMismatch',
            requestId: request.id,
          });
          return;
        }
        const effectiveFileLimit = resolveLimitForMediaExtension(
          effectiveLimits,
          extension,
        );

        const temporaryDirectory = await mkdtemp(
          join(tmpdir(), 'album-cloud-upload-'),
        );
        const temporaryPath = join(temporaryDirectory, `input${extension}`);
        let reservationId: string | undefined;
        let createdId: string | undefined;
        let directoryKey: string | undefined;
        try {
          await pipeline(
            file.file,
            createByteLimitTransform(effectiveFileLimit),
            createWriteStream(temporaryPath),
          );
          if (file.file.truncated) {
            throw new UploadSizeExceededError(
              effectiveFileLimit,
              effectiveFileLimit + 1,
            );
          }
          const uploadedStat = await stat(temporaryPath);
          if (uploadedStat.size <= 0) {
            throw new Error('Uploaded file must not be empty');
          }
          if (uploadedStat.size > effectiveFileLimit) {
            throw new UploadSizeExceededError(
              effectiveFileLimit,
              uploadedStat.size,
            );
          }
        const header = await readFileHeaderBytes(temporaryPath, 64);
        assertValidMediaHeader(header, extension, allowedFiles[extension]);
        const digest = await sha256ForFile(temporaryPath);
        const [existing] = await options.database
          .select()
          .from(media)
          .where(
            and(
              eq(media.sha256, digest),
              eq(media.organizationId, admin.organizationId!),
            ),
          )
          .limit(1);
        if (
          existing &&
          !existing.deletedAt &&
          existing.processingStatus === 'ready'
        ) {
          uploaded.push(dto(existing));
          continue;
        }
        if (existing && !existing.deletedAt) {
          if (existing.processingStatus === 'pending') {
            throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
          }
          const [stale] = await options.database
            .delete(media)
            .where(
              and(
                eq(media.id, existing.id),
                eq(media.processingStatus, 'failed'),
              ),
            )
            .returning({ storageKey: media.storageKey });
          if (!stale) throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
          await cleanupStoragePrefix(
            storage,
            stale.storageKey.slice(0, stale.storageKey.lastIndexOf('/')),
            options.taskQueue,
            admin.organizationId!,
          );
        }

        if (existing?.deletedAt && existing.processingStatus === 'pending') {
          throw new LocalizedAppError('api.media.uploadAlreadyInProgress');
        }

        const kind = extension === '.mp4' ? 'video' : 'image';
        if (kind === 'video' && !options.taskQueue) {
          throw new LocalizedAppError('api.media.videoQueueUnavailable');
        }
        const metadata =
          kind === 'image'
            ? await readImageMetadata(temporaryPath)
            : { width: 0, height: 0 };
        if (
          kind === 'image' &&
          'format' in metadata &&
          metadata.format !== EXPECTED_SHARP_FORMAT[extension]
        ) {
          throw new LocalizedAppError('api.media.imageExtMismatch');
        }
        const variantsDirectory = join(temporaryDirectory, 'variants');
        let storageBytes = uploadedStat.size;
        let variantSizes: { thumbnail: number; medium: number } | undefined;
        if (kind === 'image') {
          await mkdir(variantsDirectory, { recursive: true });
          try {
            await createImageVariants(temporaryPath, variantsDirectory);
            const [thumbnail, medium] = await Promise.all([
              stat(join(variantsDirectory, 'thumbnail.webp')),
              stat(join(variantsDirectory, 'medium.webp')),
            ]);
            variantSizes = { medium: medium.size, thumbnail: thumbnail.size };
            storageBytes += thumbnail.size + medium.size;
          } catch (processingError) {
            const failedId = randomUUID();
            const message =
              processingError instanceof Error
                ? processingError.message.slice(0, 500)
                : 'Image processing failed';
            const [failed] = await options.database
              .insert(media)
              .values({
                id: failedId,
                organizationId: admin.organizationId!,
                storageKey: `media/${failedId}/original${extension}`,
                originalName: basename(file.filename),
                mimeType: allowedFiles[extension],
                kind,
                byteSize: uploadedStat.size,
                width: metadata.width,
                height: metadata.height,
                sha256: digest,
                processingStatus: 'failed',
                processingError: message,
              })
              .returning();
            if (!failed) {
              throw new Error('MEDIA_PROCESSING_FAILURE_RECORD_FAILED', {
                cause: processingError,
              });
            }
            uploaded.push(dto(failed));
            continue;
          }
        }
        const singleFileLimit =
          kind === 'video'
            ? Math.min(
                entitlement.singleFileMaxBytes,
                entitlement.maxVideoBytes,
              )
            : entitlement.singleFileMaxBytes;
        if (storageBytes > singleFileLimit) {
          throw new StorageLimitError(
            kind === 'video'
              ? 'VIDEO_FILE_LIMIT_EXCEEDED'
              : 'SINGLE_FILE_LIMIT_EXCEEDED',
            'Upload exceeds the membership single-file limit',
            { limit: singleFileLimit, requested: storageBytes },
          );
        }
        await assertStorageCapacity(
          options.database,
          admin.organizationId!,
          existing?.deletedAt
            ? Math.max(0, storageBytes - existing.byteSize)
            : storageBytes,
          kind,
        );
        if (existing?.deletedAt) {
          const byteDelta = storageBytes - existing.byteSize;
          const storagePrefix = existing.storageKey.slice(
            0,
            existing.storageKey.lastIndexOf('/'),
          );
          const stagedPrefix = `media/${randomUUID()}`;
          directoryKey = stagedPrefix;
          const stagedOriginalKey = `${stagedPrefix}/original${extension}`;
          const [restored] = await options.database.transaction(
            async (transaction) => {
              await transaction.execute(
                sql`select id from recycle_bin_items where organization_id = ${admin.organizationId!} and resource_type = 'media' and resource_id = ${existing.id} for update`,
              );
              const [recycle] = await transaction
                .select({
                  status: recycleBinItems.status,
                  purgeAt: recycleBinItems.purgeAt,
                })
                .from(recycleBinItems)
                .where(
                  and(
                    eq(recycleBinItems.organizationId, admin.organizationId!),
                    eq(recycleBinItems.resourceType, 'media'),
                    eq(recycleBinItems.resourceId, existing.id),
                  ),
                )
                .limit(1);
              if (
                !recycle ||
                recycle.status !== 'trashed' ||
                recycle.purgeAt <= new Date()
              ) {
                throw new Error('MEDIA_RESTORE_EXPIRED');
              }
              await ensureStorageUsage(transaction, admin.organizationId!);
              await transaction.execute(
                sql`select id from organizations where id = ${admin.organizationId!} for update`,
              );
              const currentUsage = await ensureStorageUsage(
                transaction,
                admin.organizationId!,
              );
              const currentEntitlement = await ensureOrganizationEntitlement(
                transaction,
                admin.organizationId!,
              );
              const quotaDelta = Math.max(0, byteDelta);
              if (
                currentUsage.usedBytes +
                  currentUsage.reservedBytes +
                  quotaDelta >
                currentEntitlement.storageQuotaBytes
              ) {
                throw new StorageLimitError(
                  'STORAGE_QUOTA_EXCEEDED',
                  'Upload exceeds the membership storage quota',
                  {
                    quota: currentEntitlement.storageQuotaBytes,
                    used: currentUsage.usedBytes,
                    reserved: currentUsage.reservedBytes,
                    requested: quotaDelta,
                  },
                );
              }
              const [updated] = await transaction
                .update(media)
                .set({
                  deletedAt: null,
                  processingStatus: kind === 'image' ? 'ready' : 'pending',
                  processingError: null,
                  originalName: basename(file.filename),
                  mimeType: allowedFiles[extension],
                  storageKey: stagedOriginalKey,
                  byteSize: storageBytes,
                  kind,
                  width: metadata.width,
                  height: metadata.height,
                })
                .where(
                  and(eq(media.id, existing.id), isNotNull(media.deletedAt)),
                )
                .returning();
              if (!updated) throw new Error('MEDIA_RESTORE_EXPIRED');
              await storage.put({
                key: stagedOriginalKey,
                body: createReadStream(temporaryPath),
                contentLength: uploadedStat.size,
                contentType: allowedFiles[extension],
              });
              if (kind === 'image') {
                await storage.put({
                  key: `${stagedPrefix}/thumbnail.webp`,
                  body: createReadStream(
                    join(variantsDirectory, 'thumbnail.webp'),
                  ),
                  contentLength: variantSizes!.thumbnail,
                  contentType: 'image/webp',
                });
                await storage.put({
                  key: `${stagedPrefix}/medium.webp`,
                  body: createReadStream(
                    join(variantsDirectory, 'medium.webp'),
                  ),
                  contentLength: variantSizes!.medium,
                  contentType: 'image/webp',
                });
              }
              if (byteDelta !== 0) {
                await transaction
                  .update(organizations)
                  .set({
                    usedBytes: sql`${organizations.usedBytes} + ${byteDelta}`,
                    updatedAt: new Date(),
                  })
                  .where(eq(organizations.id, admin.organizationId!));
              }
              await transaction
                .update(recycleBinItems)
                .set({
                  status: 'restored',
                  restoredAt: new Date(),
                  version: sql`${recycleBinItems.version} + 1`,
                })
                .where(
                  and(
                    eq(recycleBinItems.organizationId, admin.organizationId!),
                    eq(recycleBinItems.resourceType, 'media'),
                    eq(recycleBinItems.resourceId, existing.id),
                    eq(recycleBinItems.status, 'trashed'),
                  ),
                );
              await transaction.insert(auditLogs).values({
                organizationId: admin.organizationId,
                adminUserId: admin.id,
                action: 'media.restore_from_duplicate_upload',
                targetType: 'media',
                targetId: existing.id,
                summary: { byteDelta },
              });
              return [updated] as const;
            },
          );
          await cleanupStoragePrefix(
            storage,
            storagePrefix,
            options.taskQueue,
            admin.organizationId!,
          );
          const restoredRecord = restored ?? existing;
          const responseRecord =
            kind === 'video'
              ? await enqueueVideoTranscodeTask({
                  database: options.database,
                  taskQueue: options.taskQueue,
                  organizationId: admin.organizationId!,
                  mediaRecord: restoredRecord,
                  // 恢复场景使用带新前缀的幂等键，避免命中该 mediaId 首次上传时的已完成转码任务
                  idempotencyKey: `video-transcode:${existing.id}:${stagedPrefix}`,
                })
              : restoredRecord;
          uploaded.push(dto(responseRecord));
          continue;
        }

        const reservation = await reserveStorage(options.database, {
          organizationId: admin.organizationId!,
          bytes: storageBytes,
          mediaCount: 1,
          idempotencyKey: `${request.id}:${digest}`,
        });
        reservationId = reservation.id;
        const id = randomUUID();
        createdId = id;
        directoryKey = `media/${id}`;
        const originalKey = `${directoryKey}/original${extension}`;
        const [created] = await options.database
          .insert(media)
          .values({
            id,
            organizationId: admin.organizationId!,
            storageKey: originalKey,
            originalName: basename(file.filename),
            mimeType: allowedFiles[extension],
            kind,
            byteSize: storageBytes,
            width: metadata.width,
            height: metadata.height,
            sha256: digest,
          })
          .returning();
        if (!created) throw new Error('Media record was not created');

        await storage.put({
          key: originalKey,
          body: createReadStream(temporaryPath),
          contentLength: uploadedStat.size,
          contentType: allowedFiles[extension],
        });
        if (kind === 'image') {
          await Promise.all(
            (['thumbnail', 'medium'] as const).map(async (variant) => {
              await storage.put({
                key: `${directoryKey}/${variant}.webp`,
                body: createReadStream(
                  join(variantsDirectory, `${variant}.webp`),
                ),
                contentLength: variantSizes![variant],
                contentType: 'image/webp',
              });
            }),
          );
        }
        const [stored] = await options.database
          .update(media)
          .set({
            processingStatus: kind === 'image' ? 'ready' : 'pending',
            processingError: null,
            byteSize: storageBytes,
          })
          .where(eq(media.id, id))
          .returning();
        if (!stored) throw new Error('MEDIA_COMMIT_FAILED');
        const finalized = await finalizeStorageReservation(
          options.database,
          reservation.id,
          storageBytes,
          1,
        );
        if (!finalized) throw new LocalizedAppError('api.media.storageReservationExpired');
        if (options.feishuWebhook?.webhookUrl) {
          void checkAndNotifyStorageQuotaAlert(
            options.database,
            admin.organizationId!,
            {
              feishuWebhook: options.feishuWebhook,
              storeName: options.storeName,
            },
          ).catch(() => undefined);
        }
        const responseRecord =
          kind === 'video'
            ? await enqueueVideoTranscodeTask({
                database: options.database,
                taskQueue: options.taskQueue,
                organizationId: admin.organizationId!,
                mediaRecord: stored,
                idempotencyKey: `video-transcode:${id}`,
              })
            : stored;
        uploaded.push(dto(responseRecord));
      } catch (error) {
        if (directoryKey) {
          await cleanupStoragePrefix(
            storage,
            directoryKey,
            options.taskQueue,
            admin.organizationId!,
          );
        }
        if (createdId) {
          await options.database
            .delete(media)
            .where(eq(media.id, createdId))
            .catch(() => undefined);
        }
        if (reservationId) {
          await releaseStorageReservation(
            options.database,
            reservationId,
          ).catch(() => undefined);
        }
        sendMediaUploadError(reply, error, request.id);
        return;
      } finally {
        await rm(temporaryDirectory, { recursive: true, force: true });
      }
      }
    } catch (streamError) {
      const code =
        streamError && typeof streamError === 'object' && 'code' in streamError
          ? String((streamError as { code: unknown }).code)
          : '';
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        sendLocalizedError(reply, {
          status: 413,
          code: 'UPLOAD_REJECTED',
          messageKey: 'api.media.fileSizeLimit',
          params: { maxUploadBytes },
          requestId: request.id,
        });
        return;
      }
      if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
        sendLocalizedError(reply, {
          status: 400,
          code: 'UPLOAD_REJECTED',
          messageKey: 'api.media.fileCountLimit',
          requestId: request.id,
        });
        return;
      }
      throw streamError;
    }

    if (uploaded.length === 0) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_REJECTED',
        messageKey: 'api.media.imageRequired',
        requestId: request.id,
      });
      return;
    }
    reply.code(201).send({ data: uploaded });
  });

  // 批量秒传预检：依据文件类型、站点上限与同组织 SHA-256 命中返回去重结果，免除重复字节传输
  app.post('/api/v1/admin/media/preflight', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const parsed = mediaPreflightSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidPreflight',
        requestId: request.id,
      });
      return;
    }

    const effectiveLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
    );
    const digests = Array.from(
      new Set(parsed.data.items.map((item) => item.sha256)),
    );
    const existingRows = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.sha256, digests),
          isNull(media.deletedAt),
        ),
      );
    const existingByDigest = new Map(
      existingRows.map((row) => [row.sha256, row]),
    );

    const results = parsed.data.items.map((item) => {
      const extension = extensionFor(item.originalName);
      if (
        !extension ||
        (item.mimeType &&
          item.mimeType.toLowerCase() !== allowedFiles[extension])
      ) {
        return {
          sha256: item.sha256,
          status: 'rejected' as const,
          reason: 'UNSUPPORTED_TYPE' as const,
        };
      }
      const limit = resolveLimitForMediaExtension(effectiveLimits, extension);
      if (item.byteSize > limit) {
        return {
          sha256: item.sha256,
          status: 'rejected' as const,
          reason: 'FILE_TOO_LARGE' as const,
          limit,
        };
      }
      const existing = existingByDigest.get(item.sha256);
      if (existing?.processingStatus === 'ready') {
        return {
          sha256: item.sha256,
          status: 'instant' as const,
          media: dto(existing),
        };
      }
      if (existing?.processingStatus === 'pending') {
        return {
          sha256: item.sha256,
          status: 'processing' as const,
          media: dto(existing),
        };
      }
      return {
        sha256: item.sha256,
        status: 'upload_required' as const,
      };
    });

    reply.send({ data: { results } });
  });

  app.get('/api/v1/admin/media', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.read',
    );
    if (!admin) return;
    const parsedQuery = mediaListQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidFilter',
        requestId: request.id,
      });
      return;
    }
    let filterIds: string[] | undefined;
    if (parsedQuery.data.ids) {
      const candidates = parsedQuery.data.ids
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (
        candidates.length > 50 ||
        candidates.some((item) => !z.uuid().safeParse(item).success)
      ) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidIdFilter',
          requestId: request.id,
        });
        return;
      }
      filterIds = [...new Set(candidates)];
    }
    const filters = [
      isNull(media.deletedAt),
      eq(media.organizationId, admin.organizationId!),
      filterIds?.length ? inArray(media.id, filterIds) : undefined,
      parsedQuery.data.q
        ? ilike(
            media.originalName,
            `%${parsedQuery.data.q.replace(/[%_\\]/g, '\\$&')}%`,
          )
        : undefined,
      parsedQuery.data.kind ? eq(media.kind, parsedQuery.data.kind) : undefined,
      parsedQuery.data.unassigned === 'true'
        ? sql`NOT EXISTS (SELECT 1 FROM album_items ai INNER JOIN albums a ON a.id = ai.album_id WHERE ai.media_id = ${media.id} AND a.deleted_at IS NULL)`
        : undefined,
      parsedQuery.data.publicationStatus
        ? eq(media.publicationStatus, parsedQuery.data.publicationStatus)
        : undefined,
    ];
    const order =
      parsedQuery.data.sort === 'name'
        ? asc(media.originalName)
        : parsedQuery.data.sort === 'newest'
          ? desc(media.createdAt)
          : asc(media.sortOrder);
    const whereClause = and(...filters);
    const { limit, offset } = parsedQuery.data;
    const [rows, countRows] = await Promise.all([
      options.database
        .select()
        .from(media)
        .where(whereClause)
        .orderBy(order, desc(media.createdAt), asc(media.id))
        .limit(limit)
        .offset(offset),
      options.database
        .select({ total: sql<number>`count(*)::int` })
        .from(media)
        .where(whereClause),
    ]);
    const total = Number(countRows[0]?.total ?? 0);
    const albumCountMap = new Map<string, number>();
    if (rows.length > 0) {
      const rowIds = rows.map((row) => row.id);
      const countByMedia = await options.database
        .select({
          mediaId: albumItems.mediaId,
          albumCount: sql<number>`count(distinct ${albumItems.albumId})::int`,
        })
        .from(albumItems)
        .innerJoin(albums, eq(albumItems.albumId, albums.id))
        .where(and(inArray(albumItems.mediaId, rowIds), isNull(albums.deletedAt)))
        .groupBy(albumItems.mediaId);
      for (const item of countByMedia) {
        albumCountMap.set(item.mediaId, Number(item.albumCount ?? 0));
      }
    }
    reply.send({
      data: rows.map((row) => ({
        ...dto(row),
        albumCount: albumCountMap.get(row.id) ?? 0,
      })),
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total,
      },
    });
  });

  app.post('/api/v1/admin/media/export', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(request, reply, 'media-export', 5, 60_000, admin.id, {
        keyBy: 'subject',
      })
    )
      return;

    const parsed = mediaExportSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidExportRequest',
        requestId: request.id,
      });
      return;
    }
    const mediaIds = [...new Set(parsed.data.mediaIds)];
    if (mediaIds.length !== parsed.data.mediaIds.length) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.duplicateMediaIds',
        requestId: request.id,
      });
      return;
    }

    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const { maxUploadBytes } =
      await resolveEffectiveUploadLimits(
        options.database,
        admin.organizationId!,
        {
          maxUploadBytes: options.maxUploadBytes,
        },
        entitlement,
      );

    const rows = await options.database
      .select()
      .from(media)
      .where(
        and(
          inArray(media.id, mediaIds),
          eq(media.organizationId, admin.organizationId!),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== mediaIds.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.selectedUnavailable',
        requestId: request.id,
      });
      return;
    }
    const totalBytes = rows.reduce((total, row) => total + row.byteSize, 0);
    if (totalBytes > maxUploadBytes * 20) {
      sendLocalizedError(reply, {
        status: 413,
        code: 'MEDIA_EXPORT_LIMIT_EXCEEDED',
        messageKey: 'api.media.exportSizeLimit',
        requestId: request.id,
      });
      return;
    }

    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), 'album-cloud-media-export-'),
    );
    let responseStarted = false;
    try {
      const entries: Array<{ path: string; name: string }> = [];
      for (const record of rows) {
        const sourcePath = join(temporaryDirectory, `${record.id}-source`);
        await pipeline(
          storage.openRead(record.storageKey),
          createWriteStream(sourcePath),
        );
        const sourceBytes = (await stat(sourcePath)).size;
        if (sourceBytes === 0 || sourceBytes > record.byteSize) {
          throw new Error('Stored original exceeds its recorded media size');
        }
        const outputDirectory = join(temporaryDirectory, record.id);
        await mkdir(outputDirectory, { recursive: true });
        const variants = await createImageExportVariants(
          sourcePath,
          outputDirectory,
          parsed.data.watermarkText,
        );
        entries.push(
          { path: variants.sourceSize, name: `${record.id}/source-size.webp` },
          { path: variants.medium, name: `${record.id}/medium.webp` },
          { path: variants.thumbnail, name: `${record.id}/thumbnail.webp` },
        );
      }
      const archivePath = join(temporaryDirectory, 'media-export.zip');
      await createMediaExportArchive(archivePath, entries);
      const archiveStat = await stat(archivePath);
      const archiveStream = createReadStream(archivePath);
      reply.hijack();
      responseStarted = true;
      reply.raw.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="media-export.zip"',
        'content-length': archiveStat.size,
      });
      await pipeline(archiveStream, reply.raw);
      await rm(temporaryDirectory, { recursive: true, force: true });
    } catch (error) {
      await rm(temporaryDirectory, { recursive: true, force: true });
      request.log.error(
        { err: error, mediaCount: rows.length },
        'Media export failed',
      );
      if (responseStarted) {
        reply.raw.destroy();
        return;
      }
      sendLocalizedError(reply, {
        status: 500,
        code: 'MEDIA_EXPORT_FAILED',
        messageKey: 'api.media.exportCreateFailed',
        requestId: request.id,
      });
    }
  });

  app.post(
    '/api/v1/admin/media/:id/retry-processing',
    async (request, reply) => {
      if (
        !assertTrustedOrigin(
          request,
          reply,
          appOrigin,
        )
      )
        return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'media.write',
      );
      if (!admin) return;
      if (!options.taskQueue) {
        sendLocalizedError(reply, {
          status: 503,
          code: 'PROCESSING_UNAVAILABLE',
          messageKey: 'api.media.videoQueueUnavailable',
          requestId: request.id,
        });
        return;
      }
      const id = (request.params as { id?: string }).id;
      if (!id || !z.uuid().safeParse(id).success) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidId',
          requestId: request.id,
        });
        return;
      }
      let [record] = await options.database
        .update(media)
        .set({ processingError: null, processingStatus: 'pending' })
        .where(
          and(
            eq(media.id, id),
            eq(media.organizationId, admin.organizationId!),
            eq(media.kind, 'video'),
            eq(media.processingStatus, 'failed'),
            isNull(media.deletedAt),
          ),
        )
        .returning();
      if (!record) {
        // 若视频因任务异常中断而停留在 pending 且队列已无有效转码任务，允许重入队恢复
        const [pendingRecord] = await options.database
          .select()
          .from(media)
          .where(
            and(
              eq(media.id, id),
              eq(media.organizationId, admin.organizationId!),
              eq(media.kind, 'video'),
              eq(media.processingStatus, 'pending'),
              isNull(media.deletedAt),
            ),
          )
          .limit(1);
        if (!pendingRecord) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.media.failedVideoNotFound',
            requestId: request.id,
          });
          return;
        }
        const activeTasks = await options.database
          .select({ id: taskQueueTasks.id })
          .from(taskQueueTasks)
          .where(
            and(
              eq(taskQueueTasks.organizationId, pendingRecord.organizationId),
              eq(taskQueueTasks.kind, 'transcode'),
              sql`${taskQueueTasks.payload}->>'mediaId' = ${pendingRecord.id}`,
              or(
                eq(taskQueueTasks.status, 'running'),
                and(
                  inArray(taskQueueTasks.status, ['queued', 'retry']),
                  lt(taskQueueTasks.attempts, taskQueueTasks.maxAttempts),
                ),
              ),
            ),
          )
          .limit(1);
        if (activeTasks.length > 0) {
          reply.code(202).send({ data: dto(pendingRecord) });
          return;
        }
        record = pendingRecord;
      }
      try {
        await options.taskQueue.enqueue({
          idempotencyKey: `video-transcode-retry:${record.id}:${request.id}`,
          kind: 'transcode',
          organizationId: record.organizationId,
          payload: { mediaId: record.id, task: 'video' },
        });
        reply.code(202).send({ data: dto(record) });
      } catch (error) {
        await options.database
          .update(media)
          .set({
            processingError:
              error instanceof Error
                ? error.message.slice(0, 500)
                : 'Queue unavailable',
            processingStatus: 'failed',
          })
          .where(eq(media.id, record.id));
        sendLocalizedError(reply, {
          status: 503,
          code: 'PROCESSING_UNAVAILABLE',
          messageKey: 'api.media.videoRetryFailed',
          requestId: request.id,
        });
      }
    },
  );

  app.patch('/api/v1/admin/media/batch', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const parsed = mediaBatchPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidBatchUpdate',
        requestId: request.id,
      });
      return;
    }
    const ids = [...new Set(parsed.data.mediaIds)];
    const rows = await options.database
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.id, ids),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== ids.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.mediaTaxonomy.mediaNotFound',
        requestId: request.id,
      });
      return;
    }
    const changes: Partial<typeof media.$inferInsert> = {};
    if (Object.hasOwn(parsed.data, 'copyText')) {
      changes.copyText = parsed.data.copyText ?? null;
    }
    if (parsed.data.publicationStatus) {
      changes.publicationStatus = parsed.data.publicationStatus;
    }
    const updated = await options.database.transaction(async (transaction) => {
      if (Object.keys(changes).length) {
        await transaction
          .update(media)
          .set(changes)
          .where(
            and(
              eq(media.organizationId, admin.organizationId!),
              inArray(media.id, ids),
            ),
          );
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.batch_updated',
        targetType: 'media',
        summary: {
          mediaIds: ids,
          changedFields: Object.keys(changes),
        },
      });
      return transaction.select().from(media).where(inArray(media.id, ids));
    });
    if (
      parsed.data.publicationStatus &&
      storage &&
      options.r2PublicWorkerOrigin
    ) {
      try {
        await syncMediaPublicEdgeVisibility({
          database: options.database,
          storage,
          organizationId: admin.organizationId!,
          mediaIds: ids,
          r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
          publicBaseUrl: options.publicBaseUrl,
          cloudflarePurge: options.cloudflarePurge,
        });
      } catch (syncError) {
        request.log.warn(
          { err: syncError, mediaIds: ids },
          'Failed to sync public R2 prefix after media batch status update',
        );
      }
    }
    reply.send({ data: updated.map((row) => dto(row)) });
  });

  // v2 「所有照片」底部批量操作（加入相册 / 移入回收站 / 打包下载原文件）
  app.post('/api/v1/admin/media/batch', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    // Fail-Closed：先验证管理员会话，再解析请求体与按动作校验细粒度 RBAC 权限
    const admin = await requireAdmin(request, reply, options.database);
    if (!admin) return;
    if (!admin.organizationId) {
      sendLocalizedError(reply, {
        status: 403,
        code: 'FORBIDDEN',
        messageKey: 'api.auth.organizationRequired',
        requestId: request.id,
      });
      return;
    }
    const parsed = allMediaBatchActionSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidBatchAction',
        requestId: request.id,
      });
      return;
    }
    const requiredPerms =
      parsed.data.action === 'download'
        ? (['media.read'] as const)
        : parsed.data.action === 'add_to_album'
          ? (['media.write', 'album.write'] as const)
          : (['media.write'] as const);
    if (requiredPerms.some((perm) => !roleCan(admin.role, perm))) {
      sendLocalizedError(reply, {
        status: 403,
        code: 'FORBIDDEN',
        messageKey: 'api.auth.permissionDenied',
        requestId: request.id,
      });
      return;
    }
    const organizationId = admin.organizationId;

    if (parsed.data.action === 'download') {
      const rows = await options.database
        .select({
          id: media.id,
          originalName: media.originalName,
          storageKey: media.storageKey,
          byteSize: media.byteSize,
        })
        .from(media)
        .where(
          and(
            eq(media.organizationId, organizationId),
            inArray(media.id, parsed.data.mediaIds),
            eq(media.processingStatus, 'ready'),
            isNull(media.deletedAt),
          ),
        );
      if (rows.length !== parsed.data.mediaIds.length) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.selectedUnavailable',
          requestId: request.id,
        });
        return;
      }
      await streamOriginalMediaZipDownload({
        request,
        reply,
        database: options.database,
        storage,
        organizationId,
        adminId: admin.id,
        maxUploadBytes: options.maxUploadBytes,
        rows,
        archiveFileName: 'all-photos-export.zip',
      });
      return;
    }

    if (parsed.data.action === 'add_to_album') {
      const targetAlbumId = parsed.data.targetAlbumId;
      const requestedIds = parsed.data.mediaIds;
      let outcome: {
        succeeded: string[];
        failed: MediaBatchFailure[];
        addedCount: number;
        skippedCount: number;
      };
      try {
        outcome = await options.database.transaction(async (transaction) => {
          const [targetAlbum] = await transaction
            .select({
              id: albums.id,
              status: albums.status,
              visibility: albums.visibility,
            })
            .from(albums)
            .where(
              and(
                eq(albums.id, targetAlbumId),
                eq(albums.organizationId, organizationId),
                isNull(albums.deletedAt),
              ),
            )
            .limit(1)
            .for('update');
          if (!targetAlbum) {
            throw new Error('TARGET_ALBUM_NOT_FOUND');
          }

          // 遵守 albums -> media(id ASC) 锁序并加 FOR SHARE，防并发软删 TOCTOU
          const candidateMedia = await transaction
            .select({
              id: media.id,
              processingStatus: media.processingStatus,
              publicationStatus: media.publicationStatus,
            })
            .from(media)
            .where(
              and(
                eq(media.organizationId, organizationId),
                inArray(media.id, requestedIds),
                isNull(media.deletedAt),
              ),
            )
            .orderBy(asc(media.id))
            .for('share');
          const candidateMap = new Map(
            candidateMedia.map((row) => [row.id, row]),
          );
          const validIds: string[] = [];
          const failed: MediaBatchFailure[] = [];
          for (const mediaId of requestedIds) {
            const found = candidateMap.get(mediaId);
            if (!found) {
              failed.push({ id: mediaId, reason: 'not_found' });
              continue;
            }
            if (found.processingStatus !== 'ready') {
              failed.push({ id: mediaId, reason: 'not_ready' });
              continue;
            }
            if (found.publicationStatus !== 'published') {
              failed.push({ id: mediaId, reason: 'not_published' });
              continue;
            }
            validIds.push(mediaId);
          }

          if (validIds.length === 0) {
            return {
              succeeded: [],
              failed,
              addedCount: 0,
              skippedCount: 0,
            };
          }

          const existingRows = await transaction
            .select({
              mediaId: albumItems.mediaId,
              sortOrder: albumItems.sortOrder,
            })
            .from(albumItems)
            .where(eq(albumItems.albumId, targetAlbumId));
          const existingSet = new Set(existingRows.map((row) => row.mediaId));
          let nextOrder = existingRows.reduce(
            (max, row) => Math.max(max, row.sortOrder),
            -1,
          );
          const toInsert = validIds.filter((id) => !existingSet.has(id));
          if (toInsert.length > 0) {
            await transaction
              .insert(albumItems)
              .values(
                toInsert.map((mediaId) => {
                  nextOrder += 1;
                  return {
                    albumId: targetAlbumId,
                    itemType: 'media' as const,
                    mediaId,
                    caption: null,
                    sortOrder: nextOrder,
                  };
                }),
              )
              .onConflictDoNothing();
          }
          if (
            toInsert.length > 0 &&
            targetAlbum.status === 'published' &&
            targetAlbum.visibility === 'public'
          ) {
            await evaluateAndEnqueuePublicArrivals(transaction, {
              organizationId,
              albumId: targetAlbumId,
              triggerSource: 'album_items',
            });
          }
          await transaction.insert(auditLogs).values({
            organizationId,
            adminUserId: admin.id,
            action: 'media.batch_add_to_album',
            targetType: 'album',
            targetId: targetAlbumId,
            summary: {
              addedCount: toInsert.length,
              skippedCount: validIds.length - toInsert.length,
              failedCount: failed.length,
            },
          });
          return {
            succeeded: validIds,
            failed,
            addedCount: toInsert.length,
            skippedCount: validIds.length - toInsert.length,
          };
        });
      } catch (addError) {
        if (
          addError instanceof Error &&
          addError.message === 'TARGET_ALBUM_NOT_FOUND'
        ) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.albums.targetAlbumNotFound',
            requestId: request.id,
          });
          return;
        }
        throw addError;
      }

      if (
        outcome.addedCount > 0 &&
        storage &&
        options.r2PublicWorkerOrigin
      ) {
        try {
          await syncMediaPublicEdgeVisibility({
            database: options.database,
            storage,
            organizationId,
            mediaIds: outcome.succeeded,
            r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
            publicBaseUrl: options.publicBaseUrl,
            cloudflarePurge: options.cloudflarePurge,
          });
        } catch (syncError) {
          request.log.warn(
            { err: syncError, targetAlbumId },
            'Failed to sync public R2 prefix after adding media batch to album',
          );
        }
      }

      if (outcome.succeeded.length === 0 && outcome.failed.length > 0) {
        const hasStateConflict = outcome.failed.some(
          (item) =>
            item.reason === 'not_ready' || item.reason === 'not_published',
        );
        sendLocalizedError(reply, {
          status: hasStateConflict ? 409 : 404,
          code: hasStateConflict ? 'CONFLICT' : 'NOT_FOUND',
          messageKey: 'api.media.batchFailed',
          requestId: request.id,
          details: { failed: outcome.failed },
        });
        return;
      }

      reply.send({
        data: {
          action: 'add_to_album',
          targetAlbumId,
          succeeded: outcome.succeeded,
          failed: outcome.failed,
          succeededCount: outcome.succeeded.length,
          failedCount: outcome.failed.length,
          addedCount: outcome.addedCount,
          skippedCount: outcome.skippedCount,
        },
      });
      return;
    }

    // action === 'trash'
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      organizationId,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const outcome = await options.database.transaction(async (transaction) =>
      softDeleteMediaBatchInTx(transaction, {
        organizationId,
        adminId: admin.id,
        deletedByName: admin.displayName || admin.email,
        mediaIds: parsed.data.mediaIds,
        deletedAt,
        purgeAt,
        auditAction: 'media.batch_delete',
      }),
    );

    if (outcome.succeededIds.length > 0) {
      try {
        await syncMediaPublicEdgeVisibility({
          database: options.database,
          storage,
          organizationId,
          mediaIds: outcome.succeededIds,
          r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
          publicBaseUrl: options.publicBaseUrl,
          cloudflarePurge: options.cloudflarePurge,
        });
      } catch (syncError) {
        request.log.warn(
          { err: syncError, mediaIds: outcome.succeededIds },
          'Failed to sync public R2 prefix after media batch trash',
        );
      }
    }

    if (outcome.succeededIds.length === 0 && outcome.failed.length > 0) {
      const hasPending = outcome.failed.some(
        (item) => item.reason === 'upload_in_progress',
      );
      sendLocalizedError(reply, {
        status: hasPending ? 409 : 404,
        code: hasPending ? 'CONFLICT' : 'NOT_FOUND',
        messageKey: 'api.media.batchFailed',
        requestId: request.id,
        details: { failed: outcome.failed },
      });
      return;
    }

    reply.send({
      data: {
        action: 'trash',
        succeeded: outcome.succeededIds,
        failed: outcome.failed,
        succeededCount: outcome.succeededIds.length,
        failedCount: outcome.failed.length,
        purgeAt,
      },
    });
  });

  app.put('/api/v1/admin/media/order', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const parsed = mediaOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.invalidOrder',
        requestId: request.id,
      });
      return;
    }
    const items = parsed.data.items;
    const uniqueIds = [...new Set(items.map((item) => item.id))];
    if (uniqueIds.length !== items.length) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.mediaTaxonomy.duplicateOrderIds',
        requestId: request.id,
      });
      return;
    }
    const rows = await options.database
      .select({ id: media.id })
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.id, uniqueIds),
          isNull(media.deletedAt),
        ),
      );
    if (rows.length !== items.length) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.mediaTaxonomy.mediaNotFound',
        requestId: request.id,
      });
      return;
    }
    await options.database.transaction(async (transaction) => {
      for (const item of items) {
        await transaction
          .update(media)
          .set({ sortOrder: item.sortOrder })
          .where(
            and(
              eq(media.id, item.id),
              eq(media.organizationId, admin.organizationId!),
            ),
          );
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.order_updated',
        targetType: 'media',
        summary: { mediaIds: items.map((item) => item.id) },
      });
    });
    reply.send({ data: { ok: true } });
  });

  app.get(
    '/api/v1/admin/media/:id/preview/:variant',
    async (request, reply) => {
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'media.read',
      );
      if (!admin) return;
      const params = request.params as { id?: string; variant?: string };
      const mediaId = parseUuidParam(params.id);
      const variant = params.variant;
      if (
        !mediaId ||
        !variant ||
        !['original', 'thumbnail', 'medium'].includes(variant)
      ) {
        sendLocalizedError(reply, {
          status: 400,
          code: 'VALIDATION_ERROR',
          messageKey: 'api.media.invalidPreviewRequest',
          requestId: request.id,
        });
        return;
      }
      const [record] = await options.database
        .select()
        .from(media)
        .where(
          and(
            eq(media.id, mediaId),
            eq(media.organizationId, admin.organizationId!),
            isNull(media.deletedAt),
            eq(media.processingStatus, 'ready'),
          ),
        )
        .limit(1);
      if (!record) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.previewNotFound',
          requestId: request.id,
        });
        return;
      }
      const storage: StorageAdapter =
        options.storage ?? new LocalStorageAdapter(options.mediaRoot);
      const prefix = record.storageKey.slice(
        0,
        record.storageKey.lastIndexOf('/'),
      );
      const key =
        record.kind === 'video'
          ? variant === 'thumbnail'
            ? `${prefix}/poster.webp`
            : `${prefix}/video.mp4`
          : variant === 'original'
            ? record.storageKey
            : `${prefix}/${variant}.webp`;
      const contentType =
        record.kind === 'video'
          ? variant === 'thumbnail'
            ? 'image/webp'
            : 'video/mp4'
          : variant === 'original'
            ? record.mimeType
            : 'image/webp';
      if (storage.getSignedUrl) {
        if (!(await storage.exists(key))) {
          sendLocalizedError(reply, {
            status: 404,
            code: 'NOT_FOUND',
            messageKey: 'api.media.previewNotFound',
            requestId: request.id,
          });
          return;
        }
        const signedUrl = await storage.getSignedUrl(key, {
          expiresInSeconds: options.r2PresignedUrlTtlSeconds ?? 120,
          responseContentType: contentType,
          responseCacheControl: 'private, no-store',
        });
        return reply
          .code(302)
          .header('cache-control', 'private, no-store')
          .header('referrer-policy', 'no-referrer')
          .header('x-content-type-options', 'nosniff')
          .redirect(signedUrl);
      }
      const served = await serveStorageObjectWithRange(request, reply, {
        storage,
        key,
        contentType,
        cacheControl: 'private, no-store',
      });
      if (!served) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.media.previewNotFound',
          requestId: request.id,
        });
        return;
      }
      return reply;
    },
  );

  registerMediaResumableRoutes(app, {
    database: options.database,
    appOrigin: appOrigin,
    maxUploadBytes: options.maxUploadBytes,
    storage,
    taskQueue: options.taskQueue,
    resumableUploads,
    allowedFiles,
    extensionFor,
    prepareResumableMedia,
    finalizeResumableMedia,
    abortResumableMedia,
    toDto: (row) => dto(row),
  });

  app.delete('/api/v1/admin/media/:id', async (request, reply) => {
    if (
      !assertTrustedOrigin(
        request,
        reply,
        appOrigin,
      )
    )
      return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.invalidApprovalOp',
        requestId: request.id,
      });
      return;
    }
    if (!id) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.media.idRequired',
        requestId: request.id,
      });
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        options.database,
        admin,
        'media.delete',
        'media',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const [record] = await options.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, id),
          eq(media.organizationId, admin.organizationId!),
          isNull(media.deletedAt),
        ),
      )
      .limit(1);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
      return;
    }
    if (record.processingStatus === 'pending') {
      sendLocalizedError(reply, {
        status: 409,
        code: 'MEDIA_UPLOAD_IN_PROGRESS',
        messageKey: 'api.media.uploadInProgress',
        requestId: request.id,
      });
      return;
    }

    const [albumReference, albumCover, folderCover] = await Promise.all([
      options.database
        .select({ id: albumItems.id })
        .from(albumItems)
        .innerJoin(albums, eq(albumItems.albumId, albums.id))
        .where(
          and(
            eq(albumItems.mediaId, id),
            eq(albums.organizationId, admin.organizationId!),
          ),
        )
        .limit(1),
      options.database
        .select({ id: albums.id })
        .from(albums)
        .where(
          and(
            eq(albums.coverMediaId, id),
            eq(albums.organizationId, admin.organizationId!),
          ),
        )
        .limit(1),
      options.database
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.coverMediaId, id),
            eq(folders.organizationId, admin.organizationId!),
          ),
        )
        .limit(1),
    ]);
    if (albumReference.length || albumCover.length || folderCover.length) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.media.stillReferenced',
        requestId: request.id,
      });
      return;
    }
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      options.database,
      admin.organizationId!,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const deleted = await options.database.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(media)
        .set({
          deletedAt,
          publicationStatus: 'archived',
        })
        .where(
          and(
            eq(media.id, id),
            eq(media.organizationId, admin.organizationId!),
            isNull(media.deletedAt),
          ),
        )
        .returning({ id: media.id });
      if (!updated) return false;
      await createRecycleBinItem(transaction, {
        organizationId: admin.organizationId!,
        resourceType: 'media',
        resourceId: id,
        deletedAt,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          kind: record.kind,
          status: record.publicationStatus,
          processingStatus: record.processingStatus,
          byteSize: record.byteSize,
          originalName: record.originalName,
          deletedByName: admin.displayName || admin.email,
        },
      });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'media.delete',
        targetType: 'media',
        targetId: id,
        summary: { purgeAt, recycleBin: true },
      });
      return true;
    });
    if (!deleted) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.media.stateChangedRetryDelete',
        requestId: request.id,
      });
      return;
    }
    try {
      await syncMediaPublicEdgeVisibility({
        database: options.database,
        storage,
        organizationId: admin.organizationId!,
        mediaIds: [id],
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        publicBaseUrl: options.publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, mediaId: id },
        'Failed to sync public R2 prefix after media deletion',
      );
    }
    reply.send({ data: { ok: true, purgeAt } });
  });
}
