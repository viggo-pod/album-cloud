import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CheckSquare,
  CornerUpLeft,
  Download,
  Home, MoreHorizontal, Share2 } from 'lucide-react';
import { APP_ROUTES, appPaths } from '@album-cloud/contracts';
import {
  CloudBatchBar,
  type CloudBatchAction,
} from '@/components/cloud-batch-bar.js';
import { CloudErrorState } from '@/components/cloud-error-state.js';
import sharedStyles from '@/components/cloud-shared.module.css';
import {
  CloudPhotoGrid,
  isRecentUpload,
  type CloudPhotoDateGroup,
  type CloudPhotoItem,
} from '@/components/cloud-media-grid.js';
import {
  CloudShareDrawer,
  type CloudShareTarget,
} from '@/components/cloud-share-drawer.js';
import { ContactMerchantDrawer } from '@/components/contact-merchant-drawer.js';
import { MobileInlineEmpty } from '@/components/mobile-inline-empty.js';
import {
  useTopBarHierarchy,
  type TopBarBreadcrumbItem,
} from '@/components/mobile-top-bar.js';
import { Button } from '@/components/ui/button.js';
import { useI18n, usePublicSettings } from '@/design-system.js';
import { showToast } from '@/components/ui/toast.js';
import { resolveApiErrorMessage } from '@/lib/api-client.js';
import { triggerBlobDownload } from '@/lib/file-sharing.js';
import {
  publicApiGateway,
  type PublicCloudAlbumDetail,
  type PublicStoreProfile,
} from '@/lib/public-api-gateway.js';
import {
  resolveInitialVisitorViewMode,
  writeVisitorViewMode,
  type VisitorViewMode,
} from '@/lib/visitor-cloud-storage.js';
import { useBatchSelection } from '@/state/useBatchSelection.js';
import { PublicPhotoViewer } from '../components/PublicPhotoViewer.js';
import { VisitorDirectoryTree } from '../components/VisitorDirectoryTree.js';
import { VisitorMoreDrawer } from '../components/VisitorMoreDrawer.js';
import { VisitorViewModeSwitcher } from '../components/VisitorViewModeSwitcher.js';
import { PublicMobileLoadingState } from './shared.js';
import styles from './PublicCloudPages.module.css';

/**
 * 访客端公开相册照片列表页（F2-012）：
 * 对照 user-small-picture.jpg / user-middle-picture.jpg 布局：
 * - 顶部栏：返回箭头 + 相册标题 + 「共 N 张照片」副标题 + 右侧「更多」胶囊（含订阅提醒/我的收藏/浏览历史/联系商家）
 * - 主体：按日期分组的纯图网格（小图 3 列 / 中图 2 列），点击照片进入图片详情大图页
 * - 底栏：左下角「小图/中图」瞬时切换钮 + 右侧「分享」主按钮，彻底移除「关注」按钮
 */
function resolveMasonryColumnCount(viewMode: VisitorViewMode, viewportWidth: number): number {
  const isCompact = viewMode === 'medium';
  if (viewportWidth >= 1200) {
    return isCompact ? 5 : 4;
  }
  if (viewportWidth >= 768) {
    return isCompact ? 4 : 3;
  }
  return isCompact ? 3 : 2;
}

