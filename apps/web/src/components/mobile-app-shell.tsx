import { useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import {
  APP_ROUTES,
  hasShareEntry,
} from '@album-cloud/contracts';
import {
  ArrowUp,
  Images,
  Plus,
  Store,
  User,
} from 'lucide-react';
import {
  defaultFeatureFlags,
  defaultTheme,
  resolveEffectiveLocale,
  sanitizePublicUrl,
  STORE_SETTINGS_CHANGED_EVENT,
  type StoreBootstrapSettings,
  useFeatureFlags,
  useI18n,
  usePublicSettings,
  useSellerSession,
  useTheme,
} from '../design-system.js';
import { adminApiGateway } from '../lib/admin-api-gateway.js';
import { MobileInlineLoading } from './mobile-inline-loading.js';
import {
  MobileTopBar,
  TopBarHierarchyProvider,
  useTopBarHierarchy,
  type TopBarBreadcrumbItem,
} from './mobile-top-bar.js';
import {
  CloudCreateActionMenu,
  CloudCreateNameDialog,
  type CloudCreateKind,
} from './cloud-create-modals.js';
import styles from './mobile-app-shell.module.css';

type ShellRootTab = 'feed' | 'albums' | 'products' | 'catalog' | 'me';

interface BreadcrumbCrumb {
  label: string;
  to?: string;
}

interface SecondaryRouteMeta {
  title: string;
  isPageHeading: boolean;
  rootTab: ShellRootTab;
  crumbs: BreadcrumbCrumb[];
}

function normalizeShellPathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
}

// 统一计算页面所属的一级锚定 Tab 与多级面包屑（N1 - N2 - N3），确保顶栏锚定与底部按钮高亮一致
function resolveSecondaryRouteMeta(
  rawPathname: string,
  _search: string,
  _locale: string,
  t: (key: string) => string,
  albumsTabTarget: string,
  inSellerContext: boolean,
): SecondaryRouteMeta | null {
  const pathname = normalizeShellPathname(rawPathname);
  const albumsLabel = inSellerContext ? t('nav.tabAdminAlbums') : t('nav.rootDirectory');
  const meLabel = t('nav.me');

  if (
    pathname === APP_ROUTES.home ||
    pathname === APP_ROUTES.adminHome ||
    pathname === APP_ROUTES.adminMe
  ) {
    return null;
  }

  if (pathname === APP_ROUTES.favorites) {
    const title = t('public.cloud.myFavorites');
    return {
      title,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [
        { label: t('nav.rootDirectory'), to: APP_ROUTES.home },
        { label: title },
      ],
    };
  }

  if (pathname === APP_ROUTES.adminLogin) {
    const title = t('admin.nav.login');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }

  if (pathname.startsWith('/folders/')) {
    const title = t('nav.folderDetails');
    return {
      title,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [
        { label: t('nav.rootDirectory'), to: APP_ROUTES.home },
        { label: title },
      ],
    };
  }
  if (pathname === APP_ROUTES.history) {
    const title = t('nav.history');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [
        { label: t('nav.rootDirectory'), to: APP_ROUTES.home },
        { label: title },
      ],
    };
  }
  if (pathname.startsWith('/albums/')) {
    const title = t('nav.albumDetails');
    return {
      title,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [{ label: albumsLabel, to: albumsTabTarget }, { label: title }],
    };
  }
  if (pathname === APP_ROUTES.privacy) {
    const title = t('store.privacy');
    return {
      title,
      isPageHeading: true,
      rootTab: 'albums',
      crumbs: [{ label: t('nav.rootDirectory'), to: APP_ROUTES.home }, { label: title }],
    };
  }
  if (pathname === APP_ROUTES.terms) {
    const title = t('store.terms');
    return {
      title,
      isPageHeading: true,
      rootTab: 'albums',
      crumbs: [{ label: t('nav.rootDirectory'), to: APP_ROUTES.home }, { label: title }],
    };
  }

  if (pathname === APP_ROUTES.adminMedia || pathname.startsWith(`${APP_ROUTES.adminMedia}/`)) {
    const title = t('admin.nav.mediaLibrary');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminMe }, { label: title }],
    };
  }
  if (pathname === APP_ROUTES.adminRecycleBin || pathname.startsWith(`${APP_ROUTES.adminRecycleBin}/`)) {
    const title = t('media.recycleBin');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminMe }, { label: title }],
    };
  }
  if (pathname.startsWith(`${APP_ROUTES.adminFolders}/`)) {
    const folderTitle = t('nav.folderDetails');
    return {
      title: folderTitle,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [
        { label: t('nav.tabAdminAlbums'), to: APP_ROUTES.adminHome },
        { label: folderTitle },
      ],
    };
  }
  if (pathname.startsWith(`${APP_ROUTES.adminAlbums}/`)) {
    const editTitle = t('nav.albumDetails');
    return {
      title: editTitle,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [
        { label: albumsLabel, to: APP_ROUTES.adminHome },
        { label: editTitle },
      ],
    };
  }
  const fallback = t('nav.details');
  return {
    title: fallback,
    isPageHeading: false,
    rootTab: 'albums',
    crumbs: [{ label: albumsLabel, to: albumsTabTarget }, { label: fallback }],
  };
}

