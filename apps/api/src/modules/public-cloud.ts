import { publicDirectoryQuerySchema } from '@album-cloud/contracts';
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
  albumItems,
  albums,
  folders,
  media,
  storeSettings,
} from '../db/schema.js';
import { sendLocalizedError } from '../i18n/index.js';
import type { Database } from '../infra/database.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import {
  albumFolderChainIsPublicSql,
  albumFolderChainNotHiddenOrDeletedSql,
  albumNotExpired,
  albumOrFolderChainHasWatermarkSql,
  folderChainIsPublicSql,
  folderChainNotHiddenOrDeletedSql,
} from './album-lifecycle.js';
import {
  buildFolderBreadcrumbs,
  buildFolderTreeIndex,
  loadActiveOrgFolders,
} from './folders.js';
import {
  mediaUrl,
  renderWatermarkedMediaOrFailClosed,
  sanitizeArchiveEntryName,
} from './media.js';
import {
  hasPrivateAlbumAccess,
  hasPrivateFolderAccess,
  loadFolderAncestorIds,
} from './private-album-shares.js';
import {
  canonicalPublicOrganizationId,
  resolvePublicOrganizationState,
} from './public-organization.js';
import { isFeatureEnabled, sanitizeStoredSettingValue } from './settings.js';
import { parseUuidParam } from './validation-helpers.js';

const DIRECTORY_ITEM_LIMIT = 200;

function mediaCover(mediaId: string | null | undefined) {
  return mediaId
    ? {
        id: mediaId,
        thumbnail: mediaUrl(mediaId, 'thumbnail'),
        medium: mediaUrl(mediaId, 'medium'),
      }
    : null;
}