export default function PublicAlbumCloudPage() {
  const { slug } = useParams<{ slug: string }>();
  const albumSlug = slug?.trim() || '';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const photoParam = searchParams.get('photo')?.trim() || null;
  const { t, timeZone } = useI18n();
  const { storeName, storeLogoUrl } = usePublicSettings();
  const { setHierarchy } = useTopBarHierarchy();

  const [album, setAlbum] = useState<PublicCloudAlbumDetail | null>(null);
  const [storeProfile, setStoreProfile] = useState<PublicStoreProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<VisitorViewMode>(() =>
    resolveInitialVisitorViewMode(null),
  );
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [moreOpen, setMoreOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<CloudShareTarget | null>(null);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 390,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const loadAlbum = useCallback(
    async (signal?: AbortSignal) => {
      if (!albumSlug) {
        setLoading(false);
        setError(t('public.cloud.albumNotFound'));
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [albumRes, storeRes] = await Promise.all([
          publicApiGateway.getAlbumDetail(albumSlug, { tz: timeZone }, { signal }),
          publicApiGateway.getStoreProfile({ signal }).catch(() => null),
        ]);
        if (signal?.aborted) return;
        setAlbum(albumRes);
        setViewMode(resolveInitialVisitorViewMode(albumRes.defaultGridDensity));
        setSortOrder(albumRes.photoSortOrder === 'asc' ? 'asc' : 'desc');
        if (storeRes) setStoreProfile(storeRes);
      } catch (err) {
        if (signal?.aborted) return;
        setError(resolveApiErrorMessage(err, t('public.cloud.albumLoadFailed')));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [albumSlug, t, timeZone],
  );

  const allPhotoIds = useMemo(
    () => (album?.dateGroups ?? []).flatMap((group) => group.items.map((item) => item.mediaId)),
    [album?.dateGroups],
  );
  const {
    batchMode,
    setBatchMode,
    selectedIds,
    toggleItem,
    toggleSelectAll: handleToggleSelectAll,
    exitBatchMode,
  } = useBatchSelection(allPhotoIds);

  useEffect(() => {
    exitBatchMode();
  }, [albumSlug, exitBatchMode]);

  useEffect(() => {
    const controller = new AbortController();
    void loadAlbum(controller.signal);
    return () => controller.abort();
  }, [loadAlbum]);

  const effectiveStoreName =
    storeProfile?.storeName?.trim() || storeName.trim() || t('nav.rootDirectory');
  const effectiveLogoUrl = storeProfile?.logoUrl ?? storeLogoUrl ?? null;

  const parentRoute = useMemo(() => {
    if (album?.breadcrumbs && album.breadcrumbs.length > 0) {
      const parentFolder = album.breadcrumbs[album.breadcrumbs.length - 1];
      if (parentFolder) {
        return appPaths.folder(parentFolder.slug);
      }
    }
    return APP_ROUTES.home;
  }, [album?.breadcrumbs]);

  const handleBackUp = useCallback(() => {
    navigate(parentRoute);
  }, [navigate, parentRoute]);

  useEffect(() => {
    const crumbs: TopBarBreadcrumbItem[] = [
      { id: 'root', label: effectiveStoreName, to: APP_ROUTES.home },
    ];
    if (album?.breadcrumbs?.length) {
      album.breadcrumbs.forEach((crumb) => {
        crumbs.push({
          id: crumb.id,
          label: crumb.name,
          to: appPaths.folder(crumb.slug),
        });
      });
    }
    crumbs.push({
      id: album?.id ?? albumSlug,
      label: album?.title || t('nav.albumDetails'),
    });

    setHierarchy({
      breadcrumbs: crumbs,
      onBack: handleBackUp,
      isPageHeading: false,
    });
  }, [
    album?.breadcrumbs,
    album?.id,
    album?.title,
    albumSlug,
    effectiveStoreName,
    handleBackUp,
    setHierarchy,
    t,
  ]);

  const columns = resolveMasonryColumnCount(viewMode, viewportWidth);
  const preferMediumThumb = columns <= 2;

  const photoGroups = useMemo<CloudPhotoDateGroup[]>(() => {
    if (!album?.dateGroups?.length) return [];
    const baseGroups = album.dateGroups.map((group) => ({
      dateLabel: group.date,
      items: group.items.map<CloudPhotoItem>((item) => ({
        id: item.mediaId,
        thumbUrl: preferMediumThumb
          ? (item.media.urls.medium ??
            item.media.urls.thumbnail ??
            item.media.urls.original)
          : (item.media.urls.thumbnail ??
            item.media.urls.medium ??
            item.media.urls.original),
        alt: item.caption || item.media.originalName,
        width: item.media.width,
        height: item.media.height,
        mediaKind: item.media.kind,
        isNew: isRecentUpload(item.createdAt),
      })),
    }));
    const defaultOrder = album.photoSortOrder === 'asc' ? 'asc' : 'desc';
    if (sortOrder === defaultOrder) return baseGroups;
    return [...baseGroups]
      .reverse()
      .map((group) => ({ ...group, items: [...group.items].reverse() }));
  }, [album?.dateGroups, album?.photoSortOrder, preferMediumThumb, sortOrder]);

  const handleChangeViewMode = (next: VisitorViewMode) => {
    setViewMode(next);
    writeVisitorViewMode(next);
  };

  const handleOpenShare = () => {
    if (!album) return;
    const coverUrl =
      album.cover?.urls.medium ??
      album.cover?.urls.thumbnail ??
      album.items[0]?.media.urls.medium ??
      album.items[0]?.media.urls.thumbnail ??
      effectiveLogoUrl;
    setShareTarget({
      title: album.title,
      targetType: 'album',
      targetKey: album.slug,
      coverUrl,
      itemCountLabel: t('public.cloud.photoCountTotal', { count: album.photoCount }),
    });
  };

  const allPhotoItems = useMemo(
    () => photoGroups.flatMap((group) => group.items),
    [photoGroups],
  );

  const handlePhotoClick = (photo: CloudPhotoItem) => {
    if (!album) return;
    // 页内大图模式：仅追加一次 ?photo= 历史记录，切图不再改 URL，返回键即退出
    const next = new URLSearchParams(searchParams);
    next.set('photo', photo.id);
    setSearchParams(next);
  };

  const handleCloseViewer = useCallback(() => {
    const historyIdx =
      typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;
    if (historyIdx > 0) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.delete('photo');
    setSearchParams(next, { replace: true });
  }, [navigate, searchParams, setSearchParams]);

  // 查看器使用与网格一致的排序
  const viewerItems = useMemo(() => {
    if (!album) return [];
    const byId = new Map(album.items.map((item) => [item.mediaId, item]));
    return allPhotoItems
      .map((photo) => byId.get(photo.id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [album, allPhotoItems]);

  const handleToggleSelect = (photo: CloudPhotoItem) => {
    toggleItem(photo.id);
  };

  const handleBatchDownload = useCallback(async () => {
    if (!album || !album.allowDownload || batchDownloading || selectedIds.size === 0) {
      return;
    }
    const targetItems = (album.items ?? []).filter((item) =>
      selectedIds.has(item.mediaId),
    );
    if (targetItems.length === 0) return;
    setBatchDownloading(true);
    let succeeded = 0;
    let failed = 0;
    try {
      for (const item of targetItems) {
        try {
          const blob = await publicApiGateway.downloadMedia(item.mediaId);
          triggerBlobDownload(
            blob,
            item.media.originalName || `${item.mediaId}.jpg`,
          );
          succeeded += 1;
        } catch {
          failed += 1;
        }
      }
      if (failed > 0) {
        showToast(
          t('public.cloud.batchDownloadPartial', { succeeded, failed }),
          { variant: 'error' },
        );
      } else {
        showToast(t('public.cloud.batchDownloadDone', { count: succeeded }));
      }
      exitBatchMode();
    } finally {
      setBatchDownloading(false);
    }
  }, [album, batchDownloading, exitBatchMode, selectedIds, t]);

  const batchActions = useMemo<CloudBatchAction[]>(
    () => [
      {
        id: 'batch-download',
        label: t('public.cloud.downloadSelected', { count: selectedIds.size }),
        icon: <Download aria-hidden="true" className="size-3.5" />,
        variant: 'default' as const,
        disabled: batchDownloading || selectedIds.size === 0,
        onClick: () => {
          void handleBatchDownload();
        },
      },
    ],
    [batchDownloading, handleBatchDownload, selectedIds.size, t],
  );


  const allowShare = album ? album.allowShare !== false : false;
  const showContact = album ? album.showContactButton !== false : true;

  return (
    <main
      className={`${styles.page} ${styles.pageWithBottomBar}`}
      data-density={viewMode === 'medium' ? 'small' : viewMode}
      data-testid="public-album-cloud-page"
    >
      <header className={styles.headerBar}>
        <div className={styles.headerMeta}>
          <h1 className={styles.headerTitle} data-testid="public-album-title">
            {album?.title || t('nav.albumDetails')}
          </h1>
          {album ? (
            <p className={styles.headerSubtitle} data-testid="public-album-count">
              {t('public.cloud.photoCountTotal', { count: album.photoCount })}
            </p>
          ) : null}
          {album?.description?.trim() ? (
            <p className={styles.headerDesc}>{album.description.trim()}</p>
          ) : null}
        </div>

        <div className={styles.headerActions}>
          <button
            aria-label={`${t('public.cloud.sortOrderLabel')}: ${
              sortOrder === 'desc'
                ? t('public.cloud.sortOrderDesc')
                : t('public.cloud.sortOrderAsc')
            }`}
            className={styles.sortToggleBtn}
            data-slot="public-sort-toggle"
            data-sort-order={sortOrder}
            data-testid="public-album-sort-btn"
            title={t('public.cloud.sortOrderLabel')}
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
          >
            {sortOrder === 'desc' ? (
              <ArrowDownWideNarrow aria-hidden="true" className="size-4" strokeWidth={2} />
            ) : (
              <ArrowUpNarrowWide aria-hidden="true" className="size-4" strokeWidth={2} />
            )}
          </button>
          <VisitorViewModeSwitcher value={viewMode} onChange={handleChangeViewMode} />
          <button
            aria-haspopup="dialog"
            aria-label={t('public.cloud.moreButton')}
            className={styles.morePillBtn}
            data-testid="public-album-more-btn"
            type="button"
            onClick={() => setMoreOpen(true)}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
            <span>{t('public.cloud.moreButton')}</span>
          </button>
        </div>
      </header>

      {viewMode === 'tree' ? (
        <VisitorDirectoryTree
          currentAlbumSlug={album?.slug ?? albumSlug}
          onViewModeChange={handleChangeViewMode}
        />
      ) : loading ? (
        <PublicMobileLoadingState label={t('common.loading')} variant="album" />
      ) : error ? (
        <CloudErrorState
          actionLabel={t('common.retry')}
          message={error}
          testId="public-album-error"
          onAction={() => void loadAlbum()}
        />
      ) : photoGroups.length === 0 ? (
        <MobileInlineEmpty title={t('public.cloud.albumEmpty')} />
      ) : (
        <CloudPhotoGrid
          batchMode={batchMode}
          columns={columns}
          flush
          groups={photoGroups}
          layout="masonry"
          selectedIds={selectedIds}
          onItemClick={handlePhotoClick}
          onToggleSelect={handleToggleSelect}
        />
      )}

      {!loading && album && batchMode ? (
        <CloudBatchBar
          actions={batchActions}
          selectedCount={selectedIds.size}
          totalCount={allPhotoItems.length}
          onDone={exitBatchMode}
          onToggleSelectAll={handleToggleSelectAll}
        />
      ) : !loading && album ? (
        <div className={styles.bottomBar} data-testid="public-album-bottom-bar">
          <div className={styles.bottomBarLeft}>
            <button
              className={`${sharedStyles.containerIconAction} ${styles.bottomHomeBtn}`}
              data-slot="public-bottom-home"
              data-testid="public-album-home-btn"
              type="button"
              onClick={() => navigate(APP_ROUTES.home)}
            >
              <Home aria-hidden="true" className="size-5" strokeWidth={1.8} />
              <span>{t('cloud.actionBackHome')}</span>
            </button>
            <button
              className={`${sharedStyles.containerIconAction} ${styles.bottomHomeBtn}`}
              data-slot="public-bottom-back"
              data-testid="public-album-back-btn"
              type="button"
              onClick={handleBackUp}
            >
              <CornerUpLeft aria-hidden="true" className="size-5" strokeWidth={1.8} />
              <span>{t('cloud.actionBackUp')}</span>
            </button>
          </div>
          <div className={styles.bottomBarRight}>
            {album.allowDownload && allPhotoItems.length > 0 ? (
              <Button
                data-testid="public-album-batch-download-btn"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => setBatchMode(true)}
              >
                <CheckSquare aria-hidden="true" className="size-4" />
                <span>{t('public.cloud.batchDownload')}</span>
              </Button>
            ) : null}
            {allowShare ? (
              <Button
                className={styles.sharePrimaryBtn}
                data-testid="public-album-share-btn"
                size="sm"
                type="button"
                onClick={handleOpenShare}
              >
                <Share2 aria-hidden="true" className="size-4" />
                <span>{t('public.cloud.shareButton')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {photoParam && !loading && album && viewerItems.length > 0 ? (
        <PublicPhotoViewer
          album={album}
          initialMediaId={photoParam}
          items={viewerItems}
          storeLogoUrl={effectiveLogoUrl}
          storeName={effectiveStoreName}
          storeProfile={storeProfile}
          onClose={handleCloseViewer}
        />
      ) : null}

      <VisitorMoreDrawer
        open={moreOpen}
        showContactMerchant={showContact}
        onOpenChange={setMoreOpen}
        onOpenContactMerchant={() => setContactOpen(true)}
      />

      <ContactMerchantDrawer
        bio={storeProfile?.storeDescription}
        contactQrUrl={storeProfile?.contactQrUrl}
        logoUrl={effectiveLogoUrl}
        open={contactOpen}
        socialLinks={storeProfile?.socialLinks ?? []}
        storeName={effectiveStoreName}
        onOpenChange={setContactOpen}
      />

      <CloudShareDrawer target={shareTarget} onClose={() => setShareTarget(null)} />
    </main>
  );
}