export function MobileAppShell({ mode }: { mode: 'public' | 'admin' }) {
  const location = useLocation();
  return (
    <TopBarHierarchyProvider resetKey={`${mode}:${location.pathname}`}>
      <MobileAppShellInner mode={mode} />
    </TopBarHierarchyProvider>
  );
}

function MobileAppShellInner({ mode }: { mode: 'public' | 'admin' }) {
  const { hierarchy } = useTopBarHierarchy();
  const { locale, setLocale, setTimeZone, t } = useI18n();
  const { setFeatureFlags } = useFeatureFlags();
  const { setBrandStoreName, setTheme } = useTheme();
  const {
    storeName: publicStoreName,
    storeLogoUrl: publicStoreLogoUrl,
    publicSettingsLoaded,
    applyPosterCopy,
  } = usePublicSettings();
  const [adminBranding, setAdminBranding] = useState<{ storeName: string; logoUrl: string | null }>(
    { storeName: '', logoUrl: null },
  );
  const [adminBrandingReady, setAdminBrandingReady] = useState(mode !== 'admin');
  const {
    seller,
    sellerLoading,
    sellerChecked,
    ensureSellerSession,
  } = useSellerSession();
  const location = useLocation();
  const navigate = useNavigate();

  const [adminDesignLoading, setAdminDesignLoading] = useState(mode === 'admin');
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [createDialogKind, setCreateDialogKind] = useState<CloudCreateKind | null>(null);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [organizationRevision, setOrganizationRevision] = useState(0);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const loadedAdminContextRef = useRef('');

  const isSeller = Boolean(seller);
  const inSellerContext = mode === 'admin' && isSeller;
  const showPublishTab = mode === 'admin' && isSeller;

  // 路由或锚点切换时自动关闭新建菜单与命名弹窗
  useEffect(() => {
    setCreateMenuOpen(false);
    setCreateDialogKind(null);
  }, [location.hash, location.pathname, location.search]);

  // 监听组织切换与店铺设置保存事件（商家端更改工作区或保存配置后刷新后台顶栏）
  useEffect(() => {
    if (mode !== 'admin') return undefined;
    const onOrgChanged = () => {
      setAdminBrandingReady(false);
      setAdminDesignLoading(true);
      setOrganizationRevision((current) => current + 1);
    };
    const onSettingsChanged = () => {
      // 保留当前已渲染页面与顶栏品牌，静默刷新设置以避免 <Outlet /> 卸载闪烁
      setSettingsRevision((current) => current + 1);
    };
    window.addEventListener('album-cloud:organization-changed', onOrgChanged);
    window.addEventListener(STORE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => {
      window.removeEventListener(
        'album-cloud:organization-changed',
        onOrgChanged,
      );
      window.removeEventListener(STORE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    };
  }, [mode]);

  const sellerId = seller?.id ?? null;
  const sellerOrgId = seller?.organizationId ?? null;

  // 仅当直接进入商家后台且尚未核验过会话时懒校验一次 /admin/auth/me；空状态默认用户端不主动请求
  useEffect(() => {
    if (mode !== 'admin') return;
    if (!sellerChecked) {
      void ensureSellerSession();
    }
  }, [ensureSellerSession, mode, sellerChecked]);

  // 公开模式仅以 /api/v1/public/settings（受 hasPublicCatalog 门禁控制）为准；管理模式仅更新后台局部品牌状态，防止空店态切回前台后泄漏店铺名
  useEffect(() => {
    if (mode !== 'admin') {
      loadedAdminContextRef.current = '';
      setAdminDesignLoading(false);
      return undefined;
    }
    if (!sellerId) {
      loadedAdminContextRef.current = '';
      setAdminDesignLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    const adminContextKey = `${sellerId}:${sellerOrgId ?? ''}:${organizationRevision}`;
    if (loadedAdminContextRef.current !== adminContextKey) {
      loadedAdminContextRef.current = adminContextKey;
      setAdminDesignLoading(true);
    }
    void adminApiGateway
      .getSettings<StoreBootstrapSettings>({
        signal: controller.signal,
      })
      .then((settings) => {
        if (controller.signal.aborted) return;
        const rawSafeLogo = sanitizePublicUrl(settings.logoUrl) ?? null;
        const logoMediaMatch = rawSafeLogo?.match(
          /^\/media\/([A-Za-z0-9_-]+)\/(thumbnail|medium|original)$/,
        );
        const safeLogo =
          logoMediaMatch?.[1] && logoMediaMatch?.[2]
            ? adminApiGateway.paths.mediaPreview(
                logoMediaMatch[1],
                logoMediaMatch[2] as 'thumbnail' | 'medium' | 'original',
              )
            : rawSafeLogo;
        const nextName = settings.storeName?.trim() || '';
        setAdminBranding({ storeName: nextName, logoUrl: safeLogo });
        setBrandStoreName(nextName);
        applyPosterCopy(
          settings.sharePosterSubtitle ?? null,
          settings.sharePosterFooterText ?? null,
        );
        setAdminBrandingReady(true);
        setLocale(resolveEffectiveLocale(settings.locale), { persist: false });
        if (settings.timeZone) setTimeZone(settings.timeZone);
        setTheme({
          primaryColor: defaultTheme.primaryColor,
          accentColor: defaultTheme.accentColor,
          logoUrl: safeLogo,
        });
        setFeatureFlags({
          ...defaultFeatureFlags,
          ...(settings.featureFlags ?? {}),
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        setAdminBranding({ storeName: '', logoUrl: null });
        setBrandStoreName('');
        setAdminBrandingReady(true);
        setTheme(defaultTheme);
        setFeatureFlags(defaultFeatureFlags);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAdminDesignLoading(false);
          setAdminBrandingReady(true);
        }
      });
    return () => {
      controller.abort();
    };
  }, [
    applyPosterCopy,
    mode,
    organizationRevision,
    sellerId,
    sellerOrgId,
    setBrandStoreName,
    setFeatureFlags,
    setLocale,
    setTheme,
    setTimeZone,
    settingsRevision,
  ]);

  const normalizedPathname = normalizeShellPathname(location.pathname);
  const isShareImmersive =
    mode === 'public' &&
    (normalizedPathname === APP_ROUTES.shortLinkPattern ||
      normalizedPathname === '/unavailable' ||
      (normalizedPathname.startsWith('/albums/') &&
        hasShareEntry(location.search)));

  // Album Cloud 访客端严格免登录极简浏览，不再弹出个人资料引导抽屉

  // 监听滚动深度控制返回顶部悬浮钮
  useEffect(() => {
    const onScroll = () => setShowBackToTop(window.scrollY > 240);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const storeName = mode === 'admin' ? adminBranding.storeName : publicStoreName;
  const storeLogoUrl = mode === 'admin' ? adminBranding.logoUrl : publicStoreLogoUrl;
  const brandingReady = mode === 'admin' ? adminBrandingReady : publicSettingsLoaded;

  if (mode === 'admin' && sellerChecked && !sellerLoading && !seller) {
    return <Navigate replace to={APP_ROUTES.adminLogin} />;
  }

  const designBlocked = false;

  const loadingAdmin =
    mode === 'admin' && (!sellerChecked || sellerLoading || adminDesignLoading);
  const albumsTabTarget = inSellerContext
    ? APP_ROUTES.adminHome
    : APP_ROUTES.home;

  const secondaryMeta = resolveSecondaryRouteMeta(
    normalizedPathname,
    location.search,
    locale,
    t,
    albumsTabTarget,
    inSellerContext,
  );

  const isAdminTopLevelTab =
    inSellerContext &&
    (normalizedPathname === APP_ROUTES.adminHome ||
      normalizedPathname === APP_ROUTES.adminMe);

  const activeRootTab: ShellRootTab = secondaryMeta
    ? secondaryMeta.rootTab
    : inSellerContext
      ? normalizedPathname === APP_ROUTES.adminMe
        ? 'me'
        : 'albums'
      : normalizedPathname === APP_ROUTES.favorites
        ? 'albums'
        : normalizedPathname === APP_ROUTES.settings
          ? 'me'
          : 'catalog';

  const isAlbumsActive = activeRootTab === 'albums';
  const isMeActive = activeRootTab === 'me';

  // 二级页面优先沿 SPA 历史栈返回上一页，直接打开深链接时兜底回到面包屑上一级或所属根入口
  function handleBackNavigation() {
    const historyIdx =
      typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;
    if (historyIdx > 0) {
      navigate(-1);
      return;
    }
    const parentCrumb =
      secondaryMeta && secondaryMeta.crumbs.length >= 2
        ? secondaryMeta.crumbs[secondaryMeta.crumbs.length - 2]?.to
        : undefined;
    navigate(parentCrumb ?? (inSellerContext ? APP_ROUTES.adminHome : APP_ROUTES.home), {
      replace: true,
    });
  }



  const effectiveBreadcrumbs: readonly TopBarBreadcrumbItem[] =
    hierarchy.breadcrumbs.length > 0
      ? hierarchy.breadcrumbs
      : (secondaryMeta?.crumbs ?? []);
  const effectiveIsPageHeading =
    hierarchy.breadcrumbs.length > 0
      ? Boolean(hierarchy.isPageHeading)
      : Boolean(secondaryMeta?.isPageHeading);
  const effectiveOnBack = hierarchy.onBack ?? handleBackNavigation;

  return (
    <div className={styles.shell}>
      {isShareImmersive ? null : (
        <MobileTopBar
          brand={{
            storeName,
            logoUrl: storeLogoUrl,
            rootTo: inSellerContext ? APP_ROUTES.adminHome : APP_ROUTES.home,
            rootLabel: storeName || t('nav.rootDirectory'),
            ready: brandingReady,
          }}
          breadcrumbs={effectiveBreadcrumbs}
          isPageHeading={effectiveIsPageHeading}
          selectionCount={hierarchy.selectionCount ?? null}
          showBack={effectiveBreadcrumbs.length > 0}
          onBack={effectiveOnBack}
        />
      )}

      <div
        className={`${styles.content} ${isShareImmersive ? styles.contentImmersive : ''}`}
        data-testid={
          mode === 'public' ? 'public-mobile-shell-content' : 'admin-mobile-shell-content'
        }
      >
        {mode === 'admin' ? (
          <main>
            {loadingAdmin ? (
              <MobileInlineLoading
                label={
                  sellerLoading ? t('common.loading') : t('common.loadingSettings')
                }
                variant="dashboard"
              />
            ) : designBlocked ? (
              <Navigate replace to={APP_ROUTES.adminHome} />
            ) : (
              <Outlet />
            )}
          </main>
        ) : (
          <Outlet />
        )}
      </div>

      {isShareImmersive ? (
        <div
          className={styles.floatingActions}
          data-testid="share-floating-actions"
        >
          {showBackToTop ? (
            <button
              aria-label={t('common.backToTop')}
              className={styles.floatingCircleBtn}
              data-testid="share-back-to-top-fab"
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            >
              <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2} />
            </button>
          ) : null}
          <Link
            aria-label={t('common.enterStore')}
            className={styles.floatingCircleBtn}
            data-testid="share-enter-store-fab"
            title={t('common.enterStore')}
            to={APP_ROUTES.home}
          >
            <Store aria-hidden="true" className="size-4" strokeWidth={2} />
          </Link>
        </div>
      ) : showBackToTop ? (
        <button
          aria-label={t('common.backToTop')}
          className={styles.backToTop}
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2} />
        </button>
      ) : null}

      {mode === 'admin' && isAdminTopLevelTab ? (
        <nav
          aria-label={t('common.sellerNavigation')}
          className={styles.tabBar}
          data-tab-count="3"
          data-testid="admin-tab-bar"
        >
          <Link
            aria-current={isAlbumsActive ? 'page' : undefined}
            className={`${styles.tabItem} ${isAlbumsActive ? styles.tabActive : ''}`}
            data-testid="admin-tab-albums"
            to={APP_ROUTES.adminHome}
          >
            <Images aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
            <span>{t('nav.tabAdminAlbums')}</span>
          </Link>

          <button
            aria-expanded={createMenuOpen}
            aria-haspopup="dialog"
            aria-label={t('admin.create.tabLabel')}
            className={styles.publishButton}
            data-testid="admin-tab-create"
            type="button"
            onClick={() => setCreateMenuOpen(true)}
          >
            <span aria-hidden="true" className={styles.publishCircle}>
              <Plus className="size-5" strokeWidth={2.4} />
            </span>
            <span>{t('admin.create.tabLabel')}</span>
          </button>

          <Link
            aria-current={isMeActive ? 'page' : undefined}
            className={`${styles.tabItem} ${isMeActive ? styles.tabActive : ''}`}
            data-testid="admin-tab-me"
            to={APP_ROUTES.adminMe}
          >
            <User aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
            <span>{t('nav.tabAdminMe')}</span>
          </Link>
        </nav>
      ) : null}

      {showPublishTab ? (
        <>
          <CloudCreateActionMenu
            open={createMenuOpen}
            onOpenChange={setCreateMenuOpen}
            onSelect={(kind) => setCreateDialogKind(kind)}
          />
          <CloudCreateNameDialog
            kind={createDialogKind}
            parentId={null}
            onClose={() => setCreateDialogKind(null)}
            onCreated={() => {
              if (normalizedPathname !== APP_ROUTES.adminHome) {
                navigate(APP_ROUTES.adminHome);
              }
            }}
          />
        </>
      ) : null}


    </div>
  );
}
