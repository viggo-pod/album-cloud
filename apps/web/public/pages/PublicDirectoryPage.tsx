import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CornerUpLeft, Home, MessageCircle, MoreHorizontal, Search, Share2, X } from 'lucide-react';
import { APP_ROUTES, appPaths } from '@album-cloud/contracts';
import { CloudErrorState } from '@/components/cloud-error-state.js';
import sharedStyles from '@/components/cloud-shared.module.css';
import {
  CloudContainerGrid,
  formatFolderSubtitle,
  isRecentUpload,
  type CloudContainerItem,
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
import { resolveApiErrorMessage } from '@/lib/api-client.js';
import {
  publicApiGateway,
  type PublicDirectoryResponse,
  type PublicStoreProfile,
} from '@/lib/public-api-gateway.js';
import {
  resolveInitialVisitorViewMode,
  writeVisitorViewMode,
  type VisitorViewMode,
} from '@/lib/visitor-cloud-storage.js';
import { VisitorDirectoryTree } from '../components/VisitorDirectoryTree.js';
import { VisitorMoreDrawer } from '../components/VisitorMoreDrawer.js';
import { VisitorViewModeSwitcher } from '../components/VisitorViewModeSwitcher.js';
import { PublicMobileLoadingState } from './shared.js';
import styles from './PublicCloudPages.module.css';

/**
 * 访客端公开目录首页与文件夹下钻页（F2-011）：
 * 免登录直达根目录与公开文件夹树，2 列正方形圆角卡片展示子文件夹与相册，
 * 顶部栏右侧「更多」收纳订阅提醒/我的收藏/浏览历史/联系商家，严格零登录/注册/关注按钮。
 */
export default function PublicDirectoryPage() {
  const { slug } = useParams<{ slug?: string }>();
  const navigate = useNavigate();
  const folderSlug = slug?.trim() || null;
  const { t } = useI18n();
  const { storeName, storeLogoUrl } = usePublicSettings();
  const { setHierarchy, resetHierarchy } = useTopBarHierarchy();

  const [directory, setDirectory] = useState<PublicDirectoryResponse | null>(null);
  const [storeProfile, setStoreProfile] = useState<PublicStoreProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<CloudShareTarget | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [viewMode, setViewMode] = useState<VisitorViewMode>(() =>
    resolveInitialVisitorViewMode(null),
  );

  const handleChangeViewMode = (next: VisitorViewMode) => {
    setViewMode(next);
    writeVisitorViewMode(next);
  };

  // 监听目录 slug 变化：当下钻进入子目录、返回上层目录或切换目录时，重置搜索状态与浮层抽屉，防止状态残留带入下一个页面
  useEffect(() => {
    setSearchQuery('');
    setSearchOpen(false);
    setMoreOpen(false);
    setContactOpen(false);
    setShareTarget(null);
  }, [folderSlug]);

  const loadDirectory = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [dirRes, storeRes] = await Promise.all([
          publicApiGateway.getDirectory(folderSlug, { signal }),
          publicApiGateway.getStoreProfile({ signal }).catch(() => null),
        ]);
        if (signal?.aborted) return;
        setDirectory(dirRes);
        if (storeRes) setStoreProfile(storeRes);
      } catch (err) {
        if (signal?.aborted) return;
        setError(resolveApiErrorMessage(err, t('public.cloud.directoryLoadFailed')));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [folderSlug, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => controller.abort();
  }, [loadDirectory]);

  const effectiveStoreName =
    storeProfile?.storeName?.trim() || storeName.trim() || t('nav.rootDirectory');
  const effectiveLogoUrl = storeProfile?.logoUrl ?? storeLogoUrl ?? null;

  const parentFolderRoute = useMemo(() => {
    if (directory?.breadcrumbs && directory.breadcrumbs.length > 1) {
      const parent = directory.breadcrumbs[directory.breadcrumbs.length - 2];
      if (parent) {
        return appPaths.folder(parent.slug);
      }
    }
    return APP_ROUTES.home;
  }, [directory?.breadcrumbs]);

  const handleBackUp = useCallback(() => {
    navigate(parentFolderRoute);
  }, [navigate, parentFolderRoute]);

  useEffect(() => {
    if (!folderSlug) {
      resetHierarchy();
      return;
    }
    const crumbs: TopBarBreadcrumbItem[] = [
      { id: 'root', label: effectiveStoreName, to: APP_ROUTES.home },
    ];
    if (directory?.breadcrumbs?.length) {
      directory.breadcrumbs.forEach((crumb, idx, arr) => {
        crumbs.push({
          id: crumb.id,
          label: crumb.name,
          to: idx < arr.length - 1 ? appPaths.folder(crumb.slug) : undefined,
        });
      });
    } else if (directory?.folder) {
      crumbs.push({ id: directory.folder.slug, label: directory.folder.name });
    }
    setHierarchy({
      breadcrumbs: crumbs,
      onBack: handleBackUp,
      isPageHeading: false,
    });
  }, [directory, effectiveStoreName, folderSlug, handleBackUp, resetHierarchy, setHierarchy]);

  const containerItems = useMemo<CloudContainerItem[]>(() => {
    if (!directory) return [];
    const folderItems: CloudContainerItem[] = directory.folders.map((folder) => ({
      id: folder.slug,
      kind: 'folder',
      title: folder.name || '',
      subtitle: formatFolderSubtitle(folder, t),
      coverUrl: folder.cover?.thumbnail ?? folder.cover?.medium ?? null,
      to: appPaths.folder(folder.slug),
      pinned: folder.isPinned,
      isPrivate: false,
      isNew: isRecentUpload(folder.updatedAt ?? folder.createdAt),
    }));
    const albumItems: CloudContainerItem[] = directory.albums.map((album) => ({
      id: album.slug,
      kind: 'album',
      title: album.title || '',
      subtitle: t('public.cloud.photoCountShort', { count: album.photoCount }),
      coverUrl: album.cover?.thumbnail ?? album.cover?.medium ?? null,
      to: appPaths.album(album.slug),
      pinned: album.isPinned,
      isPrivate: false,
      isNew: isRecentUpload(album.updatedAt ?? album.createdAt),
    }));
    return [...folderItems, ...albumItems];
  }, [directory, t]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return containerItems;
    return containerItems.filter((item) => {
      const titleStr = typeof item.title === 'string' ? item.title.toLowerCase() : '';
      const subtitleStr = typeof item.subtitle === 'string' ? item.subtitle.toLowerCase() : '';
      return titleStr.includes(q) || subtitleStr.includes(q);
    });
  }, [containerItems, searchQuery]);

  const currentFolder = directory?.folder ?? null;
  const showContact = currentFolder ? currentFolder.showContactButton : true;
  const showFolderShare = Boolean(currentFolder && currentFolder.allowShare);
  const showBottomBar = Boolean(currentFolder);

  const pageTitle = currentFolder?.name || effectiveStoreName;
  const totalFolders = directory?.folders.length ?? 0;
  const totalAlbums = directory?.albums.length ?? 0;
  const subtitle =
    !currentFolder && storeProfile?.storeDescription?.trim()
      ? storeProfile.storeDescription.trim()
      : t('public.cloud.directoryStats', {
          folders: totalFolders,
          albums: totalAlbums,
        });

  const handleOpenFolderShare = () => {
    if (!currentFolder) return;
    const coverUrl =
      directory?.albums[0]?.cover?.medium ??
      directory?.folders[0]?.cover?.medium ??
      effectiveLogoUrl;
    setShareTarget({
      title: currentFolder.name,
      targetType: 'folder',
      targetKey: currentFolder.slug,
      coverUrl,
      itemCountLabel: t('public.cloud.directoryStats', {
        folders: totalFolders,
        albums: totalAlbums,
      }),
    });
  };

  return (
    <main
      className={`${styles.page} ${showBottomBar ? styles.pageWithBottomBar : ''}`}
      data-testid="public-directory-page"
    >
      <header className={styles.headerBar}>
        <div className={styles.headerMeta}>
          <h1 className={styles.headerTitle} data-testid="public-directory-title">
            {pageTitle}
          </h1>
          <p className={styles.headerSubtitle}>{subtitle}</p>
        </div>

        <div className={styles.headerActions}>
          {containerItems.length > 0 ? (
            <button
              aria-expanded={searchOpen}
              aria-label={t('public.cloud.searchPlaceholder')}
              className={`${styles.iconPillBtn} ${
                searchOpen ? styles.iconPillBtnActive : ''
              }`}
              data-slot="public-search-toggle"
              data-testid="public-directory-search-toggle"
              title={t('public.cloud.searchPlaceholder')}
              type="button"
              onClick={() => {
                setSearchOpen((prev) => {
                  const next = !prev;
                  if (!next) {
                    setSearchQuery('');
                  }
                  return next;
                });
              }}
            >
              <Search aria-hidden="true" className="size-4" />
            </button>
          ) : null}
          <VisitorViewModeSwitcher value={viewMode} onChange={handleChangeViewMode} />
          <button
            aria-haspopup="dialog"
            aria-label={t('public.cloud.moreButton')}
            className={styles.morePillBtn}
            data-testid="public-directory-more-btn"
            type="button"
            onClick={() => setMoreOpen(true)}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
            <span>{t('public.cloud.moreButton')}</span>
          </button>
        </div>
      </header>

      {searchOpen && viewMode !== 'tree' ? (
        <div className={styles.searchBarWrap}>
          <button
            aria-label={t('common.close')}
            className={styles.searchLogoToggleBtn}
            data-slot="search-logo-toggle"
            data-testid="public-directory-search-logo-toggle"
            title={t('common.close')}
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
          >
            <Search
              aria-hidden="true"
              className="size-4 shrink-0"
            />
          </button>
          <input
            aria-label={t('public.cloud.searchPlaceholder')}
            autoFocus
            className={styles.searchInput}
            data-testid="public-directory-search-input"
            placeholder={t('public.cloud.searchPlaceholder')}
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSearchOpen(false);
                setSearchQuery('');
              }
            }}
          />
          {searchQuery ? (
            <button
              aria-label={t('public.cloud.clearSearch')}
              className={styles.searchClearBtn}
              data-testid="public-directory-search-clear"
              type="button"
              onClick={() => setSearchQuery('')}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}

      {viewMode === 'tree' ? (
        <VisitorDirectoryTree
          currentFolderSlug={folderSlug}
          onViewModeChange={handleChangeViewMode}
        />
      ) : loading ? (
        <PublicMobileLoadingState label={t('common.loading')} variant="album" />
      ) : error ? (
        <CloudErrorState
          actionLabel={t('common.retry')}
          message={error}
          testId="public-directory-error"
          onAction={() => void loadDirectory()}
        />
      ) : containerItems.length === 0 ? (
        <MobileInlineEmpty title={t('public.cloud.directoryEmpty')} />
      ) : (
        <>
          {filteredItems.length === 0 ? (
            <MobileInlineEmpty title={t('public.cloud.searchEmpty')} />
          ) : (
            <CloudContainerGrid
              density={viewMode === 'medium' ? 'medium' : 'large'}
              items={filteredItems}
            />
          )}
        </>
      )}

      {showBottomBar ? (
        <div className={styles.bottomBar} data-testid="public-directory-bottom-bar">
          <div className={styles.bottomBarLeft}>
            <button
              className={`${sharedStyles.containerIconAction} ${styles.bottomHomeBtn}`}
              data-slot="public-bottom-home"
              data-testid="public-directory-home-btn"
              type="button"
              onClick={() => navigate(APP_ROUTES.home)}
            >
              <Home aria-hidden="true" className="size-5" strokeWidth={1.8} />
              <span>{t('cloud.actionBackHome')}</span>
            </button>
            <button
              className={`${sharedStyles.containerIconAction} ${styles.bottomHomeBtn}`}
              data-slot="public-bottom-back"
              data-testid="public-directory-back-btn"
              type="button"
              onClick={handleBackUp}
            >
              <CornerUpLeft aria-hidden="true" className="size-5" strokeWidth={1.8} />
              <span>{t('cloud.actionBackUp')}</span>
            </button>
          </div>
          <div className={styles.bottomBarRight}>
            {showContact ? (
              <Button
                data-testid="public-directory-contact-btn"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => setContactOpen(true)}
              >
                <MessageCircle aria-hidden="true" className="size-4" />
                <span>{t('cloud.contactDrawerTitle')}</span>
              </Button>
            ) : null}
            {showFolderShare ? (
              <Button
                className={styles.sharePrimaryBtn}
                data-testid="public-directory-share-btn"
                size="sm"
                type="button"
                onClick={handleOpenFolderShare}
              >
                <Share2 aria-hidden="true" className="size-4" />
                <span>{t('public.cloud.shareButton')}</span>
              </Button>
            ) : null}
          </div>
        </div>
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
