import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { APP_ROUTES, appPaths, withShareEntry } from '@album-cloud/contracts';
import { useI18n } from '@/design-system.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import { ErrorState, PublicMobileLoadingState } from './shared.js';
import styles from '../features/public.module.css';

interface ResolvedShortLink {
  code: string;
  targetType: 'album' | 'folder' | 'share';
  targetKey: string;
  internalPath: string;
}

/**
 * 统一对外短链入口（/to?code=<6位base62>）：解析内部目标并跳转至规范语义页面。
 */
export function ShortLinkRedirectPage() {
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  const code = (searchParams.get('code') ?? '').trim();
  const navigate = useNavigate();
  const { t } = useI18n();
  const isUnavailableRoute = pathname === '/unavailable';
  const [notFound, setNotFound] = useState(isUnavailableRoute || !code);

  useEffect(() => {
    if (isUnavailableRoute) {
      setNotFound(true);
      return;
    }
    if (!code) {
      setNotFound(true);
      navigate('/unavailable', { replace: true });
      return;
    }
    const controller = new AbortController();
    void publicApiGateway
      .get<ResolvedShortLink>(
        publicApiGateway.paths.public.shortLinkResolve(code),
        { signal: controller.signal },
      )
      .then((resolved) => {
        if (controller.signal.aborted) return;
        const rawPath =
          resolved.internalPath ||
          (resolved.targetType === 'album'
            ? appPaths.album(resolved.targetKey)
            : resolved.targetType === 'folder'
              ? appPaths.folder(resolved.targetKey)
              : resolved.targetType === 'share'
                ? appPaths.share(resolved.targetKey)
                : APP_ROUTES.home);
        const nextPath =
          resolved.targetType === 'album' ||
          resolved.targetType === 'folder' ||
          resolved.targetType === 'share'
            ? withShareEntry(rawPath)
            : rawPath;
        navigate(nextPath, { replace: true });
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError')
        ) {
          return;
        }
        setNotFound(true);
        navigate('/unavailable', { replace: true });
      });
    return () => {
      controller.abort();
    };
  }, [code, isUnavailableRoute, navigate]);

  if (!notFound) {
    return (
      <main className={`${styles.page} @container`}>
        <PublicMobileLoadingState label={t('common.loading')} variant="album" />
      </main>
    );
  }

  return <ErrorState message={t('common.albumNotFound')} />;
}

export default ShortLinkRedirectPage;
