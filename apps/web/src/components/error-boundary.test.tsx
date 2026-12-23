import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ErrorBoundary,
  buildSanitizedClientErrorPayload,
  reportClientBoundaryError,
  type ClientErrorReportPayload,
} from './error-boundary.js';

describe('ErrorBoundary & sanitized client error telemetry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('derives error fallback state and renders normal children when healthy', () => {
    const html = renderToStaticMarkup(
      createElement(
        ErrorBoundary,
        { scope: 'public', homeHref: '/' },
        createElement('span', null, 'healthy-content'),
      ),
    );
    expect(html).toContain('healthy-content');
    expect(html).not.toContain('app-error-boundary');
    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ hasError: true });
  });

  it('captures component error, strips query strings via pathname-only payload, and reports to client-errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', { location: { pathname: '/albums/demo-1' } });

    const onError = vi.fn<(payload: ClientErrorReportPayload) => void>();
    const boundary = new ErrorBoundary({
      scope: 'admin',
      homeHref: '/admin',
      children: null,
      onError,
    });

    boundary.componentDidCatch(new Error('Crash inside editor'), {
      componentStack: '\n    at AdminAlbumEditorPage',
    });

    expect(onError).toHaveBeenCalledTimes(1);
    const payload = onError.mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      scope: 'admin',
      message: 'Crash inside editor',
      pathname: '/albums/demo-1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/public/client-errors',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
      }),
    );

    // 验证极端超长文本被安全截断
    const longPayload = buildSanitizedClientErrorPayload(
      'public',
      new Error('X'.repeat(500)),
      'S'.repeat(1500),
      `/${'p'.repeat(250)}`,
    );
    expect(longPayload.message.length).toBe(300);
    expect(longPayload.pathname?.length).toBe(200);
    expect(longPayload.stack?.length).toBe(1000);

    await expect(reportClientBoundaryError(longPayload)).resolves.toBeUndefined();
  });
});
