import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  FOLDER_MAX_DEPTH,
  directoryBatchActionSchema,
  folderCreateSchema,
  folderUpdateSchema,
  generateShortCode,
  toSafeBase62Slug,
  type LocalizedTextValue,
} from '@album-cloud/contracts';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  folders,
  media,
} from '../db/schema.js';
import {
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import type { Database } from '../infra/database.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import {
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import {
  revokeAlbumShareLinks,
  revokeAlbumsShareLinks,
  revokeFolderShareLinks,
  scheduleAlbumExpiration,
} from './album-lifecycle.js';
import { mediaDto } from './albums.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import { evaluateAndEnqueuePublicArrivals } from './new-arrivals.js';
import {
  createRecycleBinItem,
  ensureOrganizationEntitlement,
  purgeAtFrom,
} from './storage-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type QueryExecutor = Database | Transaction;

export interface FolderTreeNode {
  id: string;
  parentId: string | null;
  slug: string;
  name: LocalizedTextValue;
}

export interface FolderBreadcrumbItem {
  id: string;
  slug: string;
  name: LocalizedTextValue;
}

export interface FolderTreeIndex<T extends FolderTreeNode = FolderTreeNode> {
  nodeById: Map<string, T>;
  parentById: Map<string, string | null>;
  childrenById: Map<string, Set<string>>;
}

const MAX_TREE_TRAVERSAL_STEPS = FOLDER_MAX_DEPTH + 16;

const directoryQuerySchema = z
  .object({
    parentId: z.string().trim().max(64).optional(),
  })
  .strict();

function sendError(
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

/** 构建组织活跃文件夹的父子映射索引（零 N+1 树遍历基础）。 */
export function buildFolderTreeIndex<T extends FolderTreeNode>(
  rows: readonly T[],
): FolderTreeIndex<T> {
  const nodeById = new Map<string, T>();
  const parentById = new Map<string, string | null>();
  const childrenById = new Map<string, Set<string>>();

  for (const row of rows) {
    nodeById.set(row.id, row);
    parentById.set(row.id, row.parentId);
    childrenById.set(row.id, new Set<string>());
  }
  for (const row of rows) {
    if (row.parentId && childrenById.has(row.parentId)) {
      childrenById.get(row.parentId)!.add(row.id);
    }
  }
  return { nodeById, parentById, childrenById };
}

/** 计算指定文件夹的 1-based 深度（根级文件夹为 1）；内置防环访问集保护。 */
export function computeFolderDepth(
  parentById: ReadonlyMap<string, string | null>,
  folderId: string,
): number {
  let depth = 0;
  let current: string | null | undefined = folderId;
  const visited = new Set<string>();

  while (current && !visited.has(current) && depth < MAX_TREE_TRAVERSAL_STEPS) {
    if (!parentById.has(current)) break;
    visited.add(current);
    depth += 1;
    current = parentById.get(current) ?? null;
  }
  return depth;
}

/** 计算指定文件夹及其活跃子孙子树的最大相对高度（叶文件夹高度为 1）。 */
export function computeSubtreeHeight(
  childrenById: ReadonlyMap<string, ReadonlySet<string>>,
  rootFolderId: string,
): number {
  const dfs = (id: string, path: Set<string>): number => {
    if (path.has(id) || path.size >= MAX_TREE_TRAVERSAL_STEPS) return 0;
    path.add(id);
    const children = childrenById.get(id);
    let maxChildHeight = 0;
    if (children) {
      for (const childId of children) {
        const childHeight = dfs(childId, path);
        if (childHeight > maxChildHeight) maxChildHeight = childHeight;
      }
    }
    path.delete(id);
    return 1 + maxChildHeight;
  };
  return dfs(rootFolderId, new Set<string>());
}

/** 判断 candidateDescendantId 是否等于 ancestorId 或位于 ancestorId 的子树中（用于防循环移动）。 */
export function isDescendantOrSelf(
  parentById: ReadonlyMap<string, string | null>,
  candidateDescendantId: string | null,
  ancestorId: string,
): boolean {
  let current = candidateDescendantId;
  const visited = new Set<string>();
  let steps = 0;

  while (current && !visited.has(current) && steps < MAX_TREE_TRAVERSAL_STEPS) {
    if (current === ancestorId) return true;
    visited.add(current);
    steps += 1;
    current = parentById.get(current) ?? null;
  }
  return false;
}

/** 从根级祖先到当前文件夹顺序构建面包屑链路。 */
export function buildFolderBreadcrumbs<T extends FolderTreeNode>(
  nodeById: ReadonlyMap<string, T>,
  folderId: string | null,
): FolderBreadcrumbItem[] {
  if (!folderId) return [];
  const chain: FolderBreadcrumbItem[] = [];
  const visited = new Set<string>();
  let current: string | null = folderId;

  while (
    current &&
    !visited.has(current) &&
    chain.length < MAX_TREE_TRAVERSAL_STEPS
  ) {
    const node = nodeById.get(current);
    if (!node) break;
    visited.add(current);
    chain.push({
      id: node.id,
      slug: node.slug,
      name: node.name,
    });
    current = node.parentId;
  }
  return chain.reverse();
}

/** 收集指定文件夹及其全部活跃子孙文件夹 ID（含自身）。 */
export function collectSubtreeFolderIds(
  childrenById: ReadonlyMap<string, ReadonlySet<string>>,
  rootFolderId: string,
): string[] {
  const result: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [rootFolderId];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    result.push(id);
    const children = childrenById.get(id);
    if (children) {
      for (const childId of children) {
        if (!visited.has(childId)) queue.push(childId);
      }
    }
  }
  return result;
}

/** 判断指定文件夹自身或其任一祖先是否处于 hidden（仅商家可见）状态。 */
export function hasHiddenAncestorOrSelf<
  T extends FolderTreeNode & { visibility: string },
>(nodeById: ReadonlyMap<string, T>, folderId: string | null): boolean {
  let current = folderId;
  const visited = new Set<string>();
  let steps = 0;

  while (current && !visited.has(current) && steps < MAX_TREE_TRAVERSAL_STEPS) {
    const node = nodeById.get(current);
    if (!node) return true;
    if (node.visibility === 'hidden') return true;
    visited.add(current);
    steps += 1;
    current = node.parentId;
  }
  return false;
}

/** 判断指定文件夹及其完整祖先链至根节点是否全部为 public（用于判定首次公域曝光触发订阅提醒）。 */
export function isFolderChainPublicInMemory<
  T extends FolderTreeNode & { visibility: string },
>(nodeById: ReadonlyMap<string, T>, folderId: string | null): boolean {
  if (!folderId) return true;
  let current: string | null = folderId;
  const visited = new Set<string>();
  let steps = 0;

  while (current && !visited.has(current) && steps < MAX_TREE_TRAVERSAL_STEPS) {
    const node = nodeById.get(current);
    if (!node || node.visibility !== 'public') return false;
    visited.add(current);
    steps += 1;
    if (node.parentId === null) return true;
    current = node.parentId;
  }
  return false;
}

/** 更新内存树索引中的单节点父级指针（用于批量移动连续校验）。 */
function applyParentMoveInIndex<T extends FolderTreeNode>(
  index: FolderTreeIndex<T>,
  folderId: string,
  nextParentId: string | null,
): void {
  const previousParentId = index.parentById.get(folderId) ?? null;
  if (previousParentId === nextParentId) return;
  if (previousParentId) {
    index.childrenById.get(previousParentId)?.delete(folderId);
  }
  index.parentById.set(folderId, nextParentId);
  if (nextParentId) {
    index.childrenById.get(nextParentId)?.add(folderId);
  }
}

/** 获取组织级文件夹树事务顾问锁，串行化并发建夹/移动/删树操作，杜绝并发成环与深度越界。 */
export async function acquireFolderTreeLock(
  transaction: Transaction,
  organizationId: string,
): Promise<void> {
  await transaction.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${organizationId}`}))`,
  );
}

