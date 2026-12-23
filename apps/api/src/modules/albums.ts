import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  SHORT_CODE_REGEX,
  albumAttachMediaSchema,
  albumDeleteModeSchema,
  albumMediaBatchActionSchema,
  arrivalNotifyModeSchema,
  generateShortCode,
  toSafeBase62Slug,
} from '@album-cloud/contracts';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  folders,
  media,
  recycleBinItems,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import {
  mediaUrl,
  softDeleteMediaBatchInTx,
  streamOriginalMediaZipDownload,
  type MediaBatchFailure,
} from './media.js';
import {
  acquireFolderTreeLock,
  buildFolderBreadcrumbs,
  buildFolderTreeIndex,
  loadActiveOrgFolders,
} from './folders.js';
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
  createRecycleBinItem,
  ensureOrganizationEntitlement,
  markRecycleBinItemRestored,
  purgeAtFrom,
} from './storage-lifecycle.js';
import { hasPrivateAlbumAccess } from './private-album-shares.js';
import {
  albumFolderChainIsPublicSql,
  albumFolderChainNotHiddenOrDeletedSql,
  albumNotExpired,
  folderChainNotHiddenOrDeletedSql,
  loadBatchPublicAlbumItemCounts,
  revokeAlbumShareLinks,
  scheduleAlbumExpiration,
} from './album-lifecycle.js';
import { evaluateAndEnqueuePublicArrivals } from './new-arrivals.js';
import {
  collectAlbumMediaIds,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import { escapeLikePattern, parseUuidParam } from './validation-helpers.js';

const slugSchema = z.string().trim().regex(SHORT_CODE_REGEX);
const albumInputSchema = z
  .object({
    folderId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    slug: slugSchema.optional(),
    description: z.string().max(20_000).default(''),
    isPinned: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(1_000_000).default(0),
    visibility: z
      .enum(['public', 'private', 'hidden'])
      .default('public'),
    coverMediaId: z.uuid().nullable().optional(),
    showContactButton: z.boolean().default(true),
    watermarkEnabled: z.boolean().default(false),
    allowDownload: z.boolean().default(true),
    allowShare: z.boolean().default(true),
    defaultGridDensity: z.enum(['small', 'medium']).default('small'),
    photoSortOrder: z.enum(['desc', 'asc']).default('desc'),
    expiresAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .nullable()
      .optional(),
  })
  .strict();
export const albumPatchSchema = z
  .object({
    folderId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200).optional(),
    slug: slugSchema.optional(),
    description: z.string().max(20_000).optional(),
    isPinned: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
    visibility: z.enum(['public', 'private', 'hidden']).optional(),
    coverMediaId: z.uuid().nullable().optional(),
    showContactButton: z.boolean().optional(),
    watermarkEnabled: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    allowShare: z.boolean().optional(),
    defaultGridDensity: z.enum(['small', 'medium']).optional(),
    photoSortOrder: z.enum(['desc', 'asc']).optional(),
    expiresAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .nullable()
      .optional(),
  })
  .strict();
const itemSchema = z
  .object({
    itemType: z.literal('media').default('media'),
    mediaId: z.uuid(),
    caption: z.string().max(500).nullable().optional(),
    sortOrder: z.number().int().nonnegative(),
  })
  .strict();

function error(
  reply: { code: (status: number) => { send: (body: unknown) => void } },
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
  details?: Record<string, unknown>,
): void {
  sendLocalizedError(reply as Parameters<typeof sendLocalizedError>[0], {
    status,
    code,
    messageKey,
    requestId,
    details,
  });
}

/** 校验 IANA 时区标识是否受当前运行时支持。 */
export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/** 按目标 IANA 时区将时间戳格式化为 `YYYY-MM-DD`，用于相册照片日期分组。 */
export function formatDateInTimeZone(
  value: Date | string,
  timeZone: string,
): string {
  const date = value instanceof Date ? value : new Date(value);
  const safeZone = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '1970';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** 将相册照片按上传日期（支持 desc/asc）排序并分桶为日期分组。 */
export function groupAlbumItemsByDate<
  T extends {
    mediaId: string;
    sortOrder: number;
    mediaCreatedAt?: Date | string | null;
    createdAt: Date | string;
  },
>(
  items: T[],
  timeZone: string,
  photoSortOrder: 'desc' | 'asc',
): {
  items: T[];
  dateGroups: Array<{ date: string; count: number; items: T[] }>;
} {
  const direction = photoSortOrder === 'asc' ? 1 : -1;
  const sorted = [...items].sort((a, b) => {
    const timeA = new Date(a.mediaCreatedAt ?? a.createdAt).getTime();
    const timeB = new Date(b.mediaCreatedAt ?? b.createdAt).getTime();
    if (timeA !== timeB) return (timeA - timeB) * direction;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.mediaId.localeCompare(b.mediaId);
  });

  const groupMap = new Map<string, T[]>();
  for (const item of sorted) {
    const dateKey = formatDateInTimeZone(
      item.mediaCreatedAt ?? item.createdAt,
      timeZone,
    );
    const bucket = groupMap.get(dateKey);
    if (bucket) {
      bucket.push(item);
    } else {
      groupMap.set(dateKey, [item]);
    }
  }

  const dateGroups = Array.from(groupMap.entries()).map(([date, groupItems]) => ({
    date,
    count: groupItems.length,
    items: groupItems,
  }));
  return { items: sorted, dateGroups };
}

async function resolveStoreTimeZone(
  database: Database,
  organizationId: string,
  requestedTimeZone?: unknown,
): Promise<string> {
  if (
    typeof requestedTimeZone === 'string' &&
    isValidIanaTimeZone(requestedTimeZone)
  ) {
    return requestedTimeZone.trim();
  }
  const [row] = await database
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, organizationId),
        eq(storeSettings.key, 'timeZone'),
      ),
    )
    .limit(1);
  if (typeof row?.value === 'string' && isValidIanaTimeZone(row.value)) {
    return row.value.trim();
  }
  return 'UTC';
}

// 统一使用纯 Base62 短码生成唯一相册标识
async function uniqueSlug(
  database: Database,
  requested: string,
  albumId?: string,
): Promise<string> {
  const base = toSafeBase62Slug(requested);
  let candidate = base;
  for (let index = 2; index < 10_000; index += 1) {
    const [existing] = await database
      .select({ id: albums.id })
      .from(albums)
      .where(and(eq(albums.slug, candidate)))
      .limit(1);
    if (!existing || existing.id === albumId) return candidate;
    candidate = generateShortCode(6);
  }
  throw new Error('Unable to allocate a unique album slug');
}

