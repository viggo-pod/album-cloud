import { Component, type ErrorInfo, type ReactNode } from 'react';
import { apiPaths } from '@album-cloud/contracts';

import { i18n } from '../i18n/index.js';
import { normalizeApiUrl } from '../lib/api-client.js';

export interface ClientErrorReportPayload {
  scope: 'public' | 'admin';
  message: string;
  pathname?: string;
  stack?: string;
}

export interface ErrorBoundaryProps {
  scope: 'public' | 'admin';
  homeHref: string;
  children?: ReactNode;
  onError?: (payload: ClientErrorReportPayload, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/** 脱敏构造前端异常上报载荷，截断超长文本并避免携带查询串中的潜在令牌/敏感参数。 */
export function buildSanitizedClientErrorPayload(
  scope: 'public' | 'admin',
  error: Error,
  componentStack?: string | null,
  pathname?: string,
): ClientErrorReportPayload {
  const safeMessage =
    (error.message || error.name || 'Unexpected UI error').trim().slice(0, 300) ||
    'Unexpected UI error';
  const safePathname = pathname?.trim().slice(0, 200);
  const rawStack = (componentStack ?? error.stack ?? '').trim();
  const safeStack = rawStack ? rawStack.slice(0, 1000) : undefined;
  return {
    scope,
    message: safeMessage,
    ...(safePathname ? { pathname: safePathname } : {}),
    ...(safeStack ? { stack: safeStack } : {}),
  };
}

/** 非阻塞上报前端运行时崩溃至后端观测端点，失败时静默降级。 */
export function reportClientBoundaryError(
  payload: ClientErrorReportPayload,
): Promise<void> {
  if (typeof fetch !== 'function') return Promise.resolve();
  return fetch(normalizeApiUrl(apiPaths.public.clientErrors), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'accept-language': i18n.language || 'en-US',
    },
    body: JSON.stringify(payload),
    keepalive: true,
  })
    .then(() => undefined)
    .catch(() => undefined);
}

/** 全局 React ErrorBoundary：隔离渲染崩溃并提供刷新/回首页兜底操作。 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const pathname =
      typeof window !== 'undefined' ? window.location.pathname : undefined;
    const payload = buildSanitizedClientErrorPayload(
      this.props.scope,
      error,
      info.componentStack,
      pathname,
    );
    this.props.onError?.(payload, info);
    void reportClientBoundaryError(payload);
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="flex min-h-screen w-full items-center justify-center bg-background p-6 text-foreground"
        data-testid="app-error-boundary"
        role="alert"
      >
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-foreground">
            {i18n.t('common.errorBoundaryTitle')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {i18n.t('common.errorBoundaryDescription')}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.location.reload();
                }
              }}
              type="button"
            >
              {i18n.t('common.errorBoundaryReload')}
            </button>
            <a
              className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-secondary px-4 text-sm font-medium text-secondary-foreground transition-colors hover:bg-muted"
              href={this.props.homeHref}
            >
              {i18n.t('common.errorBoundaryHome')}
            </a>
          </div>
        </div>
      </div>
    );
  }
}