function seedFromLocalizedName(name: LocalizedTextValue): string {
  if (typeof name === 'string') return name;
  return name['zh-CN'] ?? name['en-US'] ?? name['es-ES'] ?? 'folder';
}

async function uniqueFolderSlug(
  executor: QueryExecutor,
  organizationId: string,
  requested: string,
  excludeFolderId?: string,
): Promise<string> {
  let candidate = toSafeBase62Slug(requested);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [existing] = await executor
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.organizationId, organizationId),
          eq(folders.slug, candidate),
          isNull(folders.deletedAt),
        ),
      )
      .limit(1);
    if (!existing || existing.id === excludeFolderId) return candidate;
    candidate = generateShortCode(6);
  }
  throw new Error('Unable to allocate a unique folder slug');
}

async function assertReadyCoverMedia(
  executor: QueryExecutor,
  organizationId: string,
  mediaId?: string | null,
): Promise<boolean> {
  if (!mediaId) return true;
  const [row] = await executor
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        eq(media.id, mediaId),
        eq(media.organizationId, organizationId),
        eq(media.processingStatus, 'ready'),
        eq(media.publicationStatus, 'published'),
        isNull(media.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function loadActiveOrgFolders(
  executor: QueryExecutor,
  organizationId: string,
) {
  return executor
    .select()
    .from(folders)
    .where(
      and(eq(folders.organizationId, organizationId), isNull(folders.deletedAt)),
    )
    .orderBy(
      desc(folders.isPinned),
      asc(folders.sortOrder),
      desc(folders.updatedAt),
      asc(folders.id),
    );
}

/** 收集一组文件夹与相册关联的全部媒资 ID，用于可见性/移动/删除后同步 R2 公开边缘前缀。 */
async function collectMediaIdsForContainers(
  executor: QueryExecutor,
  organizationId: string,
  input: {
    folderIds?: readonly string[];
    albumIds?: readonly string[];
    extraMediaIds?: readonly (string | null | undefined)[];
  },
): Promise<string[]> {
  const mediaIds = new Set<string>();
  for (const extra of input.extraMediaIds ?? []) {
    if (extra) mediaIds.add(extra);
  }

  const folderIds = Array.from(new Set(input.folderIds ?? []));
  const albumIdSet = new Set<string>(input.albumIds ?? []);

  if (folderIds.length > 0) {
    const [folderRows, subtreeAlbums] = await Promise.all([
      executor
        .select({ coverMediaId: folders.coverMediaId })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, organizationId),
            inArray(folders.id, folderIds),
          ),
        ),
      executor
        .select({ id: albums.id, coverMediaId: albums.coverMediaId })
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, organizationId),
            inArray(albums.folderId, folderIds),
          ),
        ),
    ]);
    for (const row of folderRows) {
      if (row.coverMediaId) mediaIds.add(row.coverMediaId);
    }
    for (const row of subtreeAlbums) {
      albumIdSet.add(row.id);
      if (row.coverMediaId) mediaIds.add(row.coverMediaId);
    }
  }

  const albumIds = Array.from(albumIdSet);
  if (albumIds.length > 0) {
    const [albumRows, itemRows] = await Promise.all([
      executor
        .select({ coverMediaId: albums.coverMediaId })
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, organizationId),
            inArray(albums.id, albumIds),
          ),
        ),
      executor
        .select({ mediaId: albumItems.mediaId })
        .from(albumItems)
        .where(inArray(albumItems.albumId, albumIds)),
    ]);
    for (const row of albumRows) {
      if (row.coverMediaId) mediaIds.add(row.coverMediaId);
    }
    for (const row of itemRows) {
      if (row.mediaId) mediaIds.add(row.mediaId);
    }
  }

  return Array.from(mediaIds);
}

export type FolderRouteOptions = R2PublicEdgeStorageOptions;