/** 构造 RFC 5987 兼容的 attachment Content-Disposition，防止响应头注入。 */
export function buildAttachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^A-Za-z0-9._-]+/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** v2 访客端公开目录浏览与受控下载路由（免登录，严禁泄露草稿/隐藏/回收站内容）。 */
export function registerPublicCloudRoutes(
  app: FastifyInstance,
  options: {
    database: Database;
    mediaRoot: string;
    storage?: StorageAdapter;
  },
): void {
  const { database } = options;
  const storage: StorageAdapter =
    options.storage ?? new LocalStorageAdapter(options.mediaRoot);

  app.get('/api/v1/public/store', async (_request, reply) => {
    const storePublicKeys = new Set([
      'storeName',
      'logoUrl',
      'storeDescription',
      'contactPhone',
      'contactQrMediaId',
      'socialLinks',
      'locale',
      'timeZone',
      'sharePosterTemplate',
      'storeQrTemplate',
      'sharePosterSubtitle',
      'sharePosterFooterText',
      'featureFlags',
    ]);
    const { organizationId, hasPublicCatalog } =
      await resolvePublicOrganizationState(database);
    const rows = organizationId
      ? await database
          .select()
          .from(storeSettings)
          .where(eq(storeSettings.organizationId, organizationId))
      : [];
    const data: Record<string, unknown> = {};
    for (const row of rows) {
      if (!storePublicKeys.has(row.key)) continue;
      if (
        !hasPublicCatalog &&
        (row.key === 'storeName' ||
          row.key === 'logoUrl' ||
          row.key === 'sharePosterSubtitle' ||
          row.key === 'sharePosterFooterText')
      ) {
        continue;
      }
      const sanitized = sanitizeStoredSettingValue(row.key, row.value);
      if (sanitized !== undefined) {
        data[row.key] = sanitized;
      }
    }
    const contactQrMediaId =
      typeof data.contactQrMediaId === 'string' ? data.contactQrMediaId : null;
    reply.send({
      data: {
        ...data,
        contactQrUrl: contactQrMediaId
          ? mediaUrl(contactQrMediaId, 'medium')
          : null,
        hasPublicCatalog,
      },
    });
  });

  app.get('/api/v1/public/directory', async (request, reply) => {
    const query = publicDirectoryQuerySchema.safeParse(request.query ?? {});
    if (!query.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.directory.invalidQuery',
        requestId: request.id,
      });
      return;
    }
    const organizationId = await canonicalPublicOrganizationId(database);
    if (!organizationId) {
      reply.send({
        data: {
          folder: null,
          breadcrumbs: [],
          folders: [],
          albums: [],
          privateAccess: false,
        },
      });
      return;
    }

    const slug = query.data.folderSlug;
    const isRoot = !slug || slug === 'root';
    let current: typeof folders.$inferSelect | null = null;
    let privateAccess = false;
    if (!isRoot) {
      const [row] = await database
        .select({
          folder: folders,
          chainPublic: sql<boolean>`${folderChainIsPublicSql(folders.id)}`,
        })
        .from(folders)
        .where(
          and(
            eq(folders.slug, slug),
            eq(folders.organizationId, organizationId),
            isNull(folders.deletedAt),
            inArray(folders.visibility, ['public', 'private']),
            folderChainNotHiddenOrDeletedSql(folders.id),
          ),
        )
        .limit(1);
      const open = Boolean(
        row && row.folder.visibility === 'public' && row.chainPublic,
      );
      if (
        !row ||
        (!open && !(await hasPrivateFolderAccess(database, request, row.folder.id)))
      ) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.directory.folderNotFound',
          requestId: request.id,
        });
        return;
      }
      current = row.folder;
      privateAccess = !open;
    }

    const childVisibilities = privateAccess
      ? (['public', 'private'] as const)
      : (['public'] as const);
    const [childFolders, childAlbums] = await Promise.all([
      database
        .select({
          folder: folders,
          chainPublic: sql<boolean>`${folderChainIsPublicSql(folders.id)}`,
        })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, organizationId),
            current ? eq(folders.parentId, current.id) : isNull(folders.parentId),
            isNull(folders.deletedAt),
            inArray(folders.visibility, [...childVisibilities]),
          ),
        )
        .orderBy(
          desc(folders.isPinned),
          asc(folders.sortOrder),
          desc(folders.updatedAt),
          asc(folders.id),
        )
        .limit(DIRECTORY_ITEM_LIMIT),
      database
        .select()
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, organizationId),
            current ? eq(albums.folderId, current.id) : isNull(albums.folderId),
            eq(albums.status, 'published'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            inArray(albums.visibility, [...childVisibilities]),
            albumFolderChainNotHiddenOrDeletedSql(),
          ),
        )
        .orderBy(
          desc(albums.isPinned),
          asc(albums.sortOrder),
          desc(albums.updatedAt),
          asc(albums.id),
        )
        .limit(DIRECTORY_ITEM_LIMIT),
    ]);

    const folderIds = childFolders.map((row) => row.folder.id);
    const albumIds = childAlbums.map((album) => album.id);
    const [subfolderCounts, folderAlbumCounts, photoCounts, firstItems] =
      await Promise.all([
        folderIds.length
          ? database
              .select({
                parentId: folders.parentId,
                count: sql<number>`count(*)::int`,
              })
              .from(folders)
              .where(
                and(
                  eq(folders.organizationId, organizationId),
                  inArray(folders.parentId, folderIds),
                  isNull(folders.deletedAt),
                  inArray(folders.visibility, [...childVisibilities]),
                ),
              )
              .groupBy(folders.parentId)
          : Promise.resolve([]),
        folderIds.length
          ? database
              .select({
                folderId: albums.folderId,
                count: sql<number>`count(*)::int`,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.folderId, folderIds),
                  eq(albums.status, 'published'),
                  albumNotExpired(),
                  isNull(albums.deletedAt),
                  inArray(albums.visibility, [...childVisibilities]),
                ),
              )
              .groupBy(albums.folderId)
          : Promise.resolve([]),
        albumIds.length
          ? database
              .select({
                albumId: albumItems.albumId,
                count: sql<number>`count(*)::int`,
              })
              .from(albumItems)
              .innerJoin(media, eq(albumItems.mediaId, media.id))
              .where(
                and(
                  inArray(albumItems.albumId, albumIds),
                  eq(media.processingStatus, 'ready'),
                  eq(media.publicationStatus, 'published'),
                  isNull(media.deletedAt),
                ),
              )
              .groupBy(albumItems.albumId)
          : Promise.resolve([]),
        albumIds.length
          ? database
              .selectDistinctOn([albumItems.albumId], {
                albumId: albumItems.albumId,
                mediaId: albumItems.mediaId,
              })
              .from(albumItems)
              .innerJoin(media, eq(albumItems.mediaId, media.id))
              .where(
                and(
                  inArray(albumItems.albumId, albumIds),
                  eq(media.processingStatus, 'ready'),
                  eq(media.publicationStatus, 'published'),
                  isNull(media.deletedAt),
                ),
              )
              .orderBy(albumItems.albumId, asc(albumItems.sortOrder))
          : Promise.resolve([]),
      ]);
    const subfolderCountByFolder = new Map(
      subfolderCounts
        .filter((row): row is { parentId: string; count: number } => Boolean(row.parentId))
        .map((row) => [row.parentId, Number(row.count)]),
    );
    const albumCountByFolder = new Map(
      folderAlbumCounts
        .filter((row): row is { folderId: string; count: number } => Boolean(row.folderId))
        .map((row) => [row.folderId, Number(row.count)]),
    );
    const countByAlbum = new Map(
      photoCounts.map((row) => [row.albumId, Number(row.count)]),
    );
    const firstByAlbum = new Map(
      firstItems.map((row) => [row.albumId, row.mediaId]),
    );

    // 仅校验封面媒资为已发布且就绪；失效封面回退为相册首张照片
    const coverIds = Array.from(
      new Set(
        [
          ...childAlbums.map((album) => album.coverMediaId),
          ...childFolders
            .filter((row) => row.chainPublic)
            .map((row) => row.folder.coverMediaId),
        ].filter((value): value is string => Boolean(value)),
      ),
    );
    const validCoverRows = coverIds.length
      ? await database
          .select({ id: media.id })
          .from(media)
          .where(
            and(
              inArray(media.id, coverIds),
              eq(media.organizationId, organizationId),
              eq(media.processingStatus, 'ready'),
              eq(media.publicationStatus, 'published'),
              isNull(media.deletedAt),
            ),
          )
      : [];
    const validCovers = new Set(validCoverRows.map((row) => row.id));

    let breadcrumbs: Array<{ id: string; slug: string; name: unknown }> = [];
    if (current) {
      if (privateAccess) {
        breadcrumbs = [
          { id: current.id, slug: current.slug, name: current.name },
        ];
      } else {
        const activeFolders = await loadActiveOrgFolders(database, organizationId);
        breadcrumbs = buildFolderBreadcrumbs(
          buildFolderTreeIndex(activeFolders).nodeById,
          current.id,
        );
      }
    }

    reply.send({
      data: {
        folder: current
          ? {
              slug: current.slug,
              name: current.name,
              allowShare: current.allowShare,
              showContactButton: current.showContactButton,
            }
          : null,
        breadcrumbs,
        privateAccess,
        folders: childFolders.map(({ folder, chainPublic }) => {
          const canExposeCounts = chainPublic || privateAccess;
          return {
            slug: folder.slug,
            name: folder.name,
            isPinned: folder.isPinned,
            privateShare: !(folder.visibility === 'public' && chainPublic),
            subfolderCount: canExposeCounts
              ? (subfolderCountByFolder.get(folder.id) ?? 0)
              : 0,
            albumCount: canExposeCounts
              ? (albumCountByFolder.get(folder.id) ?? 0)
              : 0,
            cover:
              chainPublic &&
              folder.coverMediaId &&
              validCovers.has(folder.coverMediaId)
                ? mediaCover(folder.coverMediaId)
                : null,
            createdAt: folder.createdAt.toISOString(),
            updatedAt: folder.updatedAt.toISOString(),
          };
        }),
        albums: childAlbums.map((album) => {
          const coverId =
            album.coverMediaId && validCovers.has(album.coverMediaId)
              ? album.coverMediaId
              : (firstByAlbum.get(album.id) ?? null);
          return {
            slug: album.slug,
            title: album.title,
            isPinned: album.isPinned,
            privateShare: album.visibility !== 'public' || privateAccess,
            photoCount: countByAlbum.get(album.id) ?? 0,
            cover: mediaCover(coverId),
            createdAt: album.createdAt.toISOString(),
            updatedAt: album.updatedAt.toISOString(),
          };
        }),
      },
    });
  });

  app.get('/api/v1/public/tree', async (_request, reply) => {
    const organizationId = await canonicalPublicOrganizationId(database);
    if (!organizationId) {
      reply.send({ data: { folders: [], albums: [] } });
      return;
    }

    const [publicFolderRows, publicAlbumRows, rootAlbumCountRows] = await Promise.all([
      database
        .select({
          id: folders.id,
          parentId: folders.parentId,
          slug: folders.slug,
          name: folders.name,
          isPinned: folders.isPinned,
          sortOrder: folders.sortOrder,
          createdAt: folders.createdAt,
          updatedAt: folders.updatedAt,
        })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, organizationId),
            isNull(folders.deletedAt),
            eq(folders.visibility, 'public'),
            sql`${folderChainIsPublicSql(folders.id)}`,
          ),
        )
        .orderBy(
          desc(folders.isPinned),
          asc(folders.sortOrder),
          desc(folders.updatedAt),
          asc(folders.id),
        )
        .limit(DIRECTORY_ITEM_LIMIT),
      database
        .select()
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, organizationId),
            eq(albums.status, 'published'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            eq(albums.visibility, 'public'),
            albumFolderChainIsPublicSql(),
          ),
        )
        .orderBy(
          desc(albums.isPinned),
          asc(albums.sortOrder),
          desc(albums.updatedAt),
          asc(albums.id),
        )
        .limit(DIRECTORY_ITEM_LIMIT),
      database
        .select({ count: sql<number>`count(*)::int` })
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, organizationId),
            isNull(albums.folderId),
            eq(albums.status, 'published'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            eq(albums.visibility, 'public'),
          ),
        ),
    ]);
    const rootAlbumCount = Number(rootAlbumCountRows[0]?.count ?? 0);

    const folderById = new Map(publicFolderRows.map((row) => [row.id, row]));
    const depthMemo = new Map<string, number>();
    const resolveDepth = (id: string, visiting = new Set<string>()): number => {
      const cached = depthMemo.get(id);
      if (cached !== undefined) return cached;
      if (visiting.has(id)) return 1;
      const node = folderById.get(id);
      if (!node || !node.parentId || !folderById.has(node.parentId)) {
        depthMemo.set(id, 1);
        return 1;
      }
      visiting.add(id);
      const depth = resolveDepth(node.parentId, visiting) + 1;
      visiting.delete(id);
      depthMemo.set(id, depth);
      return depth;
    };

    // 按父子拓扑先序排列文件夹，保证前端缩进渲染严格还原层级
    const childrenByParent = new Map<string | null, typeof publicFolderRows>();
    for (const row of publicFolderRows) {
      const key =
        row.parentId && folderById.has(row.parentId) ? row.parentId : null;
      const list = childrenByParent.get(key) ?? [];
      list.push(row);
      childrenByParent.set(key, list);
    }
    // 统计公开目录树中各文件夹直属公开相册数量（复用已拉取的 publicAlbumRows，零额外查询）
    const treeAlbumCountByFolderId = new Map<string, number>();
    for (const album of publicAlbumRows) {
      if (!album.folderId || !folderById.has(album.folderId)) continue;
      treeAlbumCountByFolderId.set(
        album.folderId,
        (treeAlbumCountByFolderId.get(album.folderId) ?? 0) + 1,
      );
    }

    const orderedFolders: Array<{
      slug: string;
      parentSlug: string | null;
      name: unknown;
      depth: number;
      isPinned: boolean;
      subfolderCount: number;
      albumCount: number;
      createdAt: string;
      updatedAt: string;
    }> = [];
    const visit = (parentId: string | null) => {
      for (const node of childrenByParent.get(parentId) ?? []) {
        orderedFolders.push({
          slug: node.slug,
          parentSlug:
            node.parentId && folderById.has(node.parentId)
              ? (folderById.get(node.parentId)?.slug ?? null)
              : null,
          name: node.name,
          depth: resolveDepth(node.id),
          isPinned: node.isPinned,
          subfolderCount: childrenByParent.get(node.id)?.length ?? 0,
          albumCount: treeAlbumCountByFolderId.get(node.id) ?? 0,
          createdAt: node.createdAt.toISOString(),
          updatedAt: node.updatedAt.toISOString(),
        });
        visit(node.id);
      }
    };
    visit(null);

    const albumIds = publicAlbumRows.map((album) => album.id);
    const [photoCounts, firstItems] = albumIds.length
      ? await Promise.all([
          database
            .select({
              albumId: albumItems.albumId,
              count: sql<number>`count(*)::int`,
            })
            .from(albumItems)
            .innerJoin(media, eq(albumItems.mediaId, media.id))
            .where(
              and(
                inArray(albumItems.albumId, albumIds),
                eq(media.processingStatus, 'ready'),
                eq(media.publicationStatus, 'published'),
                isNull(media.deletedAt),
              ),
            )
            .groupBy(albumItems.albumId),
          database
            .selectDistinctOn([albumItems.albumId], {
              albumId: albumItems.albumId,
              mediaId: albumItems.mediaId,
            })
            .from(albumItems)
            .innerJoin(media, eq(albumItems.mediaId, media.id))
            .where(
              and(
                inArray(albumItems.albumId, albumIds),
                eq(media.processingStatus, 'ready'),
                eq(media.publicationStatus, 'published'),
                isNull(media.deletedAt),
              ),
            )
            .orderBy(albumItems.albumId, asc(albumItems.sortOrder)),
        ])
      : [[], []];
    const countByAlbum = new Map(
      photoCounts.map((row) => [row.albumId, Number(row.count)]),
    );
    const firstByAlbum = new Map(
      firstItems.map((row) => [row.albumId, row.mediaId]),
    );
    const coverIds = Array.from(
      new Set(
        publicAlbumRows
          .map((album) => album.coverMediaId)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const validCoverRows = coverIds.length
      ? await database
          .select({ id: media.id })
          .from(media)
          .where(
            and(
              inArray(media.id, coverIds),
              eq(media.organizationId, organizationId),
              eq(media.processingStatus, 'ready'),
              eq(media.publicationStatus, 'published'),
              isNull(media.deletedAt),
            ),
          )
      : [];
    const validCovers = new Set(validCoverRows.map((row) => row.id));

    reply.send({
      data: {
        rootAlbumCount,
        folders: orderedFolders,
        albums: publicAlbumRows.map((album) => {
          const coverId =
            album.coverMediaId && validCovers.has(album.coverMediaId)
              ? album.coverMediaId
              : (firstByAlbum.get(album.id) ?? null);
          return {
            slug: album.slug,
            folderSlug:
              album.folderId && folderById.has(album.folderId)
                ? (folderById.get(album.folderId)?.slug ?? null)
                : null,
            title: album.title,
            isPinned: album.isPinned,
            photoCount: countByAlbum.get(album.id) ?? 0,
            cover: mediaCover(coverId),
            createdAt: album.createdAt.toISOString(),
            updatedAt: album.updatedAt.toISOString(),
          };
        }),
      },
    });
  });

  app.get('/api/v1/public/media/:id/download', async (request, reply) => {
    if (
      !enforceRequestRate(request, reply, 'public-media-download', 30, 60_000)
    ) {
      return;
    }
    const id = parseUuidParam((request.params as { id?: string }).id);
    const notFound = () =>
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.media.notFound',
        requestId: request.id,
      });
    const forbidden = () =>
      sendLocalizedError(reply, {
        status: 403,
        code: 'FORBIDDEN',
        messageKey: 'api.media.downloadForbidden',
        requestId: request.id,
      });
    const organizationId = await canonicalPublicOrganizationId(database);
    if (!id || !organizationId) {
      notFound();
      return;
    }
    const [record] = await database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, id),
          eq(media.organizationId, organizationId),
          eq(media.publicationStatus, 'published'),
          eq(media.processingStatus, 'ready'),
          isNull(media.deletedAt),
        ),
      )
      .limit(1);
    if (!record) {
      notFound();
      return;
    }

    const containing = await database
      .select({
        album: albums,
        chainPublic: sql<boolean>`${albumFolderChainIsPublicSql()}`,
        watermarkRequired: sql<boolean>`${albumOrFolderChainHasWatermarkSql()}`,
      })
      .from(albumItems)
      .innerJoin(albums, eq(albumItems.albumId, albums.id))
      .where(
        and(
          eq(albumItems.mediaId, id),
          eq(albums.organizationId, organizationId),
          eq(albums.status, 'published'),
          albumNotExpired(),
          isNull(albums.deletedAt),
          inArray(albums.visibility, ['public', 'private']),
          albumFolderChainNotHiddenOrDeletedSql(),
        ),
      );

    let visible = false;
    let permitting: typeof albums.$inferSelect | null = null;
    let watermarkRequired = false;
    for (const row of containing) {
      const open = row.album.visibility === 'public' && row.chainPublic;
      if (open) {
        visible = true;
        if (row.watermarkRequired) watermarkRequired = true;
        if (row.album.allowDownload && !permitting) {
          permitting = row.album;
        }
      } else if (await hasPrivateAlbumAccess(database, request, row.album.id)) {
        // 私密分享会话仅可浏览，不授予原图下载
        visible = true;
      }
    }
    if (!visible) {
      notFound();
      return;
    }
    if (
      !permitting ||
      !(await isFeatureEnabled(database, organizationId, 'downloads'))
    ) {
      forbidden();
      return;
    }
    // 任一祖先文件夹禁止下载则整体禁止
    if (permitting.folderId) {
      const ancestorIds = await loadFolderAncestorIds(database, permitting.folderId);
      const [blocked] = await database
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            inArray(folders.id, ancestorIds),
            eq(folders.allowDownload, false),
          ),
        )
        .limit(1);
      if (blocked) {
        forbidden();
        return;
      }
    }

    const fileName = sanitizeArchiveEntryName(
      record.originalName,
      record.id,
      record.storageKey,
      new Set<string>(),
    );

    // 开启水印的图片（相册或任一祖先文件夹开启）：内存渲染带水印衍生下载图，私有桶内原图保持干净
    if ((permitting.watermarkEnabled || watermarkRequired) && record.kind === 'image') {
      const rendered = await renderWatermarkedMediaOrFailClosed({
        database,
        organizationId,
        storage,
        storageKey: record.storageKey,
        reply,
        requestId: request.id,
      });
      if (!rendered) {
        return;
      }
      const stem = fileName.replace(/\.[^.]+$/, '');
      reply
        .header('content-type', rendered.contentType)
        .header(
          'content-disposition',
          buildAttachmentDisposition(`${stem}${rendered.extension}`),
        )
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(rendered.data);
      return;
    }

    reply
      .header('content-type', record.mimeType)
      .header('content-disposition', buildAttachmentDisposition(fileName))
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(storage.openRead(record.storageKey));
  });
}
