import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { APP_ROUTES } from '@album-cloud/contracts';

import { ErrorBoundary } from '@/components/error-boundary.js';
import { MaintenanceOverlay } from '@/components/maintenance-overlay.js';
import { Toaster } from '@/components/ui/toast.js';
import { PublicSettingsProvider, useI18n } from '@/design-system.js';
import { PwaStatus } from '@/pwa.js';
import { AdminLayout } from './pages/shared.js';

// 商家后台 v2 极简云相册路由按需拆包加载
const AdminLoginPage = lazy(() => import('./pages/AdminLoginPage.js'));
const AdminDirectoryPage = lazy(() => import('./pages/AdminDirectoryPage.js'));
const AdminAlbumDetailPage = lazy(
  () => import('./pages/AdminAlbumDetailPage.js'),
);
const AdminMePage = lazy(() => import('./pages/AdminMePage.js'));
const AdminAllPhotosPage = lazy(() => import('./pages/AdminAllPhotosPage.js'));
const AdminRecycleBinPage = lazy(
  () => import('./pages/AdminRecycleBinPage.js'),
);

function AdminLoadingFallback() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
      {t('common.loading')}
    </div>
  );
}

// 路由切换时自动复位滚动位置
function ScrollToTopOnRouteChange() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) return;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [hash, pathname]);
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PublicSettingsProvider>
        <MaintenanceOverlay />
        <Toaster />
        <PwaStatus />
        <ScrollToTopOnRouteChange />
        <ErrorBoundary homeHref={APP_ROUTES.adminHome} scope="admin">
          <Suspense fallback={<AdminLoadingFallback />}>
            <Routes>
              <Route path={APP_ROUTES.adminLogin} element={<AdminLoginPage />} />
              <Route element={<AdminLayout />} path={APP_ROUTES.adminHome}>
                <Route element={<AdminDirectoryPage />} index />
                <Route element={<AdminDirectoryPage />} path="folders/:id" />
                <Route element={<AdminAlbumDetailPage />} path="albums/:id" />
                <Route element={<AdminMePage />} path="me" />
                <Route element={<AdminAllPhotosPage />} path="media" />
                <Route element={<AdminRecycleBinPage />} path="recycle-bin" />
              </Route>
              <Route path="*" element={<Navigate replace to={APP_ROUTES.adminHome} />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </PublicSettingsProvider>
    </BrowserRouter>
  );
}