/** 注册 v2 树形文件夹 CRUD、目录面包屑与底部批量移动/删除路由。 */
export function registerFolderRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  routeOptions: FolderRouteOptions = {},
): void {
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);

  const syncPublicEdgeMedia = async (
    request: { log: { warn: (obj: unknown, msg: string) => void } },
    organizationId: string,
    mediaIds: string[],
  ): Promise<void> => {
    if (
      !routeOptions.storage ||
      !routeOptions.r2PublicWorkerOrigin ||
      mediaIds.length === 0
    ) {
      return;
    }
    try {
      await syncMediaPublicEdgeVisibility({
        database,
        storage: routeOptions.storage,
        organizationId,
        mediaIds,
        r2PublicWorkerOrigin: routeOptions.r2PublicWorkerOrigin,
        publicBaseUrl: routeOptions.publicBaseUrl,
        cloudflarePurge: routeOptions.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, mediaCount: mediaIds.length },
        'Failed to sync public R2 media prefix after folder/directory mutation',
      );
    }
  };

  // 1. 获取当前目录（根目录或指定文件夹）面包屑、子文件夹列表与子相册列表
  app.get('/api/v1/admin/directory', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;

    const parsedQuery = directoryQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.directory.invalidQuery',
        request.id,
      );
      return;
    }

    const rawParentId = parsedQuery.data.parentId;
    let parentId: string | null = null;
    if (rawParentId && rawParentId !== 'root') {
      const validId = parseUuidParam(rawParentId);
      if (!validId) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.directory.invalidQuery',
          request.id,
        );
        return;
      }
      parentId = validId;
    }

    const activeFolders = await loadActiveOrgFolders(database, organizationId);
    const tree = buildFolderTreeIndex(activeFolders);

    let currentFolder: (typeof activeFolders)[number] | null = null;
    if (parentId) {
      currentFolder = tree.nodeById.get(parentId) ?? null;
      if (!currentFolder) {
        sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
        return;
      }
    }

    const breadcrumbs = buildFolderBreadcrumbs(tree.nodeById, parentId);
    const depth = parentId ? computeFolderDepth(tree.parentById, parentId) : 0;

    const childFolders = activeFolders.filter(
      (folder) => folder.parentId === parentId,
    );
    const childFolderIds = childFolders.map((folder) => folder.id);

    const childAlbums = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.organizationId, organizationId),
          isNull(albums.deletedAt),
          parentId ? eq(albums.folderId, parentId) : isNull(albums.folderId),
        ),
      )
      .orderBy(
        desc(albums.isPinned),
        asc(albums.sortOrder),
        desc(albums.updatedAt),
        asc(albums.id),
      );
    const childAlbumIds = childAlbums.map((album) => album.id);

    // 批量统计每个子文件夹的直属相册数与隐式封面候选，以及当前层每个相册的照片数与隐式封面候选（零 N+1）
    const [folderAlbumRows, albumMediaCountRows, albumFirstMediaRows] =
      await Promise.all([
        childFolderIds.length > 0
          ? database
              .select({
                id: albums.id,
                folderId: albums.folderId,
                coverMediaId: albums.coverMediaId,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  isNull(albums.deletedAt),
                  inArray(albums.folderId, childFolderIds),
                ),
              )
              .orderBy(desc(albums.updatedAt), asc(albums.id))
          : Promise.resolve([]),
        childAlbumIds.length > 0
          ? database
              .select({
                albumId: albumItems.albumId,
                count: sql<number>`count(*)::int`,
              })
              .from(albumItems)
              .innerJoin(media, eq(albumItems.mediaId, media.id))
              .where(
                and(
                  inArray(albumItems.albumId, childAlbumIds),
                  eq(albumItems.itemType, 'media'),
                  eq(media.organizationId, organizationId),
                  eq(media.processingStatus, 'ready'),
                  isNull(media.deletedAt),
                ),
              )
              .groupBy(albumItems.albumId)
          : Promise.resolve([]),
        childAlbumIds.length > 0
          ? database
              .select({
                albumId: albumItems.albumId,
                mediaId: albumItems.mediaId,
              })
              .from(albumItems)
              .innerJoin(media, eq(albumItems.mediaId, media.id))
              .where(
                and(
                  inArray(albumItems.albumId, childAlbumIds),
                  eq(albumItems.itemType, 'media'),
                  eq(media.organizationId, organizationId),
                  eq(media.processingStatus, 'ready'),
                  isNull(media.deletedAt),
                ),
              )
              .orderBy(desc(media.createdAt), asc(albumItems.sortOrder))
          : Promise.resolve([]),
      ]);

    const folderAlbumCountById = new Map<string, number>();
    const folderFallbackCoverById = new Map<string, string>();
    for (const row of folderAlbumRows) {
      if (!row.folderId) continue;
      folderAlbumCountById.set(
        row.folderId,
        (folderAlbumCountById.get(row.folderId) ?? 0) + 1,
      );
      if (row.coverMediaId && !folderFallbackCoverById.has(row.folderId)) {
        folderFallbackCoverById.set(row.folderId, row.coverMediaId);
      }
    }

    const albumMediaCountById = new Map<string, number>();
    for (const row of albumMediaCountRows) {
      albumMediaCountById.set(row.albumId, Number(row.count ?? 0));
    }

    const albumFallbackCoverById = new Map<string, string>();
    for (const row of albumFirstMediaRows) {
      if (!albumFallbackCoverById.has(row.albumId)) {
        albumFallbackCoverById.set(row.albumId, row.mediaId);
      }
    }

    const coverMediaIds = new Set<string>();
    if (currentFolder?.coverMediaId) coverMediaIds.add(currentFolder.coverMediaId);
    for (const folder of childFolders) {
      const candidate =
        folder.coverMediaId ?? folderFallbackCoverById.get(folder.id);
      if (candidate) coverMediaIds.add(candidate);
    }
    for (const album of childAlbums) {
      const candidate =
        album.coverMediaId ?? albumFallbackCoverById.get(album.id);
      if (candidate) coverMediaIds.add(candidate);
    }

    const coverMediaRows =
      coverMediaIds.size > 0
        ? await database
            .select()
            .from(media)
            .where(
              and(
                eq(media.organizationId, organizationId),
                inArray(media.id, Array.from(coverMediaIds)),
                eq(media.processingStatus, 'ready'),
                isNull(media.deletedAt),
              ),
            )
        : [];
    const coverById = new Map(
      coverMediaRows.map((row) => [row.id, mediaDto(row)]),
    );

    const resolveCover = (
      explicitId: string | null | undefined,
      fallbackId?: string,
    ) => {
      if (explicitId && coverById.has(explicitId)) {
        return coverById.get(explicitId)!;
      }
      if (fallbackId && coverById.has(fallbackId)) {
        return coverById.get(fallbackId)!;
      }
      return null;
    };

    const rootAlbumCount =
      parentId === null
        ? childAlbums.length
        : await database
            .select({ count: sql<number>`count(*)::int` })
            .from(albums)
            .where(
              and(
                eq(albums.organizationId, organizationId),
                isNull(albums.folderId),
                isNull(albums.deletedAt),
              ),
            )
            .then((rows) => Number(rows[0]?.count ?? 0));

    reply.send({
      data: {
        parentId,
        depth,
        maxDepth: FOLDER_MAX_DEPTH,
        rootAlbumCount,
        currentFolder: currentFolder
          ? {
              ...currentFolder,
              depth,
              cover: resolveCover(currentFolder.coverMediaId),
            }
          : null,
        breadcrumbs,
        folders: childFolders.map((folder) => ({
          ...folder,
          depth: depth + 1,
          subfolderCount: tree.childrenById.get(folder.id)?.size ?? 0,
          albumCount: folderAlbumCountById.get(folder.id) ?? 0,
          cover: resolveCover(
            folder.coverMediaId,
            folderFallbackCoverById.get(folder.id),
          ),
        })),
        albums: childAlbums.map((album) => ({
          ...album,
          mediaCount: albumMediaCountById.get(album.id) ?? 0,
          cover: resolveCover(
            album.coverMediaId,
            albumFallbackCoverById.get(album.id),
          ),
        })),
      },
    });
  });

  // 2. 获取全组织活跃文件夹列表（含层级深度，供「移动到」树形目标选择器使用）
  app.get('/api/v1/admin/folders', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const activeFolders = await loadActiveOrgFolders(
      database,
      admin.organizationId!,
    );
    const tree = buildFolderTreeIndex(activeFolders);
    const folderIds = activeFolders.map((folder) => folder.id);
    const albumCountRows = folderIds.length
      ? await database
          .select({
            folderId: albums.folderId,
            count: sql<number>`count(*)::int`,
          })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, admin.organizationId!),
              inArray(albums.folderId, folderIds),
              isNull(albums.deletedAt),
            ),
          )
          .groupBy(albums.folderId)
      : [];
    const albumCountByFolderId = new Map(
      albumCountRows
        .filter((row): row is { folderId: string; count: number } => Boolean(row.folderId))
        .map((row) => [row.folderId, Number(row.count)]),
    );

    reply.send({
      data: activeFolders.map((folder) => ({
        id: folder.id,
        parentId: folder.parentId,
        slug: folder.slug,
        name: folder.name,
        isPinned: folder.isPinned,
        sortOrder: folder.sortOrder,
        visibility: folder.visibility,
        depth: computeFolderDepth(tree.parentById, folder.id),
        subfolderCount: tree.childrenById.get(folder.id)?.size ?? 0,
        albumCount: albumCountByFolderId.get(folder.id) ?? 0,
        createdAt: folder.createdAt,
        updatedAt: folder.updatedAt,
      })),
    });
  });

  // 3. 获取单个文件夹详情、面包屑与子孙统计（供文件夹设置与删除确认弹窗展示影响范围）
  app.get('/api/v1/admin/folders/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
      return;
    }

    const organizationId = admin.organizationId!;
    const activeFolders = await loadActiveOrgFolders(database, organizationId);
    const tree = buildFolderTreeIndex(activeFolders);
    const folder = tree.nodeById.get(id);
    if (!folder) {
      sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
      return;
    }

    const subtreeFolderIds = collectSubtreeFolderIds(tree.childrenById, id);
    const [directAlbumCountRow, descendantAlbumCountRow, coverRow] =
      await Promise.all([
        database
          .select({ count: sql<number>`count(*)::int` })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, organizationId),
              eq(albums.folderId, id),
              isNull(albums.deletedAt),
            ),
          ),
        database
          .select({ count: sql<number>`count(*)::int` })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, organizationId),
              inArray(albums.folderId, subtreeFolderIds),
              isNull(albums.deletedAt),
            ),
          ),
        folder.coverMediaId
          ? database
              .select()
              .from(media)
              .where(
                and(
                  eq(media.id, folder.coverMediaId),
                  eq(media.organizationId, organizationId),
                  eq(media.processingStatus, 'ready'),
                  isNull(media.deletedAt),
                ),
              )
              .limit(1)
          : Promise.resolve([]),
      ]);

    reply.send({
      data: {
        ...folder,
        depth: computeFolderDepth(tree.parentById, id),
        breadcrumbs: buildFolderBreadcrumbs(tree.nodeById, id),
        cover: coverRow[0] ? mediaDto(coverRow[0]) : null,
        subfolderCount: tree.childrenById.get(id)?.size ?? 0,
        albumCount: Number(directAlbumCountRow[0]?.count ?? 0),
        descendantFolderCount: Math.max(0, subtreeFolderIds.length - 1),
        descendantAlbumCount: Number(descendantAlbumCountRow[0]?.count ?? 0),
      },
    });
  });

  // 4. 创建树形文件夹（强制校验父文件夹存在、深度 <= 8 与组织内唯一 Base62 slug）
  app.post('/api/v1/admin/folders', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;

    const parsed = folderCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.folders.invalid',
        request.id,
      );
      return;
    }
    const input = parsed.data;
    if (
      !(await assertReadyCoverMedia(database, organizationId, input.coverMediaId))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.folders.invalid',
        request.id,
      );
      return;
    }

    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.folder.create:${organizationId}`,
      payload: input,
      run: async () => {
        const result = await database.transaction(async (transaction) => {
          await acquireFolderTreeLock(transaction, organizationId);
          const activeFolders = await loadActiveOrgFolders(
            transaction,
            organizationId,
          );
          const tree = buildFolderTreeIndex(activeFolders);

          const parentId = input.parentId ?? null;
          let depth = 1;
          if (parentId) {
            if (!tree.nodeById.has(parentId)) {
              return { error: 'PARENT_NOT_FOUND' as const };
            }
            const parentDepth = computeFolderDepth(tree.parentById, parentId);
            if (parentDepth + 1 > FOLDER_MAX_DEPTH) {
              return { error: 'MAX_DEPTH' as const };
            }
            depth = parentDepth + 1;
          }

          const slug = await uniqueFolderSlug(
            transaction,
            organizationId,
            input.slug ?? seedFromLocalizedName(input.name),
          );

          const [created] = await transaction
            .insert(folders)
            .values({
              organizationId,
              parentId,
              slug,
              name: input.name,
              coverMediaId: input.coverMediaId ?? null,
              isPinned: input.isPinned ?? false,
              sortOrder: input.sortOrder ?? 0,
              visibility: input.visibility ?? 'public',
              showContactButton: input.showContactButton ?? true,
              watermarkEnabled: input.watermarkEnabled ?? false,
              allowDownload: input.allowDownload ?? true,
              allowShare: input.allowShare ?? true,
            })
            .returning();
          if (!created) {
            return { error: 'NOT_CREATED' as const };
          }

          await transaction.insert(auditLogs).values({
            organizationId,
            adminUserId: admin.id,
            action: 'folder.create',
            targetType: 'folder',
            targetId: created.id,
            summary: { parentId, depth, visibility: created.visibility },
          });

          return { created, depth };
        });

        if ('error' in result) {
          if (result.error === 'PARENT_NOT_FOUND') {
            sendError(
              reply,
              404,
              'NOT_FOUND',
              'api.folders.parentNotFound',
              request.id,
            );
            return null;
          }
          if (result.error === 'MAX_DEPTH') {
            sendError(
              reply,
              400,
              'FOLDER_MAX_DEPTH_EXCEEDED',
              'api.folders.maxDepthExceeded',
              request.id,
            );
            return null;
          }
          sendError(
            reply,
            500,
            'INTERNAL_ERROR',
            'api.folders.notCreated',
            request.id,
          );
          return null;
        }

        if (result.created.coverMediaId) {
          await syncPublicEdgeMedia(request, organizationId, [
            result.created.coverMediaId,
          ]);
        }

        return {
          statusCode: 201,
          body: {
            data: {
              ...result.created,
              depth: result.depth,
            },
          },
        };
      },
    });
  });

  // 5. 更新文件夹（名称/置顶/排序/封面/保护开关/可见性/移动父级，严格防环与最大 8 级校验）
  app.patch('/api/v1/admin/folders/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;

    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
      return;
    }

    const parsed = folderUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.folders.invalid',
        request.id,
      );
      return;
    }
    const input = parsed.data;
    if (
      !(await assertReadyCoverMedia(database, organizationId, input.coverMediaId))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.folders.invalid',
        request.id,
      );
      return;
    }

    const result = await database.transaction(async (transaction) => {
      await acquireFolderTreeLock(transaction, organizationId);
      const activeFolders = await loadActiveOrgFolders(
        transaction,
        organizationId,
      );
      const tree = buildFolderTreeIndex(activeFolders);
      const current = tree.nodeById.get(id);
      if (!current) return { error: 'NOT_FOUND' as const };

      const hasParentChange =
        Object.hasOwn(input, 'parentId') &&
        (input.parentId ?? null) !== current.parentId;
      const nextParentId = hasParentChange
        ? (input.parentId ?? null)
        : current.parentId;

      if (hasParentChange) {
        if (nextParentId !== null && !tree.nodeById.has(nextParentId)) {
          return { error: 'PARENT_NOT_FOUND' as const };
        }
        if (isDescendantOrSelf(tree.parentById, nextParentId, id)) {
          return { error: 'CYCLE' as const };
        }
        const targetParentDepth = nextParentId
          ? computeFolderDepth(tree.parentById, nextParentId)
          : 0;
        const movingHeight = computeSubtreeHeight(tree.childrenById, id);
        if (targetParentDepth + movingHeight > FOLDER_MAX_DEPTH) {
          return { error: 'MAX_DEPTH' as const };
        }
      }

      const updateValues: Partial<typeof folders.$inferInsert> = {
        ...input,
        ...(hasParentChange ? { parentId: nextParentId } : {}),
        updatedAt: new Date(),
      };

      const [updated] = await transaction
        .update(folders)
        .set(updateValues)
        .where(
          and(
            eq(folders.id, id),
            eq(folders.organizationId, organizationId),
            isNull(folders.deletedAt),
          ),
        )
        .returning();
      if (!updated) return { error: 'NOT_FOUND' as const };

      if (hasParentChange) {
        applyParentMoveInIndex(tree, id, nextParentId);
      }
      tree.nodeById.set(id, updated);

      const subtreeFolderIds = collectSubtreeFolderIds(tree.childrenById, id);
      const isNowHiddenChain = hasHiddenAncestorOrSelf(tree.nodeById, id);

      if (isNowHiddenChain) {
        // 文件夹切换为 hidden 或移入 hidden 祖先链下时，必须连带吊销整棵子树的文件夹与相册私密分享链接
        const reason =
          updated.visibility === 'hidden'
            ? 'folder_hidden'
            : 'moved_to_hidden_folder';
        await revokeFolderShareLinks(
          transaction,
          organizationId,
          admin.id,
          subtreeFolderIds,
          reason,
        );
        const subtreeAlbumRows = await transaction
          .select({ id: albums.id })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, organizationId),
              inArray(albums.folderId, subtreeFolderIds),
              isNull(albums.deletedAt),
            ),
          );
        if (subtreeAlbumRows.length > 0) {
          await revokeAlbumsShareLinks(
            transaction,
            organizationId,
            admin.id,
            subtreeAlbumRows.map((row) => row.id),
            reason,
          );
        }
      } else if (input.visibility && input.visibility !== 'private') {
        await revokeFolderShareLinks(
          transaction,
          organizationId,
          admin.id,
          [id],
          input.visibility === 'public'
            ? 'visibility_public'
            : 'visibility_changed',
        );
      }

      // 文件夹移入公域祖先链或切换为 public 时，对子树内首次进入公域的已发布公开相册补齐订阅提醒入队
      if (
        (hasParentChange || input.visibility === 'public') &&
        isFolderChainPublicInMemory(tree.nodeById, id)
      ) {
        const newlyPublicAlbums = await transaction
          .select({ id: albums.id })
          .from(albums)
          .where(
            and(
              eq(albums.organizationId, organizationId),
              inArray(albums.folderId, subtreeFolderIds),
              eq(albums.status, 'published'),
              eq(albums.visibility, 'public'),
              isNull(albums.deletedAt),
              isNull(albums.publicFirstPublishedAt),
            ),
          );
        for (const albumRow of newlyPublicAlbums) {
          await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId,
            albumId: albumRow.id,
            triggerSource: 'folder_visibility',
          });
        }
      }

      await transaction.insert(auditLogs).values({
        organizationId,
        adminUserId: admin.id,
        action: 'folder.update',
        targetType: 'folder',
        targetId: id,
        summary: {
          parentChanged: hasParentChange,
          previousParentId: current.parentId,
          nextParentId,
          visibility: updated.visibility,
        },
      });

      const needsEdgeSync =
        hasParentChange ||
        (input.visibility !== undefined &&
          input.visibility !== current.visibility) ||
        (input.watermarkEnabled !== undefined &&
          input.watermarkEnabled !== current.watermarkEnabled) ||
        (Object.hasOwn(input, 'coverMediaId') &&
          input.coverMediaId !== current.coverMediaId);

      const affectedMediaIds = needsEdgeSync
        ? await collectMediaIdsForContainers(transaction, organizationId, {
            folderIds: subtreeFolderIds,
            extraMediaIds: [current.coverMediaId, updated.coverMediaId],
          })
        : [];

      return {
        updated,
        depth: computeFolderDepth(tree.parentById, id),
        affectedMediaIds,
      };
    });

    if ('error' in result) {
      if (result.error === 'NOT_FOUND') {
        sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
        return;
      }
      if (result.error === 'PARENT_NOT_FOUND') {
        sendError(
          reply,
          404,
          'NOT_FOUND',
          'api.folders.parentNotFound',
          request.id,
        );
        return;
      }
      if (result.error === 'CYCLE') {
        sendError(
          reply,
          400,
          'FOLDER_CYCLE_DETECTED',
          'api.folders.cycleDetected',
          request.id,
        );
        return;
      }
      sendError(
        reply,
        400,
        'FOLDER_MAX_DEPTH_EXCEEDED',
        'api.folders.maxDepthExceeded',
        request.id,
      );
      return;
    }

    if (result.affectedMediaIds.length > 0) {
      await syncPublicEdgeMedia(request, organizationId, result.affectedMediaIds);
    }

    reply.send({
      data: {
        ...result.updated,
        depth: result.depth,
      },
    });
  });

  // 6. 软删除文件夹及其全部子文件夹和下属相册至回收站，并同步吊销私密分享链与 R2 公开前缀
  app.delete('/api/v1/admin/folders/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;

    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
      return;
    }

    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      organizationId,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);

    const outcome = await database.transaction(async (transaction) => {
      await acquireFolderTreeLock(transaction, organizationId);
      const activeFolders = await loadActiveOrgFolders(
        transaction,
        organizationId,
      );
      const tree = buildFolderTreeIndex(activeFolders);
      if (!tree.nodeById.has(id)) return null;

      const subtreeFolderIds = collectSubtreeFolderIds(tree.childrenById, id);
      const subtreeAlbums = await transaction
        .select({
          id: albums.id,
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
            eq(albums.organizationId, organizationId),
            inArray(albums.folderId, subtreeFolderIds),
            isNull(albums.deletedAt),
          ),
        )
        .for('update');

      const affectedMediaIds = await collectMediaIdsForContainers(
        transaction,
        organizationId,
        {
          folderIds: subtreeFolderIds,
          albumIds: subtreeAlbums.map((a) => a.id),
        },
      );

      await transaction
        .update(folders)
        .set({ deletedAt, updatedAt: deletedAt })
        .where(
          and(
            eq(folders.organizationId, organizationId),
            inArray(folders.id, subtreeFolderIds),
            isNull(folders.deletedAt),
          ),
        );

      for (const folderId of subtreeFolderIds) {
        const node = tree.nodeById.get(folderId)!;
        await createRecycleBinItem(transaction, {
          organizationId,
          resourceType: 'folder',
          resourceId: folderId,
          deletedAt,
          purgeAt,
          deletedBy: admin.id,
          originalState: {
            name: node.name,
            slug: node.slug,
            parentId: node.parentId,
            visibility: node.visibility,
            deletedWithRootFolderId: id,
          },
        });
      }

      await revokeFolderShareLinks(
        transaction,
        organizationId,
        admin.id,
        subtreeFolderIds,
        'folder_deleted',
      );

      if (subtreeAlbums.length > 0) {
        const subtreeAlbumIds = subtreeAlbums.map((a) => a.id);
        await transaction
          .update(albums)
          .set({ status: 'archived', deletedAt, updatedAt: deletedAt })
          .where(
            and(
              eq(albums.organizationId, organizationId),
              inArray(albums.id, subtreeAlbumIds),
              isNull(albums.deletedAt),
            ),
          );

        for (const albumRow of subtreeAlbums) {
          await scheduleAlbumExpiration(transaction, {
            albumId: albumRow.id,
            expiresAt: null,
            organizationId,
          });
          await revokeAlbumShareLinks(
            transaction,
            organizationId,
            admin.id,
            albumRow.id,
            'folder_deleted',
          );
          await createRecycleBinItem(transaction, {
            organizationId,
            resourceType: 'album',
            resourceId: albumRow.id,
            deletedAt,
            purgeAt,
            deletedBy: admin.id,
            originalState: {
              status: albumRow.status,
              title: albumRow.title,
              slug: albumRow.slug,
              visibility: albumRow.visibility,
              folderId: albumRow.folderId,
              deletedWithRootFolderId: id,
            },
          });
        }
      }

      await transaction.insert(auditLogs).values({
        organizationId,
        adminUserId: admin.id,
        action: 'folder.delete',
        targetType: 'folder',
        targetId: id,
        summary: {
          deletedFolderCount: subtreeFolderIds.length,
          deletedAlbumCount: subtreeAlbums.length,
          purgeAt,
          recycleBin: true,
        },
      });

      return {
        deletedFolderCount: subtreeFolderIds.length,
        deletedAlbumCount: subtreeAlbums.length,
        affectedMediaIds,
      };
    });

    if (!outcome) {
      sendError(reply, 404, 'NOT_FOUND', 'api.folders.notFound', request.id);
      return;
    }

    if (outcome.affectedMediaIds.length > 0) {
      await syncPublicEdgeMedia(request, organizationId, outcome.affectedMediaIds);
    }

    reply.send({
      data: {
        ok: true,
        id,
        deletedFolderCount: outcome.deletedFolderCount,
        deletedAlbumCount: outcome.deletedAlbumCount,
        purgeAt,
      },
    });
  });

  // 7. 根目录与文件夹层底部「批量编辑」：批量移动 / 批量软删除（含部分失败明细汇总）
  app.post('/api/v1/admin/directory/batch', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;

    const parsed = directoryBatchActionSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.directory.invalidBatch',
        request.id,
      );
      return;
    }
    const payload = parsed.data;

    if (payload.action === 'move') {
      const outcome = await database.transaction(async (transaction) => {
        await acquireFolderTreeLock(transaction, organizationId);
        const activeFolders = await loadActiveOrgFolders(
          transaction,
          organizationId,
        );
        const tree = buildFolderTreeIndex(activeFolders);

        const targetFolderId = payload.targetFolderId;
        if (targetFolderId !== null && !tree.nodeById.has(targetFolderId)) {
          return { error: 'TARGET_NOT_FOUND' as const };
        }

        const now = new Date();
        const succeeded: Array<{ kind: 'folder' | 'album'; id: string }> = [];
        const failed: Array<{
          kind: 'folder' | 'album';
          id: string;
          code: string;
        }> = [];
        const movedFolderSubtreeIds = new Set<string>();
        const movedAlbumIds: string[] = [];

        const folderItems = payload.items
          .filter((item) => item.kind === 'folder')
          .map((item) => ({
            ...item,
            currentDepth: tree.nodeById.has(item.id)
              ? computeFolderDepth(tree.parentById, item.id)
              : -1,
          }))
          // 由深到浅移动，保证同时选中父子文件夹一起移动时正确计算剩余子树高度
          .sort((a, b) => b.currentDepth - a.currentDepth);

        for (const item of folderItems) {
          if (!tree.nodeById.has(item.id)) {
            failed.push({ kind: 'folder', id: item.id, code: 'NOT_FOUND' });
            continue;
          }
          if (isDescendantOrSelf(tree.parentById, targetFolderId, item.id)) {
            failed.push({
              kind: 'folder',
              id: item.id,
              code: 'FOLDER_CYCLE_DETECTED',
            });
            continue;
          }
          const targetDepth = targetFolderId
            ? computeFolderDepth(tree.parentById, targetFolderId)
            : 0;
          const movingHeight = computeSubtreeHeight(tree.childrenById, item.id);
          if (targetDepth + movingHeight > FOLDER_MAX_DEPTH) {
            failed.push({
              kind: 'folder',
              id: item.id,
              code: 'FOLDER_MAX_DEPTH_EXCEEDED',
            });
            continue;
          }

          await transaction
            .update(folders)
            .set({ parentId: targetFolderId, updatedAt: now })
            .where(
              and(
                eq(folders.id, item.id),
                eq(folders.organizationId, organizationId),
                isNull(folders.deletedAt),
              ),
            );
          applyParentMoveInIndex(tree, item.id, targetFolderId);
          for (const subId of collectSubtreeFolderIds(
            tree.childrenById,
            item.id,
          )) {
            movedFolderSubtreeIds.add(subId);
          }
          succeeded.push({ kind: 'folder', id: item.id });
        }

        const requestedAlbumIds = payload.items
          .filter((item) => item.kind === 'album')
          .map((item) => item.id);
        if (requestedAlbumIds.length > 0) {
          const existingAlbums = await transaction
            .select({ id: albums.id })
            .from(albums)
            .where(
              and(
                eq(albums.organizationId, organizationId),
                inArray(albums.id, requestedAlbumIds),
                isNull(albums.deletedAt),
              ),
            );
          const existingAlbumSet = new Set(existingAlbums.map((row) => row.id));
          const validAlbumIds = requestedAlbumIds.filter((albumId) =>
            existingAlbumSet.has(albumId),
          );
          for (const albumId of requestedAlbumIds) {
            if (!existingAlbumSet.has(albumId)) {
              failed.push({ kind: 'album', id: albumId, code: 'NOT_FOUND' });
            }
          }
          if (validAlbumIds.length > 0) {
            await transaction
              .update(albums)
              .set({ folderId: targetFolderId, updatedAt: now })
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.id, validAlbumIds),
                  isNull(albums.deletedAt),
                ),
              );
            for (const albumId of validAlbumIds) {
              movedAlbumIds.push(albumId);
              succeeded.push({ kind: 'album', id: albumId });
            }
          }
        }

        const movedSubtreeFolderList = Array.from(movedFolderSubtreeIds);
        const subtreeAlbumsInMovedFolders =
          movedSubtreeFolderList.length > 0
            ? await transaction
                .select({ id: albums.id })
                .from(albums)
                .where(
                  and(
                    eq(albums.organizationId, organizationId),
                    inArray(albums.folderId, movedSubtreeFolderList),
                    isNull(albums.deletedAt),
                  ),
                )
            : [];
        const allAffectedAlbumIds = Array.from(
          new Set([
            ...movedAlbumIds,
            ...subtreeAlbumsInMovedFolders.map((row) => row.id),
          ]),
        );

        if (
          succeeded.length > 0 &&
          targetFolderId !== null &&
          hasHiddenAncestorOrSelf(tree.nodeById, targetFolderId)
        ) {
          if (movedSubtreeFolderList.length > 0) {
            await revokeFolderShareLinks(
              transaction,
              organizationId,
              admin.id,
              movedSubtreeFolderList,
              'moved_to_hidden_folder',
            );
          }
          if (allAffectedAlbumIds.length > 0) {
            await revokeAlbumsShareLinks(
              transaction,
              organizationId,
              admin.id,
              allAffectedAlbumIds,
              'moved_to_hidden_folder',
            );
          }
        } else if (
          succeeded.length > 0 &&
          (targetFolderId === null ||
            isFolderChainPublicInMemory(tree.nodeById, targetFolderId)) &&
          allAffectedAlbumIds.length > 0
        ) {
          const newlyPublicAlbums = await transaction
            .select({ id: albums.id })
            .from(albums)
            .where(
              and(
                eq(albums.organizationId, organizationId),
                inArray(albums.id, allAffectedAlbumIds),
                eq(albums.status, 'published'),
                eq(albums.visibility, 'public'),
                isNull(albums.deletedAt),
                isNull(albums.publicFirstPublishedAt),
              ),
            );
          for (const albumRow of newlyPublicAlbums) {
            await evaluateAndEnqueuePublicArrivals(transaction, {
              organizationId,
              albumId: albumRow.id,
              triggerSource: 'directory_batch_move',
            });
          }
        }

        const affectedMediaIds =
          succeeded.length > 0
            ? await collectMediaIdsForContainers(transaction, organizationId, {
                folderIds: movedSubtreeFolderList,
                albumIds: movedAlbumIds,
              })
            : [];

        if (succeeded.length > 0) {
          await transaction.insert(auditLogs).values({
            organizationId,
            adminUserId: admin.id,
            action: 'directory.batch_move',
            targetType: 'folder',
            targetId: targetFolderId ?? organizationId,
            summary: {
              targetFolderId,
              succeededCount: succeeded.length,
              failedCount: failed.length,
            },
          });
        }

        return {
          targetFolderId,
          succeeded,
          failed,
          affectedMediaIds,
        };
      });

      if ('error' in outcome) {
        sendError(
          reply,
          404,
          'NOT_FOUND',
          'api.folders.parentNotFound',
          request.id,
        );
        return;
      }

      if (outcome.affectedMediaIds.length > 0) {
        await syncPublicEdgeMedia(
          request,
          organizationId,
          outcome.affectedMediaIds,
        );
      }

      if (outcome.succeeded.length === 0 && outcome.failed.length > 0) {
        const distinctCodes = new Set(outcome.failed.map((f) => f.code));
        const soleCode =
          distinctCodes.size === 1 ? Array.from(distinctCodes)[0]! : 'BATCH_FAILED';
        const messageKey: ApiMessageKey =
          soleCode === 'FOLDER_CYCLE_DETECTED'
            ? 'api.folders.cycleDetected'
            : soleCode === 'FOLDER_MAX_DEPTH_EXCEEDED'
              ? 'api.folders.maxDepthExceeded'
              : 'api.directory.batchFailed';
        sendError(reply, 400, soleCode, messageKey, request.id, {
          failed: outcome.failed,
        });
        return;
      }

      reply.send({
        data: {
          action: 'move',
          targetFolderId: outcome.targetFolderId,
          succeeded: outcome.succeeded,
          failed: outcome.failed,
          succeededCount: outcome.succeeded.length,
          failedCount: outcome.failed.length,
        },
      });
      return;
    }

    // action === 'delete': 批量软删除文件夹（含完整子树）及相册进入回收站
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      organizationId,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);

    const outcome = await database.transaction(async (transaction) => {
      await acquireFolderTreeLock(transaction, organizationId);
      const activeFolders = await loadActiveOrgFolders(
        transaction,
        organizationId,
      );
      const tree = buildFolderTreeIndex(activeFolders);

      const succeeded: Array<{ kind: 'folder' | 'album'; id: string }> = [];
      const failed: Array<{
        kind: 'folder' | 'album';
        id: string;
        code: string;
      }> = [];

      const folderIdsToDelete = new Set<string>();
      for (const item of payload.items) {
        if (item.kind !== 'folder') continue;
        if (!tree.nodeById.has(item.id)) {
          failed.push({ kind: 'folder', id: item.id, code: 'NOT_FOUND' });
          continue;
        }
        succeeded.push({ kind: 'folder', id: item.id });
        for (const subId of collectSubtreeFolderIds(tree.childrenById, item.id)) {
          folderIdsToDelete.add(subId);
        }
      }

      const directAlbumIds = payload.items
        .filter((item) => item.kind === 'album')
        .map((item) => item.id);
      const folderIdArray = Array.from(folderIdsToDelete);

      const [directAlbumRows, subtreeAlbumRows] = await Promise.all([
        directAlbumIds.length > 0
          ? transaction
              .select({
                id: albums.id,
                status: albums.status,
                title: albums.title,
                slug: albums.slug,
                visibility: albums.visibility,
                folderId: albums.folderId,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.id, directAlbumIds),
                  isNull(albums.deletedAt),
                ),
              )
              .for('update')
          : Promise.resolve([]),
        folderIdArray.length > 0
          ? transaction
              .select({
                id: albums.id,
                status: albums.status,
                title: albums.title,
                slug: albums.slug,
                visibility: albums.visibility,
                folderId: albums.folderId,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.folderId, folderIdArray),
                  isNull(albums.deletedAt),
                ),
              )
              .for('update')
          : Promise.resolve([]),
      ]);

      const directAlbumMap = new Map(directAlbumRows.map((row) => [row.id, row]));
      for (const albumId of directAlbumIds) {
        if (directAlbumMap.has(albumId)) {
          succeeded.push({ kind: 'album', id: albumId });
        } else {
          failed.push({ kind: 'album', id: albumId, code: 'NOT_FOUND' });
        }
      }

      const uniqueAlbumsToDelete = new Map<
        string,
        (typeof directAlbumRows)[number]
      >();
      for (const row of directAlbumRows) uniqueAlbumsToDelete.set(row.id, row);
      for (const row of subtreeAlbumRows) uniqueAlbumsToDelete.set(row.id, row);
      const albumRowsToDelete = Array.from(uniqueAlbumsToDelete.values());
      const albumIdArray = albumRowsToDelete.map((row) => row.id);

      const affectedMediaIds =
        folderIdArray.length > 0 || albumIdArray.length > 0
          ? await collectMediaIdsForContainers(transaction, organizationId, {
              folderIds: folderIdArray,
              albumIds: albumIdArray,
            })
          : [];

      if (folderIdArray.length > 0) {
        await transaction
          .update(folders)
          .set({ deletedAt, updatedAt: deletedAt })
          .where(
            and(
              eq(folders.organizationId, organizationId),
              inArray(folders.id, folderIdArray),
              isNull(folders.deletedAt),
            ),
          );
        for (const folderId of folderIdArray) {
          const node = tree.nodeById.get(folderId)!;
          await createRecycleBinItem(transaction, {
            organizationId,
            resourceType: 'folder',
            resourceId: folderId,
            deletedAt,
            purgeAt,
            deletedBy: admin.id,
            originalState: {
              name: node.name,
              slug: node.slug,
              parentId: node.parentId,
              visibility: node.visibility,
              source: 'directory_batch',
            },
          });
        }
        await revokeFolderShareLinks(
          transaction,
          organizationId,
          admin.id,
          folderIdArray,
          'directory_batch_delete',
        );
      }

      if (albumIdArray.length > 0) {
        await transaction
          .update(albums)
          .set({ status: 'archived', deletedAt, updatedAt: deletedAt })
          .where(
            and(
              eq(albums.organizationId, organizationId),
              inArray(albums.id, albumIdArray),
              isNull(albums.deletedAt),
            ),
          );
        for (const albumRow of albumRowsToDelete) {
          await scheduleAlbumExpiration(transaction, {
            albumId: albumRow.id,
            expiresAt: null,
            organizationId,
          });
          await revokeAlbumShareLinks(
            transaction,
            organizationId,
            admin.id,
            albumRow.id,
            'directory_batch_delete',
          );
          await createRecycleBinItem(transaction, {
            organizationId,
            resourceType: 'album',
            resourceId: albumRow.id,
            deletedAt,
            purgeAt,
            deletedBy: admin.id,
            originalState: {
              status: albumRow.status,
              title: albumRow.title,
              slug: albumRow.slug,
              visibility: albumRow.visibility,
              folderId: albumRow.folderId,
              source: 'directory_batch',
            },
          });
        }
      }

      if (succeeded.length > 0) {
        await transaction.insert(auditLogs).values({
          organizationId,
          adminUserId: admin.id,
          action: 'directory.batch_delete',
          targetType: 'folder',
          targetId: organizationId,
          summary: {
            succeededCount: succeeded.length,
            failedCount: failed.length,
            deletedFolderCount: folderIdArray.length,
            deletedAlbumCount: albumIdArray.length,
            purgeAt,
          },
        });
      }

      return {
        succeeded,
        failed,
        deletedFolderCount: folderIdArray.length,
        deletedAlbumCount: albumIdArray.length,
        affectedMediaIds,
      };
    });

    if (outcome.affectedMediaIds.length > 0) {
      await syncPublicEdgeMedia(request, organizationId, outcome.affectedMediaIds);
    }

    if (outcome.succeeded.length === 0 && outcome.failed.length > 0) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.directory.batchFailed',
        request.id,
        { failed: outcome.failed },
      );
      return;
    }

    reply.send({
      data: {
        action: 'delete',
        succeeded: outcome.succeeded,
        failed: outcome.failed,
        succeededCount: outcome.succeeded.length,
        failedCount: outcome.failed.length,
        deletedFolderCount: outcome.deletedFolderCount,
        deletedAlbumCount: outcome.deletedAlbumCount,
        purgeAt,
      },
    });
  });
}
