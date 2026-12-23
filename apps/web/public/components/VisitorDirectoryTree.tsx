import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { APP_ROUTES, appPaths } from '@album-cloud/contracts';
import {
  CloudDirectoryTree,
  type CloudTreeAlbumNode,
  type CloudTreeFolderNode,
} from '@/components/cloud-directory-tree.js';
import { formatFolderCounts, isRecentUpload } from '@/components/cloud-media-grid.js';
import { useI18n } from '@/design-system.js';
import {
  publicApiGateway,
  type PublicDirectoryTreeResponse,
} from '@/lib/public-api-gateway.js';
import {
  writeVisitorViewMode,
  type VisitorViewMode,
} from '@/lib/visitor-cloud-storage.js';
import { PublicMobileLoadingState } from '../pages/shared.js';

export interface VisitorDirectoryTreeProps {
  currentFolderSlug?: string | null;
  currentAlbumSlug?: string | null;
  onViewModeChange?: (mode: VisitorViewMode) => void;
}

/**
 * 访客端公开目录树视图（复用公共 CloudDirectoryTree，点击具体目录直接切至该目录中图视图）。
 */
export function VisitorDirectoryTree({
  currentFolderSlug = null,
  currentAlbumSlug = null,
  onViewModeChange,
}: VisitorDirectoryTreeProps) {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [tree, setTree] = useState<PublicDirectoryTreeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void publicApiGateway
      .getDirectoryTree({ signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setTree(res);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTree({ folders: [], albums: [] });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const folderNodes = useMemo<CloudTreeFolderNode[]>(
    () =>
      (tree?.folders ?? []).map((folder) => ({
        id: folder.slug,
        parentId: folder.parentSlug,
        name: folder.name,
        depth: folder.depth,
        isPinned: folder.isPinned,
        isNew: isRecentUpload(folder.updatedAt ?? folder.createdAt),
        metaLabel: formatFolderCounts(folder, t) || undefined,
        isCurrent: folder.slug === currentFolderSlug,
        testId: `public-tree-folder-${folder.slug}`,
      })),
    [currentFolderSlug, t, tree?.folders],
  );

  const albumNodes = useMemo<CloudTreeAlbumNode[]>(
    () =>
      (tree?.albums ?? []).map((album) => ({
        id: album.slug,
        title: album.title,
        coverUrl: album.cover?.thumbnail ?? null,
        isPinned: album.isPinned,
        isNew: isRecentUpload(album.updatedAt ?? album.createdAt),
        metaLabel: t('public.cloud.photoCountShort', { count: album.photoCount }),
        isCurrent: album.slug === currentAlbumSlug,
        testId: `public-tree-album-${album.slug}`,
      })),
    [currentAlbumSlug, t, tree?.albums],
  );

  const rootMetaLabel = useMemo(() => {
    const rootAlbums =
      typeof tree?.rootAlbumCount === 'number'
        ? tree.rootAlbumCount
        : (tree?.albums ?? []).filter((album) => !album.folderSlug).length;
    return formatFolderCounts({ albumCount: rootAlbums }, t) || undefined;
  }, [t, tree?.albums, tree?.rootAlbumCount]);

  const openFolderInMediumView = (folderSlug: string | null) => {
    writeVisitorViewMode('medium');
    onViewModeChange?.('medium');
    navigate(folderSlug ? appPaths.folder(folderSlug) : APP_ROUTES.home);
  };

  if (loading) {
    return <PublicMobileLoadingState label={t('common.loading')} variant="album" />;
  }

  return (
    <CloudDirectoryTree
      albums={albumNodes}
      albumsHeading={t('public.cloud.treeAlbumsHeading')}
      emptyTitle={t('public.cloud.directoryEmpty')}
      folders={folderNodes}
      foldersHeading={t('public.cloud.treeFoldersHeading')}
      newBadgeLabel={t('cloud.newBadge')}
      rootNode={{
        label: t('nav.rootDirectory'),
        isCurrent: !currentFolderSlug && !currentAlbumSlug,
        metaLabel: rootMetaLabel,
        testId: 'public-tree-root',
        onSelect: () => openFolderInMediumView(null),
      }}
      testId="public-directory-tree"
      onSelectAlbum={(album) => navigate(appPaths.album(album.id))}
      onSelectFolder={(folder) => openFolderInMediumView(folder.id)}
    />
  );
}
