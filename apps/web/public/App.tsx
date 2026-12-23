import { Suspense, lazy, useEffect } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import { APP_ROUTES, appPaths } from '@album-cloud/contracts';

import { ErrorBoundary } from '@/components/error-boundary.js';
import { MaintenanceOverlay } from '@/components/maintenance-overlay.js';
import { Toaster } from '@/components/ui/toast.js';
import {
  PublicSettingsProvider,
  useI18n,
  usePublicSettings,
} from '@/design-system.js';
import { PwaStatus } from '@/pwa.js';
import { PublicMobileLoadingState, PublicMobileShell } from './pages/shared.js';

// 公开次级页与全局浮层按需懒加载，缩短首屏脚本解析耗时
const CookieConsentBanner = lazy(
  () => import('@/components/cookie-consent-banner.js'),
);

const PublicDirectoryPage = lazy(() => import('./pages/PublicDirectoryPage.js'));
const PublicAlbumCloudPage = lazy(() => import('./pages/PublicAlbumCloudPage.js'));
const PublicFavoritesPage = lazy(() => import('./pages/PublicFavoritesPage.js'));
const PublicHistoryPage = lazy(() => import('./pages/PublicHistoryPage.js'));
const ShortLinkRedirectPage = lazy(
  () => import('./pages/ShortLinkRedirectPage.js'),
);
const LegalPage = lazy(() => import('./pages/LegalPage.js'));

// 旧版独立图片详情路由：兼容历史链接，重定向到相册页内大图模式
function LegacyPhotoRedirect() {
  const { slug = '', mediaId = '' } = useParams<{ slug: string; mediaId: string }>();
  return (
    <Navigate
      replace
      to={`${appPaths.album(slug)}?photo=${encodeURIComponent(mediaId)}`}
    />
  );
}

function RouteLoadingFallback() {
  const { t } = useI18n();
  return <PublicMobileLoadingState label={t('common.loading')} variant="album" />;
}

// 公开端首次进入时统一初始化一次店铺配置，避免跨页面与壳组件重复拉取
function PublicDesignBootstrap() {
  const { ensurePublicSettings } = usePublicSettings();

  useEffect(() => {
    ensurePublicSettings();
  }, [ensurePublicSettings]);

  return null;
}

// 路由切换且无锚点时自动复位页面滚动位置
function ScrollToTopOnRouteChange() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) return;
    window.scrollTo({ top: 0, behavior: 'instant' });
    const shell = document.querySelector<HTMLElement>(
      '[data-testid="public-mobile-shell-content"]',
    );
    if (shell) shell.scrollTop = 0;
  }, [hash, pathname]);
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PublicSettingsProvider>
        <MaintenanceOverlay />
        <PwaStatus />
        <Toaster />
        <Suspense fallback={null}>
          <CookieConsentBanner />
        </Suspense>
        <PublicDesignBootstrap />
        <ScrollToTopOnRouteChange />
        <ErrorBoundary homeHref={APP_ROUTES.home} scope="public">
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route element={<PublicMobileShell />}>
                <Route path={APP_ROUTES.home} element={<PublicDirectoryPage />} />
                <Route path={APP_ROUTES.folderPattern} element={<PublicDirectoryPage />} />
                <Route path={APP_ROUTES.albumPattern} element={<PublicAlbumCloudPage />} />
                <Route path={APP_ROUTES.photoPattern} element={<LegacyPhotoRedirect />} />
                <Route path={APP_ROUTES.favorites} element={<PublicFavoritesPage />} />
                <Route path={APP_ROUTES.history} element={<PublicHistoryPage />} />
                <Route path={APP_ROUTES.shortLinkPattern} element={<ShortLinkRedirectPage />} />
                <Route path="/unavailable" element={<ShortLinkRedirectPage />} />
                <Route path={APP_ROUTES.privacy} element={<LegalPage kind="privacy" />} />
                <Route path={APP_ROUTES.terms} element={<LegalPage kind="terms" />} />
                <Route path="/privacy" element={<Navigate replace to={APP_ROUTES.privacy} />} />
                <Route path="/terms" element={<Navigate replace to={APP_ROUTES.terms} />} />
                <Route path="*" element={<Navigate replace to={APP_ROUTES.home} />} />
              </Route>
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </PublicSettingsProvider>
    </BrowserRouter>
  );
}
