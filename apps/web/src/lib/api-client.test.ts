import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../i18n/index.js';
import { sanitizeContactHref } from '../design-system.js';
import {
  ApiClientError,
  CSRF_HEADER,
  IDEMPOTENCY_HEADER,
  normalizeApiUrl,
  requestJson,
  requestJsonEnvelope,
  resolveApiErrorMessage,
} from './api-client.js';

describe('requestJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('attaches X-AC-Request CSRF header on mutations without forcing JSON content-type on empty bodies', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await requestJson('/api/v1/admin/albums/example/publish', {
      method: 'POST',
    });

    const [, postInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const postHeaders = new Headers(postInit.headers);
    expect(postHeaders.has('content-type')).toBe(false);
    expect(postHeaders.get(CSRF_HEADER)).toBe('1');

    await requestJson('/api/v1/public/settings');
    const [, getInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const getHeaders = new Headers(getInit.headers);
    expect(getHeaders.has(CSRF_HEADER)).toBe(false);
  });

  it('preserves top-level response fields such as arrivalNotice in requestJsonEnvelope', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: { id: 'p-1', status: 'published' },
            arrivalNotice: {
              campaignId: 'c-1',
              qualifiedCount: 2,
              silent: false,
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const envelope = await requestJsonEnvelope<{
      data: { id: string };
      arrivalNotice: { campaignId: string; qualifiedCount: number };
    }>('/api/v1/admin/products/p-1/publish', { method: 'POST' });

    expect(envelope.data.id).toBe('p-1');
    expect(envelope.arrivalNotice.campaignId).toBe('c-1');
    expect(envelope.arrivalNotice.qualifiedCount).toBe(2);
  });

  it('normalizes legacy unversioned /api paths to /api/v1', () => {
    expect(normalizeApiUrl('/api/public/settings')).toBe(
      '/api/v1/public/settings',
    );
    expect(normalizeApiUrl('/api/v1/public/settings')).toBe(
      '/api/v1/public/settings',
    );
  });

  it('deduplicates concurrent identical GET requests and preserves StrictMode remounts', async () => {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              new Response(
                JSON.stringify({ data: { storeName: 'Studio' } }),
                {
                  status: 200,
                  headers: { 'content-type': 'application/json' },
                },
              ),
            );
          }, 10);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    // 模拟多个组件同时挂载请求同一 GET 接口
    const [a, b, c] = await Promise.all([
      requestJson<{ storeName: string }>('/api/v1/public/settings'),
      requestJson<{ storeName: string }>('/api/v1/public/settings'),
      requestJson<{ storeName: string }>('/api/v1/public/settings'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.storeName).toBe('Studio');
    expect(b.storeName).toBe('Studio');
    expect(c.storeName).toBe('Studio');

    // 模拟 StrictMode 首轮卸载 abort 后紧接着二次挂载复用同一请求
    const controller1 = new AbortController();
    const firstAttempt = requestJson<{ profile: { handle: string } }>(
      '/api/v1/social/me',
      { signal: controller1.signal },
    );
    controller1.abort();
    const controller2 = new AbortController();
    const secondAttempt = requestJson<{ profile: { handle: string } }>(
      '/api/v1/social/me',
      { signal: controller2.signal },
    );

    await expect(firstAttempt).rejects.toMatchObject({ name: 'AbortError' });
    await expect(secondAttempt).resolves.toEqual({ storeName: 'Studio' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent mutations sharing the same X-Idempotency-Key', async () => {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              new Response(JSON.stringify({ data: { id: 'lead-1' } }), {
                status: 201,
                headers: { 'content-type': 'application/json' },
              }),
            );
          }, 10);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const headers = { [IDEMPOTENCY_HEADER]: 'idem-key-concurrent-1' };
    const [r1, r2] = await Promise.all([
      requestJson<{ id: string }>('/api/v1/public/leads', {
        method: 'POST',
        headers,
        body: JSON.stringify({ contact: 'a@example.com' }),
      }),
      requestJson<{ id: string }>('/api/v1/public/leads', {
        method: 'POST',
        headers,
        body: JSON.stringify({ contact: 'a@example.com' }),
      }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r1).toEqual({ id: 'lead-1' });
    expect(r2).toEqual({ id: 'lead-1' });
  });

  it('sends Accept-Language header and resolves localized API errors and contact hrefs', async () => {
    await i18n.changeLanguage('zh-CN');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_ERROR',
            messageKey: 'api.engagement.invalidContactTarget',
            message: '联系目标无效或私密分享访问已失效',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    let caught: unknown;
    try {
      await requestJson('/api/v1/public/contact-clicks', {
        method: 'POST',
        body: '{}',
      });
    } catch (error) {
      caught = error;
    }

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('Accept-Language')).toBe('zh-CN');
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).messageKey).toBe(
      'api.engagement.invalidContactTarget',
    );
    expect(resolveApiErrorMessage(caught, 'Fallback')).toBe(
      '联系目标无效或私密分享访问已失效',
    );

    expect(sanitizeContactHref('tel:+61400000000')).toBe('tel:+61400000000');
    expect(sanitizeContactHref('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeContactHref('https://wa.me/61400')).toBe('https://wa.me/61400');
    expect(sanitizeContactHref('javascript:alert(1)')).toBeUndefined();
  });
});