async function assertReadyMedia(
  database: Database,
  id?: string | null,
  organizationId?: string,
): Promise<boolean> {
  if (!id) return true;
  const [row] = await database
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        eq(media.id, id),
        organizationId ? eq(media.organizationId, organizationId) : undefined,
        eq(media.processingStatus, 'ready'),
        eq(media.publicationStatus, 'published'),
        isNull(media.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function assertActiveFolder(
  executor: Pick<Database, 'select'>,
  folderId: string | null | undefined,
  organizationId: string,
): Promise<boolean> {
  if (!folderId) return true;
  const [row] = await executor
    .select({ id: folders.id })
    .from(folders)
    .where(
      and(
        eq(folders.id, folderId),
        eq(folders.organizationId, organizationId),
        isNull(folders.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

import { canonicalPublicOrganizationId } from './public-organization.js';

export function mediaDto(row: typeof media.$inferSelect) {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    kind: row.kind,
    width: row.width,
    height: row.height,
    urls: {
      original: mediaUrl(row.id, 'original'),
      thumbnail: mediaUrl(row.id, 'thumbnail'),
      medium: mediaUrl(row.id, 'medium'),
    },
  };
}

export interface AlbumRouteOptions extends R2PublicEdgeStorageOptions {
  mediaRoot?: string;
  maxUploadBytes?: number;
}

export function registerAlbumRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  routeOptions: AlbumRouteOptions = {},
): void {
  const resolveStorage = (): StorageAdapter | null => {
    if (routeOptions.storage) return routeOptions.storage;
    if (routeOptions.mediaRoot) {
      return new LocalStorageAdapter(routeOptions.mediaRoot);
    }
    return null;
  };
  const syncMediaIdsPublicEdge = async (
    request: { log: { warn: (obj: unknown, msg: string) => void } },
    organizationId: string,
    mediaIds: string[],
    context: Record<string, unknown>,
  ): Promise<void> => {
    const storage = routeOptions.storage;
    if (!storage || !routeOptions.r2PublicWorkerOrigin || mediaIds.length === 0) {
      return;
    }
    try {
      await syncMediaPublicEdgeVisibility({
        database,
        storage,
        organizationId,
        mediaIds,
        r2PublicWorkerOrigin: routeOptions.r2PublicWorkerOrigin,
        publicBaseUrl: routeOptions.publicBaseUrl,
        cloudflarePurge: routeOptions.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, ...context },
        'Failed to sync public R2 media prefix for album media transition',
      );
    }
  };
  const syncAlbumPublicMedia = async (
    request: { log: { warn: (obj: unknown, msg: string) => void } },
    organizationId: string,
    albumId: string,
    extraMediaIds: string[] = [],
  ): Promise<void> => {
    if (!routeOptions.storage || !routeOptions.r2PublicWorkerOrigin) return;
    try {
      const currentMediaIds = await collectAlbumMediaIds(
        database,
        organizationId,
        albumId,
      );
      await syncMediaPublicEdgeVisibility({
        database,
        storage: routeOptions.storage,
        organizationId,
        mediaIds: [...currentMediaIds, ...extraMediaIds],
        r2PublicWorkerOrigin: routeOptions.r2PublicWorkerOrigin,
        publicBaseUrl: routeOptions.publicBaseUrl,
        cloudflarePurge: routeOptions.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, albumId },
        'Failed to sync public R2 media prefix for album transition',
      );
    }
  };
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  app.get('/api/v1/admin/albums', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const query = request.query as { q?: string; status?: string };
    const filters = [
      isNull(albums.deletedAt),
      eq(albums.organizationId, admin.organizationId!),
    ];
    if (
      query.status &&
      ['draft', 'published', 'archived'].includes(query.status)
    ) {
      filters.push(
        eq(albums.status, query.status as 'draft' | 'published' | 'archived'),
      );
    }
    if (query.q?.trim()) {
      const escapedQ = `%${escapeLikePattern(query.q.trim())}%`;
      filters.push(
        or(
          ilike(albums.title, escapedQ),
          ilike(albums.slug, escapedQ),
        )!,
      );
    }
    const albumRows = await database
      .select()
      .from(albums)
      .where(and(...filters))
      .orderBy(desc(albums.updatedAt), desc(albums.createdAt))
      .limit(500);
    reply.send({
      data: albumRows,
    });
  });

  app.post('/api/v1/admin/albums', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const parsed = albumInputSchema.safeParse(request.body);
    if (
      !parsed.success ||
      !(await assertReadyMedia(
        database,
        parsed.data.coverMediaId,
        admin.organizationId!,
      ))
    ) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalid', request.id);
      return;
    }
    const input = parsed.data;
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.album.create:${admin.organizationId}`,
      payload: input,
      run: async () => {
        const slug = await uniqueSlug(database, input.slug ?? input.title);
        const created = await database.transaction(async (transaction) => {
          if (input.folderId) {
            await transaction.execute(
              sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${admin.organizationId!}`}))`,
            );
            if (
              !(await assertActiveFolder(
                transaction,
                input.folderId,
                admin.organizationId!,
              ))
            ) {
              return 'INVALID_FOLDER' as const;
            }
          }
          const [row] = await transaction
            .insert(albums)
            .values({
              folderId: input.folderId ?? null,
              title: input.title,
              organizationId: admin.organizationId!,
              slug,
              description: input.description,
              isPinned: input.isPinned,
              sortOrder: input.sortOrder,
              visibility: input.visibility,
              coverMediaId: input.coverMediaId,
              showContactButton: input.showContactButton,
              watermarkEnabled: input.watermarkEnabled,
              allowDownload: input.allowDownload,
              allowShare: input.allowShare,
              defaultGridDensity: input.defaultGridDensity,
              photoSortOrder: input.photoSortOrder,
              expiresAt: input.expiresAt,
            })
            .returning();
          if (!row) return null;
          if (row.expiresAt) {
            await scheduleAlbumExpiration(transaction, {
              albumId: row.id,
              expiresAt: row.expiresAt,
              organizationId: row.organizationId,
            });
          }
          await transaction.insert(auditLogs).values({
            organizationId: admin.organizationId,
            adminUserId: admin.id,
            action: 'album.create',
            targetType: 'album',
            targetId: row.id,
            summary: {},
          });
          return row;
        });
        if (created === 'INVALID_FOLDER') {
          error(
            reply,
            400,
            'VALIDATION_ERROR',
            'api.albums.invalidFolder',
            request.id,
          );
          return null;
        }
        if (!created) {
          error(reply, 500, 'INTERNAL_ERROR', 'api.albums.notCreated', request.id);
          return null;
        }
        return { statusCode: 201, body: { data: created } };
      },
    });
  });

  app.get('/api/v1/admin/albums/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const organizationId = admin.organizationId!;
    const [album] = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.id, id),
          eq(albums.organizationId, organizationId),
          isNull(albums.deletedAt),
        ),
      )
      .limit(1);
    if (!album) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const query = (request.query ?? {}) as { tz?: unknown };
    const [items, activeFolders, timeZone] = await Promise.all([
      database
        .select({
          id: albumItems.id,
          albumId: albumItems.albumId,
          itemType: albumItems.itemType,
          mediaId: albumItems.mediaId,
          caption: albumItems.caption,
          sortOrder: albumItems.sortOrder,
          createdAt: albumItems.createdAt,
          mediaName: media.originalName,
          mediaKind: media.kind,
          mediaMimeType: media.mimeType,
          mediaWidth: media.width,
          mediaHeight: media.height,
          mediaByteSize: media.byteSize,
          mediaPublicationStatus: media.publicationStatus,
          mediaProcessingStatus: media.processingStatus,
          mediaCreatedAt: media.createdAt,
        })
        .from(albumItems)
        .innerJoin(media, eq(albumItems.mediaId, media.id))
        .where(
          and(
            eq(albumItems.albumId, id),
            eq(media.organizationId, organizationId),
            isNull(media.deletedAt),
          ),
        )
        .orderBy(asc(albumItems.sortOrder)),
      album.folderId
        ? loadActiveOrgFolders(database, organizationId)
        : Promise.resolve([]),
      resolveStoreTimeZone(database, organizationId, query.tz),
    ]);

    const breadcrumbs = album.folderId
      ? buildFolderBreadcrumbs(
          buildFolderTreeIndex(activeFolders).nodeById,
          album.folderId,
        )
      : [];

    let coverMediaName: string | undefined;
    if (album.coverMediaId) {
      const fromItems = items.find((item) => item.mediaId === album.coverMediaId);
      if (fromItems) {
        coverMediaName = fromItems.mediaName;
      } else {
        const [coverRow] = await database
          .select({ originalName: media.originalName })
          .from(media)
          .where(
            and(
              eq(media.id, album.coverMediaId),
              eq(media.organizationId, organizationId),
              isNull(media.deletedAt),
            ),
          )
          .limit(1);
        coverMediaName = coverRow?.originalName;
      }
    }

    const enrichedItems = items.map((item) => ({
      ...item,
      urls: {
        original: mediaUrl(item.mediaId, 'original'),
        thumbnail: mediaUrl(item.mediaId, 'thumbnail'),
        medium: mediaUrl(item.mediaId, 'medium'),
      },
    }));

    const { items: sortedItems, dateGroups } = groupAlbumItemsByDate(
      enrichedItems,
      timeZone,
      album.photoSortOrder,
    );

    reply.send({
      data: {
        ...album,
        ...(coverMediaName ? { coverMediaName } : {}),
        breadcrumbs,
        photoCount: sortedItems.length,
        timeZone,
        items: sortedItems,
        dateGroups,
      },
    });
  });

  app.patch('/api/v1/admin/albums/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = albumPatchSchema.safeParse(request.body);
    if (
      !parsed.success ||
      !(await assertReadyMedia(
        database,
        parsed.data.coverMediaId,
        admin.organizationId!,
      ))
    ) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalid', request.id);
      return;
    }
    const update: Partial<typeof albums.$inferInsert> = { ...parsed.data };
    if (parsed.data.slug)
      update.slug = await uniqueSlug(database, parsed.data.slug, id);
    const updated = await database.transaction(async (transaction) => {
      let movedIntoHiddenChain = false;
      if (Object.hasOwn(parsed.data, 'folderId')) {
        // 含 folderId: null（移回根目录）均串行化于组织级文件夹树锁，防止与并发删树交错误删
        await transaction.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${admin.organizationId!}`}))`,
        );
        if (parsed.data.folderId) {
          if (
            !(await assertActiveFolder(
              transaction,
              parsed.data.folderId,
              admin.organizationId!,
            ))
          ) {
            return 'INVALID_FOLDER' as const;
          }
          const [visibleParent] = await transaction
            .select({ id: folders.id })
            .from(folders)
            .where(
              and(
                eq(folders.id, parsed.data.folderId),
                eq(folders.organizationId, admin.organizationId!),
                folderChainNotHiddenOrDeletedSql(folders.id),
              ),
            )
            .limit(1);
          movedIntoHiddenChain = !visibleParent;
        }
      }
      const [current] = await transaction
        .select({
          expiresAt: albums.expiresAt,
          coverMediaId: albums.coverMediaId,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .for('update');
      if (!current) return null;
      const [row] = await transaction
        .update(albums)
        .set(update)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .returning();
      if (!row) return null;
      if (Object.hasOwn(parsed.data, 'expiresAt')) {
        await scheduleAlbumExpiration(transaction, {
          albumId: row.id,
          expiresAt: row.expiresAt,
          organizationId: row.organizationId,
        });
        const prevExpiresMs = current.expiresAt?.getTime() ?? null;
        const nextExpiresMs = row.expiresAt?.getTime() ?? null;
        if (
          prevExpiresMs !== null &&
          (nextExpiresMs === null || nextExpiresMs > prevExpiresMs)
        ) {
          await revokeAlbumShareLinks(
            transaction,
            admin.organizationId!,
            admin.id,
            row.id,
            'expiration_extended',
          );
        }
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'album.update',
        targetType: 'album',
        targetId: row.id,
        summary: {},
      });
      if (parsed.data.visibility && parsed.data.visibility !== 'private') {
        await revokeAlbumShareLinks(
          transaction,
          admin.organizationId!,
          admin.id,
          row.id,
          parsed.data.visibility === 'public'
            ? 'visibility_public'
            : 'visibility_changed',
        );
      } else if (movedIntoHiddenChain) {
        await revokeAlbumShareLinks(
          transaction,
          admin.organizationId!,
          admin.id,
          row.id,
          'moved_to_hidden_folder',
        );
      }
      if (row.status === 'published' && row.visibility === 'public') {
        await evaluateAndEnqueuePublicArrivals(transaction, {
          organizationId: admin.organizationId!,
          albumId: row.id,
          triggerSource: 'album_patch',
        });
      }
      return {
        row,
        previousCoverMediaId: current.coverMediaId,
      };
    });
    if (updated === 'INVALID_FOLDER') {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidFolder',
        request.id,
      );
      return;
    }
    if (!updated) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    await syncAlbumPublicMedia(
      request,
      admin.organizationId!,
      updated.row.id,
      updated.previousCoverMediaId ? [updated.previousCoverMediaId] : [],
    );
    reply.send({ data: updated.row });
  });

  app.put('/api/v1/admin/albums/:id/items', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = z.array(itemSchema).max(500).safeParse(request.body);
    if (!parsed.success) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalidItems', request.id);
      return;
    }
    const items = parsed.data;
    const mediaIds = items.map((item) => item.mediaId);
    if (new Set(mediaIds).size !== mediaIds.length) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalidItems', request.id);
      return;
    }
    const organizationId = admin.organizationId!;
    let beforeMediaIds: string[] = [];
    try {
      await database.transaction(async (transaction) => {
        const [album] = await transaction
          .select({
            id: albums.id,
            status: albums.status,
            visibility: albums.visibility,
            coverMediaId: albums.coverMediaId,
          })
          .from(albums)
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, organizationId),
              isNull(albums.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!album) {
          throw new Error('ALBUM_NOT_FOUND');
        }
        const existingItemRows = await transaction
          .select({ mediaId: albumItems.mediaId })
          .from(albumItems)
          .where(eq(albumItems.albumId, id));
        beforeMediaIds = Array.from(
          new Set([
            ...(album.coverMediaId ? [album.coverMediaId] : []),
            ...existingItemRows.map((row) => row.mediaId),
          ]),
        );
        const existingMediaSet = new Set(existingItemRows.map((row) => row.mediaId));
        const mediaRows = mediaIds.length
          ? await transaction
              .select({
                id: media.id,
                publicationStatus: media.publicationStatus,
              })
              .from(media)
              .where(
                and(
                  inArray(media.id, mediaIds),
                  eq(media.organizationId, organizationId),
                  eq(media.processingStatus, 'ready'),
                  isNull(media.deletedAt),
                ),
              )
              .orderBy(asc(media.id))
              .for('share')
          : [];
        // 新增关联项必须为已发布；历史已关联项允许保留与排序调整，防止归档素材导致相册保存 400
        const mediaRowsValid =
          mediaRows.length === mediaIds.length &&
          mediaRows.every(
            (row) =>
              row.publicationStatus === 'published' || existingMediaSet.has(row.id),
          );
        if (!mediaRowsValid) {
          throw new Error('INVALID_ITEM_REFS');
        }
        await transaction.delete(albumItems).where(eq(albumItems.albumId, id));
        if (items.length) {
          await transaction
            .insert(albumItems)
            .values(
              items.map((item) => ({
                albumId: id,
                itemType: 'media' as const,
                mediaId: item.mediaId,
                caption: item.caption ?? null,
                sortOrder: item.sortOrder,
              })),
            )
            .onConflictDoNothing();
        }
        const hasPublishedMedia = mediaRows.some(
          (row) => row.publicationStatus === 'published',
        );
        if (
          album.status === 'published' &&
          album.visibility === 'public' &&
          hasPublishedMedia
        ) {
          await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId,
            albumId: id,
            triggerSource: 'album_items',
          });
        }
        await transaction.insert(auditLogs).values({
          organizationId,
          adminUserId: admin.id,
          action: 'album.items_updated',
          targetType: 'album',
          targetId: id,
          summary: { itemCount: items.length },
        });
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'ALBUM_NOT_FOUND') {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      if (err instanceof Error && err.message === 'INVALID_ITEM_REFS') {
        error(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.albums.invalidItemRefs',
          request.id,
        );
        return;
      }
      throw err;
    }
    await syncAlbumPublicMedia(request, organizationId, id, beforeMediaIds);
    reply.send({ data: items });
  });

  // v2 向相册批量追加挂载照片（去重跳过已存在项）
  app.post('/api/v1/admin/albums/:id/media', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = albumAttachMediaSchema.safeParse(request.body);
    if (!parsed.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidMediaAttach',
        request.id,
      );
      return;
    }
    const organizationId = admin.organizationId!;
    const mediaIds = parsed.data.mediaIds;

    let outcome: { addedCount: number; skippedCount: number };
    try {
      outcome = await database.transaction(async (transaction) => {
        const [album] = await transaction
          .select({
            id: albums.id,
            status: albums.status,
            visibility: albums.visibility,
          })
          .from(albums)
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, organizationId),
              isNull(albums.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!album) {
          throw new Error('ALBUM_NOT_FOUND');
        }

        // 遵守 albums -> media(id ASC) 锁序并强制 ready + published，杜绝未发布/归档素材静默入公开相册与软删 TOCTOU
        const readyRows = await transaction
          .select({ id: media.id })
          .from(media)
          .where(
            and(
              eq(media.organizationId, organizationId),
              inArray(media.id, mediaIds),
              eq(media.processingStatus, 'ready'),
              eq(media.publicationStatus, 'published'),
              isNull(media.deletedAt),
            ),
          )
          .orderBy(asc(media.id))
          .for('share');
        if (readyRows.length !== mediaIds.length) {
          throw new Error('INVALID_MEDIA_REFS');
        }

        const existingRows = await transaction
          .select({
            mediaId: albumItems.mediaId,
            sortOrder: albumItems.sortOrder,
          })
          .from(albumItems)
          .where(eq(albumItems.albumId, id));
        const existingSet = new Set(existingRows.map((row) => row.mediaId));
        let nextOrder = existingRows.reduce(
          (max, row) => Math.max(max, row.sortOrder),
          -1,
        );
        const toInsert = mediaIds.filter((mediaId) => !existingSet.has(mediaId));
        if (toInsert.length > 0) {
          await transaction
            .insert(albumItems)
            .values(
              toInsert.map((mediaId) => {
                nextOrder += 1;
                return {
                  albumId: id,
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
          album.status === 'published' &&
          album.visibility === 'public'
        ) {
          await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId,
            albumId: id,
            triggerSource: 'album_items',
          });
        }

        await transaction.insert(auditLogs).values({
          organizationId,
          adminUserId: admin.id,
          action: 'album.media_attach',
          targetType: 'album',
          targetId: id,
          summary: {
            addedCount: toInsert.length,
            skippedCount: mediaIds.length - toInsert.length,
          },
        });

        return {
          addedCount: toInsert.length,
          skippedCount: mediaIds.length - toInsert.length,
        };
      });
    } catch (attachError) {
      const code = attachError instanceof Error ? attachError.message : '';
      if (code === 'ALBUM_NOT_FOUND') {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      if (code === 'INVALID_MEDIA_REFS') {
        error(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.albums.invalidItemRefs',
          request.id,
        );
        return;
      }
      throw attachError;
    }

    if (outcome.addedCount > 0) {
      await syncAlbumPublicMedia(request, organizationId, id, mediaIds);
    }
    reply.send({
      data: {
        albumId: id,
        addedCount: outcome.addedCount,
        skippedCount: outcome.skippedCount,
        mediaIds,
      },
    });
  });

  // v2 相册内底部批量编辑照片（移动/复制到其他相册、移出相册、移入回收站、打包下载原图）
  app.post('/api/v1/admin/albums/:id/media/batch', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    // Fail-Closed：先验证管理员会话，再解析路径参数与请求体并按动作校验细粒度 RBAC 权限
    const admin = await requireAdmin(request, reply, database);
    if (!admin) return;
    if (!admin.organizationId) {
      error(
        reply,
        403,
        'FORBIDDEN',
        'api.auth.organizationRequired',
        request.id,
      );
      return;
    }
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = albumMediaBatchActionSchema.safeParse(request.body);
    if (!parsed.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidMediaBatch',
        request.id,
      );
      return;
    }
    const requiredPerms =
      parsed.data.action === 'download'
        ? (['album.read'] as const)
        : parsed.data.action === 'trash'
          ? (['album.write', 'media.write'] as const)
          : (['album.write'] as const);
    if (requiredPerms.some((perm) => !roleCan(admin.role, perm))) {
      error(reply, 403, 'FORBIDDEN', 'api.auth.permissionDenied', request.id);
      return;
    }
    const organizationId = admin.organizationId;
    const payload = parsed.data;

    if (payload.action === 'download') {
      const [album] = await database
        .select({ id: albums.id, slug: albums.slug })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, organizationId),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1);
      if (!album) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      const rawRows = await database
        .select({
          id: media.id,
          originalName: media.originalName,
          storageKey: media.storageKey,
          byteSize: media.byteSize,
        })
        .from(albumItems)
        .innerJoin(media, eq(albumItems.mediaId, media.id))
        .where(
          and(
            eq(albumItems.albumId, id),
            eq(media.organizationId, organizationId),
            inArray(media.id, payload.mediaIds),
            eq(media.processingStatus, 'ready'),
            isNull(media.deletedAt),
          ),
        );
      // 按 media.id 去重后再比较长度，防止异常重复项绕过校验或重复打包
      const uniqueRowsMap = new Map(rawRows.map((row) => [row.id, row]));
      const rows = Array.from(uniqueRowsMap.values());
      if (rows.length !== payload.mediaIds.length) {
        error(
          reply,
          404,
          'NOT_FOUND',
          'api.media.selectedUnavailable',
          request.id,
        );
        return;
      }
      const storage = resolveStorage();
      if (!storage) {
        error(
          reply,
          500,
          'MEDIA_EXPORT_FAILED',
          'api.media.exportCreateFailed',
          request.id,
        );
        return;
      }
      await streamOriginalMediaZipDownload({
        request,
        reply,
        database,
        storage,
        organizationId,
        adminId: admin.id,
        maxUploadBytes: routeOptions.maxUploadBytes ?? 128 * 1024 * 1024,
        rows,
        archiveFileName: `album-${album.slug}-photos.zip`,
      });
      return;
    }

    if (payload.action === 'move' || payload.action === 'copy') {
      const targetAlbumId = payload.targetAlbumId;
      if (targetAlbumId === id) {
        error(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.albums.sameTargetAlbum',
          request.id,
        );
        return;
      }
      const isMove = payload.action === 'move';
      const lockedOrder = [id, targetAlbumId].sort();
      let outcome: {
        succeeded: string[];
        failed: MediaBatchFailure[];
        addedCount: number;
        skippedCount: number;
      };
      try {
        outcome = await database.transaction(async (transaction) => {
          // 按 UUID 字典序锁定源与目标相册，杜绝双向并发移动导致死锁
          const lockedAlbums = await transaction
            .select({
              id: albums.id,
              status: albums.status,
              visibility: albums.visibility,
              coverMediaId: albums.coverMediaId,
            })
            .from(albums)
            .where(
              and(
                eq(albums.organizationId, organizationId),
                inArray(albums.id, lockedOrder),
                isNull(albums.deletedAt),
              ),
            )
            .orderBy(asc(albums.id))
            .for('update');
          const albumMap = new Map(lockedAlbums.map((row) => [row.id, row]));
          const sourceAlbum = albumMap.get(id);
          const targetAlbum = albumMap.get(targetAlbumId);
          if (!sourceAlbum) throw new Error('SOURCE_ALBUM_NOT_FOUND');
          if (!targetAlbum) throw new Error('TARGET_ALBUM_NOT_FOUND');

          // 遵守 albums -> media(id ASC) 锁序加 FOR SHARE，校验媒资已处理就绪且为已发布状态
          const sourceItems = await transaction
            .select({
              mediaId: albumItems.mediaId,
              caption: albumItems.caption,
              processingStatus: media.processingStatus,
              publicationStatus: media.publicationStatus,
            })
            .from(albumItems)
            .innerJoin(media, eq(albumItems.mediaId, media.id))
            .where(
              and(
                eq(albumItems.albumId, id),
                eq(media.organizationId, organizationId),
                inArray(albumItems.mediaId, payload.mediaIds),
                isNull(media.deletedAt),
              ),
            )
            .orderBy(asc(media.id))
            .for('share');
          const sourceMap = new Map(
            sourceItems.map((row) => [row.mediaId, row]),
          );
          const validIds: string[] = [];
          const failed: MediaBatchFailure[] = [];
          for (const mediaId of payload.mediaIds) {
            const found = sourceMap.get(mediaId);
            if (!found) {
              failed.push({ id: mediaId, reason: 'not_in_album' });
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

          const targetExisting = await transaction
            .select({
              mediaId: albumItems.mediaId,
              sortOrder: albumItems.sortOrder,
            })
            .from(albumItems)
            .where(eq(albumItems.albumId, targetAlbumId));
          const targetSet = new Set(targetExisting.map((row) => row.mediaId));
          let nextOrder = targetExisting.reduce(
            (max, row) => Math.max(max, row.sortOrder),
            -1,
          );
          const toInsert = validIds.filter((mediaId) => !targetSet.has(mediaId));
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
                    caption: sourceMap.get(mediaId)?.caption ?? null,
                    sortOrder: nextOrder,
                  };
                }),
              )
              .onConflictDoNothing();
          }

          if (isMove) {
            await transaction
              .delete(albumItems)
              .where(
                and(
                  eq(albumItems.albumId, id),
                  inArray(albumItems.mediaId, validIds),
                ),
              );
            if (
              sourceAlbum.coverMediaId &&
              validIds.includes(sourceAlbum.coverMediaId)
            ) {
              await transaction
                .update(albums)
                .set({ coverMediaId: null, updatedAt: new Date() })
                .where(
                  and(
                    eq(albums.id, id),
                    eq(albums.organizationId, organizationId),
                  ),
                );
            }
          }

          const hasPublishedInsertion = toInsert.some(
            (mediaId) => sourceMap.get(mediaId)?.publicationStatus === 'published',
          );
          if (
            hasPublishedInsertion &&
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
            action: isMove ? 'album.media_batch_move' : 'album.media_batch_copy',
            targetType: 'album',
            targetId: id,
            summary: {
              targetAlbumId,
              succeededCount: validIds.length,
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
      } catch (transferError) {
        const code = transferError instanceof Error ? transferError.message : '';
        if (code === 'SOURCE_ALBUM_NOT_FOUND') {
          error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
          return;
        }
        if (code === 'TARGET_ALBUM_NOT_FOUND') {
          error(
            reply,
            404,
            'NOT_FOUND',
            'api.albums.targetAlbumNotFound',
            request.id,
          );
          return;
        }
        throw transferError;
      }

      if (outcome.succeeded.length > 0) {
        await syncMediaIdsPublicEdge(request, organizationId, outcome.succeeded, {
          albumId: id,
          targetAlbumId,
          action: payload.action,
        });
      }

      if (outcome.succeeded.length === 0 && outcome.failed.length > 0) {
        error(
          reply,
          404,
          'NOT_FOUND',
          'api.albums.batchFailed',
          request.id,
          { failed: outcome.failed },
        );
        return;
      }

      reply.send({
        data: {
          action: payload.action,
          albumId: id,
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

    if (payload.action === 'remove_from_album') {
      let outcome: { succeeded: string[]; failed: MediaBatchFailure[] };
      try {
        outcome = await database.transaction(async (transaction) => {
          const [sourceAlbum] = await transaction
            .select({ id: albums.id, coverMediaId: albums.coverMediaId })
            .from(albums)
            .where(
              and(
                eq(albums.id, id),
                eq(albums.organizationId, organizationId),
                isNull(albums.deletedAt),
              ),
            )
            .limit(1)
            .for('update');
          if (!sourceAlbum) throw new Error('SOURCE_ALBUM_NOT_FOUND');

          const existing = await transaction
            .select({ mediaId: albumItems.mediaId })
            .from(albumItems)
            .where(
              and(
                eq(albumItems.albumId, id),
                inArray(albumItems.mediaId, payload.mediaIds),
              ),
            );
          const existingSet = new Set(existing.map((row) => row.mediaId));
          const succeeded: string[] = [];
          const failed: MediaBatchFailure[] = [];
          for (const mediaId of payload.mediaIds) {
            if (existingSet.has(mediaId)) {
              succeeded.push(mediaId);
            } else {
              failed.push({ id: mediaId, reason: 'not_in_album' });
            }
          }

          if (succeeded.length > 0) {
            await transaction
              .delete(albumItems)
              .where(
                and(
                  eq(albumItems.albumId, id),
                  inArray(albumItems.mediaId, succeeded),
                ),
              );
            if (
              sourceAlbum.coverMediaId &&
              succeeded.includes(sourceAlbum.coverMediaId)
            ) {
              await transaction
                .update(albums)
                .set({ coverMediaId: null, updatedAt: new Date() })
                .where(
                  and(
                    eq(albums.id, id),
                    eq(albums.organizationId, organizationId),
                  ),
                );
            }
            await transaction.insert(auditLogs).values({
              organizationId,
              adminUserId: admin.id,
              action: 'album.media_batch_remove',
              targetType: 'album',
              targetId: id,
              summary: {
                removedCount: succeeded.length,
                failedCount: failed.length,
              },
            });
          }

          return { succeeded, failed };
        });
      } catch (removeError) {
        if (
          removeError instanceof Error &&
          removeError.message === 'SOURCE_ALBUM_NOT_FOUND'
        ) {
          error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
          return;
        }
        throw removeError;
      }

      if (outcome.succeeded.length > 0) {
        await syncMediaIdsPublicEdge(request, organizationId, outcome.succeeded, {
          albumId: id,
          action: 'remove_from_album',
        });
      }

      if (outcome.succeeded.length === 0 && outcome.failed.length > 0) {
        error(
          reply,
          404,
          'NOT_FOUND',
          'api.albums.batchFailed',
          request.id,
          { failed: outcome.failed },
        );
        return;
      }

      reply.send({
        data: {
          action: 'remove_from_album',
          albumId: id,
          succeeded: outcome.succeeded,
          failed: outcome.failed,
          succeededCount: outcome.succeeded.length,
          failedCount: outcome.failed.length,
        },
      });
      return;
    }

    // action === 'trash'
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      organizationId,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    let outcome: { succeededIds: string[]; failed: MediaBatchFailure[] };
    try {
      outcome = await database.transaction(async (transaction) => {
        // 严格遵守全局锁序：先拿 folders-tree:<orgId> 顾问锁，再校验与锁定受影响行，防 AB-BA 死锁
        await acquireFolderTreeLock(transaction, organizationId);
        const [sourceAlbum] = await transaction
          .select({ id: albums.id })
          .from(albums)
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, organizationId),
              isNull(albums.deletedAt),
            ),
          )
          .limit(1);
        if (!sourceAlbum) throw new Error('SOURCE_ALBUM_NOT_FOUND');

        const existing = await transaction
          .select({ mediaId: albumItems.mediaId })
          .from(albumItems)
          .where(
            and(
              eq(albumItems.albumId, id),
              inArray(albumItems.mediaId, payload.mediaIds),
            ),
          );
        const existingSet = new Set(existing.map((row) => row.mediaId));
        const inAlbumIds: string[] = [];
        const preFailed: MediaBatchFailure[] = [];
        for (const mediaId of payload.mediaIds) {
          if (existingSet.has(mediaId)) {
            inAlbumIds.push(mediaId);
          } else {
            preFailed.push({ id: mediaId, reason: 'not_in_album' });
          }
        }

        const trashResult = await softDeleteMediaBatchInTx(transaction, {
          organizationId,
          adminId: admin.id,
          deletedByName: admin.displayName || admin.email,
          mediaIds: inAlbumIds,
          deletedAt,
          purgeAt,
          auditAction: 'album.media_batch_trash',
        });

        return {
          succeededIds: trashResult.succeededIds,
          failed: [...preFailed, ...trashResult.failed],
        };
      });
    } catch (trashError) {
      if (
        trashError instanceof Error &&
        trashError.message === 'SOURCE_ALBUM_NOT_FOUND'
      ) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      throw trashError;
    }

    if (outcome.succeededIds.length > 0) {
      await syncMediaIdsPublicEdge(request, organizationId, outcome.succeededIds, {
        albumId: id,
        action: 'trash',
      });
    }

    if (outcome.succeededIds.length === 0 && outcome.failed.length > 0) {
      const hasPending = outcome.failed.some(
        (item) => item.reason === 'upload_in_progress',
      );
      error(
        reply,
        hasPending ? 409 : 404,
        hasPending ? 'CONFLICT' : 'NOT_FOUND',
        'api.albums.batchFailed',
        request.id,
        { failed: outcome.failed },
      );
      return;
    }

    reply.send({
      data: {
        action: 'trash',
        albumId: id,
        succeeded: outcome.succeededIds,
        failed: outcome.failed,
        succeededCount: outcome.succeededIds.length,
        failedCount: outcome.failed.length,
        purgeAt,
      },
    });
  });

  const albumActionSchema = approvalOperationSchema.extend({
    notifyMode: arrivalNotifyModeSchema.optional(),
  });

  for (const [action, status] of [
    ['publish', 'published'],
    ['archive', 'archived'],
    ['draft', 'draft'],
  ] as const) {
    app.post(`/api/v1/admin/albums/:id/${action}`, async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        database,
        'album.write',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      const operation = albumActionSchema.safeParse(request.body ?? {});
      if (!operation.success) {
        error(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.albums.invalidApprovalOp',
          request.id,
        );
        return;
      }
      if (
        !(await requireApprovedOperation(
          reply,
          database,
          admin,
          `album.${action}`,
          'album',
          id,
          operation.data.approvalId,
        ))
      )
        return;
      const notifyMode = operation.data.notifyMode;
      const [current] = await database
        .select({
          status: albums.status,
          visibility: albums.visibility,
          expiresAt: albums.expiresAt,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1);
      if (!current) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      if (
        action === 'publish' &&
        current.expiresAt &&
        current.expiresAt.getTime() <= Date.now()
      ) {
        error(
          reply,
          400,
          'ALBUM_EXPIRED',
          'api.albums.expiredCannotPublish',
          request.id,
        );
        return;
      }
      const updated = await database.transaction(async (transaction) => {
        const [row] = await transaction
          .update(albums)
          .set({
            status,
            publishedAt: status === 'published' ? new Date() : null,
          })
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, admin.organizationId!),
              isNull(albums.deletedAt),
            ),
          )
          .returning();
        if (!row) return null;
        await scheduleAlbumExpiration(transaction, {
          albumId: row.id,
          expiresAt: status === 'published' ? row.expiresAt : null,
          organizationId: row.organizationId,
        });
        await transaction.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: `album.${action}`,
          targetType: 'album',
          targetId: id,
          summary: notifyMode ? { notifyMode } : {},
        });
        if (action === 'archive' || action === 'draft') {
          await revokeAlbumShareLinks(
            transaction,
            admin.organizationId!,
            admin.id,
            id,
            action === 'archive' ? 'album_archived' : 'album_draft',
          );
        }
        let arrivalResult: Awaited<
          ReturnType<typeof evaluateAndEnqueuePublicArrivals>
        > | null = null;
        if (
          action === 'publish' &&
          row.status === 'published' &&
          row.visibility === 'public'
        ) {
          arrivalResult = await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId: admin.organizationId!,
            albumId: row.id,
            triggerSource: 'album_publish',
            notifyMode,
          });
        }
        return { row, arrivalResult };
      });
      if (!updated) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      await syncAlbumPublicMedia(request, admin.organizationId!, id);
      reply.send({
        data: updated.row,
        arrivalNotice: updated.arrivalResult
          ? {
              campaignId: updated.arrivalResult.campaignId,
              windowEndsAt: updated.arrivalResult.windowEndsAt,
              qualifiedCount: updated.arrivalResult.qualifiedAlbumIds.length,
              silent: updated.arrivalResult.silent,
            }
          : null,
      });
    });
  }

  app.post('/api/v1/admin/albums/:id/restore', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'album.restore',
        'album',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    let updated;
    try {
      updated = await database.transaction(async (transaction) => {
        const orgId = admin.organizationId!;
        // 遵守全局锁序，与回收站还原语义完全对齐：先持树锁，原父文件夹失效时自动回退根目录，并补挂活跃 mediaIds
        await acquireFolderTreeLock(transaction, orgId);
        await transaction.execute(
          sql`select id from recycle_bin_items where organization_id = ${orgId} and resource_type = 'album' and resource_id = ${id} for update`,
        );
        const [recycle] = await transaction
          .select({
            originalState: recycleBinItems.originalState,
            status: recycleBinItems.status,
            purgeAt: recycleBinItems.purgeAt,
          })
          .from(recycleBinItems)
          .where(
            and(
              eq(recycleBinItems.organizationId, orgId),
              eq(recycleBinItems.resourceType, 'album'),
              eq(recycleBinItems.resourceId, id),
            ),
          )
          .limit(1);
        if (!recycle) throw new Error('GONE');
        if (recycle.status !== 'trashed' || recycle.purgeAt <= new Date()) {
          throw new Error('EXPIRED');
        }
        const [restored] = await transaction
          .update(albums)
          .set({
            status: 'archived',
            deletedAt: null,
            folderId: sql<string | null>`CASE
              WHEN ${albums.folderId} IS NOT NULL AND EXISTS (
                SELECT 1 FROM ${folders} f
                WHERE f.id = ${albums.folderId}
                  AND f.organization_id = ${orgId}
                  AND f.deleted_at IS NULL
              ) THEN ${albums.folderId}
              ELSE NULL
            END`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, orgId),
            ),
          )
          .returning();
        if (!restored) return null;
        await scheduleAlbumExpiration(transaction, {
          albumId: restored.id,
          expiresAt: null,
          organizationId: restored.organizationId,
        });
        const savedMediaIdsParsed = z
          .array(z.uuid())
          .safeParse((recycle.originalState as Record<string, unknown>)?.mediaIds);
        if (savedMediaIdsParsed.success && savedMediaIdsParsed.data.length > 0) {
          const candidateIds = Array.from(new Set(savedMediaIdsParsed.data));
          const activeMediaRows = await transaction
            .select({ id: media.id })
            .from(media)
            .where(
              and(
                eq(media.organizationId, orgId),
                inArray(media.id, candidateIds),
                isNull(media.deletedAt),
              ),
            )
            .orderBy(asc(media.id))
            .for('share');
          if (activeMediaRows.length > 0) {
            const activeSet = new Set(activeMediaRows.map((row) => row.id));
            const existingItems = await transaction
              .select({
                mediaId: albumItems.mediaId,
                sortOrder: albumItems.sortOrder,
              })
              .from(albumItems)
              .where(eq(albumItems.albumId, restored.id));
            const existingSet = new Set(existingItems.map((row) => row.mediaId));
            let nextOrder = existingItems.reduce(
              (max, row) => Math.max(max, row.sortOrder),
              -1,
            );
            const toInsert = candidateIds.filter(
              (mediaId) => activeSet.has(mediaId) && !existingSet.has(mediaId),
            );
            if (toInsert.length > 0) {
              await transaction
                .insert(albumItems)
                .values(
                  toInsert.map((mediaId) => {
                    nextOrder += 1;
                    return {
                      albumId: restored.id,
                      itemType: 'media' as const,
                      mediaId,
                      caption: null,
                      sortOrder: nextOrder,
                    };
                  }),
                )
                .onConflictDoNothing();
            }
          }
        }
        await markRecycleBinItemRestored(
          transaction,
          orgId,
          'album',
          id,
        );
        await transaction.insert(auditLogs).values({
          organizationId: orgId,
          adminUserId: admin.id,
          action: 'album.restore',
          targetType: 'album',
          targetId: id,
          summary: { folderId: restored.folderId },
        });
        return restored;
      });
    } catch (restoreError) {
      const code = restoreError instanceof Error ? restoreError.message : '';
      if (code === 'GONE' || code === 'EXPIRED' || code === 'PURGED') {
        error(reply, 410, 'GONE', 'api.albums.notRestorable', request.id);
        return;
      }
      throw restoreError;
    }
    if (!updated) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    reply.send({ data: updated });
  });

  app.delete('/api/v1/admin/albums/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const query = (request.query ?? {}) as { mode?: unknown };
    const modeParsed = albumDeleteModeSchema.safeParse(
      query.mode === undefined || query.mode === '' ? 'album_only' : query.mode,
    );
    if (!modeParsed.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidDeleteMode',
        request.id,
      );
      return;
    }
    const deleteMode = modeParsed.data;
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'album.delete',
        'album',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const organizationId = admin.organizationId!;
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      organizationId,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const outcome = await database.transaction(async (transaction) => {
      await acquireFolderTreeLock(transaction, organizationId);
      const [current] = await transaction
        .select({
          status: albums.status,
          title: albums.title,
          slug: albums.slug,
          visibility: albums.visibility,
          folderId: albums.folderId,
          coverMediaId: albums.coverMediaId,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, organizationId),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1)
        .for('update');
      if (!current) return null;

      const albumMediaRows = await transaction
        .select({ mediaId: albumItems.mediaId })
        .from(albumItems)
        .where(eq(albumItems.albumId, id));
      const itemMediaIds = Array.from(
        new Set(albumMediaRows.map((row) => row.mediaId)),
      );
      const affectedMediaIds = Array.from(
        new Set([
          ...itemMediaIds,
          ...(current.coverMediaId ? [current.coverMediaId] : []),
        ]),
      );

      const [archived] = await transaction
        .update(albums)
        .set({ status: 'archived', deletedAt, updatedAt: deletedAt })
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, organizationId),
            isNull(albums.deletedAt),
          ),
        )
        .returning();
      if (!archived) return null;

      let trashedMediaCount = 0;
      let skippedPendingMediaIds: string[] = [];
      let skippedSharedMediaIds: string[] = [];
      if (deleteMode === 'with_media' && itemMediaIds.length > 0) {
        // 识别仍被其他活跃相册、其他活跃封面、活跃文件夹封面或店铺 Logo 引用的共享媒资，避免误毁其他活跃容器
        const [otherAlbumItemRefs, otherAlbumCoverRefs, activeFolderCoverRefs, logoRow] =
          await Promise.all([
            transaction
              .select({ mediaId: albumItems.mediaId })
              .from(albumItems)
              .innerJoin(albums, eq(albumItems.albumId, albums.id))
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  isNull(albums.deletedAt),
                  ne(albums.id, id),
                  inArray(albumItems.mediaId, itemMediaIds),
                ),
              ),
            transaction
              .select({ coverMediaId: albums.coverMediaId })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  isNull(albums.deletedAt),
                  ne(albums.id, id),
                  inArray(albums.coverMediaId, itemMediaIds),
                ),
              ),
            transaction
              .select({ coverMediaId: folders.coverMediaId })
              .from(folders)
              .where(
                and(
                  eq(folders.organizationId, organizationId),
                  isNull(folders.deletedAt),
                  inArray(folders.coverMediaId, itemMediaIds),
                ),
              ),
            transaction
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
        const sharedSet = new Set<string>();
        for (const row of otherAlbumItemRefs) sharedSet.add(row.mediaId);
        for (const row of otherAlbumCoverRefs) {
          if (row.coverMediaId) sharedSet.add(row.coverMediaId);
        }
        for (const row of activeFolderCoverRefs) {
          if (row.coverMediaId) sharedSet.add(row.coverMediaId);
        }
        const logoValue =
          typeof logoRow[0]?.value === 'string' ? logoRow[0].value.trim() : '';
        if (logoValue) {
          for (const mediaId of itemMediaIds) {
            if (logoValue.startsWith(`/media/${mediaId}/`)) {
              sharedSet.add(mediaId);
            }
          }
        }

        skippedSharedMediaIds = itemMediaIds.filter((mediaId) =>
          sharedSet.has(mediaId),
        );
        const exclusiveMediaIds = itemMediaIds.filter(
          (mediaId) => !sharedSet.has(mediaId),
        );

        // 对共享媒资仅解除与当前相册的关联，绝不软删媒资本体或影响其他活跃相册
        if (skippedSharedMediaIds.length > 0) {
          await transaction
            .delete(albumItems)
            .where(
              and(
                eq(albumItems.albumId, id),
                inArray(albumItems.mediaId, skippedSharedMediaIds),
              ),
            );
        }

        if (exclusiveMediaIds.length > 0) {
          const trashOutcome = await softDeleteMediaBatchInTx(transaction, {
            organizationId,
            adminId: admin.id,
            deletedByName: admin.displayName || admin.email,
            mediaIds: exclusiveMediaIds,
            deletedAt,
            purgeAt,
            deletedWithAlbumId: id,
            auditAction: 'album.delete_with_media',
          });
          trashedMediaCount = trashOutcome.succeededIds.length;
          skippedPendingMediaIds = trashOutcome.failed
            .filter((item) => item.reason === 'upload_in_progress')
            .map((item) => item.id);
        }
      }

      await createRecycleBinItem(transaction, {
        organizationId,
        resourceType: 'album',
        resourceId: id,
        deletedAt,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          status: current.status,
          title: current.title,
          slug: current.slug,
          visibility: current.visibility,
          folderId: current.folderId,
          coverMediaId: current.coverMediaId,
          deleteMode,
          mediaIds: itemMediaIds,
          deletedByName: admin.displayName || admin.email,
        },
      });
      await scheduleAlbumExpiration(transaction, {
        albumId: id,
        expiresAt: null,
        organizationId,
      });
      await transaction.insert(auditLogs).values({
        organizationId,
        adminUserId: admin.id,
        action: 'album.delete',
        targetType: 'album',
        targetId: id,
        summary: {
          mode: deleteMode,
          trashedMediaCount,
          skippedSharedCount: skippedSharedMediaIds.length,
          skippedPendingCount: skippedPendingMediaIds.length,
          purgeAt,
          recycleBin: true,
        },
      });
      await revokeAlbumShareLinks(
        transaction,
        organizationId,
        admin.id,
        id,
        'album_deleted',
      );
      return {
        archived,
        affectedMediaIds,
        trashedMediaCount,
        skippedSharedMediaIds,
        skippedPendingMediaIds,
      };
    });
    if (!outcome) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    await syncMediaIdsPublicEdge(
      request,
      organizationId,
      outcome.affectedMediaIds,
      { albumId: id, mode: deleteMode },
    );
    reply.send({
      data: {
        ok: true,
        mode: deleteMode,
        purgeAt,
        trashedMediaCount: outcome.trashedMediaCount,
        skippedSharedMediaIds: outcome.skippedSharedMediaIds,
        skippedPendingMediaIds: outcome.skippedPendingMediaIds,
      },
    });
  });

  app.get('/api/v1/public/albums/:slug', async (request, reply) => {
    const slug = (request.params as { slug?: string }).slug ?? '';
    const organizationId = await canonicalPublicOrganizationId(database);
    const [albumRow] = await database
      .select({
        album: albums,
        chainPublic: sql<boolean>`${albumFolderChainIsPublicSql()}`,
      })
      .from(albums)
      .where(
        and(
          eq(albums.slug, slug),
          organizationId
            ? eq(albums.organizationId, organizationId)
            : undefined,
          eq(albums.status, 'published'),
          albumNotExpired(),
          isNull(albums.deletedAt),
          inArray(albums.visibility, ['public', 'private']),
          albumFolderChainNotHiddenOrDeletedSql(),
        ),
      )
      .limit(1);
    const album = albumRow?.album;
    const isOpen = Boolean(
      album && album.visibility === 'public' && albumRow?.chainPublic,
    );
    if (
      !album ||
      (!isOpen && !(await hasPrivateAlbumAccess(database, request, album.id)))
    ) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const rows = await database
      .select()
      .from(albumItems)
      .where(eq(albumItems.albumId, album.id))
      .orderBy(asc(albumItems.sortOrder));
    const mediaIds = Array.from(
      new Set(
        [...rows.map((row) => row.mediaId), album.coverMediaId].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    );
    const mediaRows = mediaIds.length
      ? await database
          .select()
          .from(media)
          .where(
            and(
              inArray(media.id, mediaIds),
              eq(media.organizationId, album.organizationId),
              eq(media.processingStatus, 'ready'),
              isNull(media.deletedAt),
              eq(media.publicationStatus, 'published'),
            ),
          )
      : [];
    const mediaMap = new Map(mediaRows.map((row) => [row.id, row]));
    const visibleItems = [];
    for (const row of rows) {
      const image = mediaMap.get(row.mediaId);
      if (image)
        visibleItems.push({
          itemType: 'media' as const,
          mediaId: row.mediaId,
          sortOrder: row.sortOrder,
          caption: row.caption,
          createdAt: row.createdAt,
          mediaCreatedAt: image.createdAt,
          media: mediaDto(image),
        });
    }
    const queryTz = (request.query as { tz?: unknown } | undefined)?.tz;
    const timeZone = await resolveStoreTimeZone(
      database,
      album.organizationId,
      queryTz,
    );
    const grouped = groupAlbumItemsByDate(
      visibleItems,
      timeZone,
      album.photoSortOrder,
    );

    const activeFolders = album.folderId
      ? await loadActiveOrgFolders(database, album.organizationId)
      : [];
    const breadcrumbs = album.folderId
      ? buildFolderBreadcrumbs(
          buildFolderTreeIndex(activeFolders).nodeById,
          album.folderId,
        )
      : [];

    const cover = album.coverMediaId
      ? mediaMap.get(album.coverMediaId)
      : undefined;
    reply.send({
      data: {
        id: album.id,
        title: album.title,
        slug: album.slug,
        description: album.description,
        folderId: album.folderId ?? null,
        breadcrumbs,
        privateShare: !isOpen,
        allowDownload: isOpen && album.allowDownload,
        allowShare: album.allowShare,
        showContactButton: album.showContactButton,
        watermarkEnabled: album.watermarkEnabled,
        defaultGridDensity: album.defaultGridDensity,
        photoSortOrder: album.photoSortOrder,
        photoCount: grouped.items.length,
        timeZone,
        cover: cover ? mediaDto(cover) : null,
        items: grouped.items,
        dateGroups: grouped.dateGroups,
      },
    });
  });

  app.get('/api/v1/public/albums', async (_request, reply) => {
    const organizationId = await canonicalPublicOrganizationId(database);
    const rows = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.status, 'published'),
          albumNotExpired(),
          eq(albums.visibility, 'public'),
          organizationId
            ? eq(albums.organizationId, organizationId)
            : undefined,
          isNull(albums.deletedAt),
          albumFolderChainIsPublicSql(),
        ),
      )
      .orderBy(desc(albums.publishedAt), desc(albums.createdAt))
      .limit(200);
    const coverIds = rows
      .map((row) => row.coverMediaId)
      .filter((value): value is string => Boolean(value));
    const coverRows = coverIds.length
      ? await database
          .select()
          .from(media)
          .where(
            and(
              inArray(media.id, coverIds),
              organizationId
                ? eq(media.organizationId, organizationId)
                : undefined,
              eq(media.processingStatus, 'ready'),
              isNull(media.deletedAt),
              eq(media.publicationStatus, 'published'),
            ),
          )
      : [];
    const coverMap = new Map(coverRows.map((row) => [row.id, row]));
    const countsByAlbumId = await loadBatchPublicAlbumItemCounts(
      database,
      rows.map((row) => row.id),
    );
    reply.send({
      data: rows.map((row) => {
        const counts = countsByAlbumId.get(row.id) ?? {
          mediaCount: 0,
        };
        return {
          id: row.id,
          title: row.title,
          slug: row.slug,
          description: row.description,
          privateShare: false,
          mediaCount: counts.mediaCount,
          cover: row.coverMediaId
            ? coverMap.get(row.coverMediaId)
              ? mediaDto(coverMap.get(row.coverMediaId)!)
              : null
            : null,
        };
      }),
    });
  });
}
