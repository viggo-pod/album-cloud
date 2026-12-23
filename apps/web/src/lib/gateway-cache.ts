import { apiPaths } from '@album-cloud/contracts';

import {
  IDEMPOTENCY_HEADER,
  requestBlob,
  requestFormData,
  requestJson,
  requestJsonEnvelope,
} from './api-client.js';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface GatewayCache {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T, ttlMs: number): T;
  invalidate(prefix?: string): void;
  cachedGet<T>(url: string, ttlMs: number, init?: RequestInit): Promise<T>;
}

/** 创建带 TTL 的轻量 GET 缓存实例，供用户端网关与商家端网关各自隔离持有。 */
export function createGatewayCache(): GatewayCache {
  const store = new Map<string, CacheEntry<unknown>>();

  function get<T>(key: string): T | undefined {
    const entry = store.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  function set<T>(key: string, value: T, ttlMs: number): T {
    if (ttlMs > 0) {
      store.set(key, {
        value,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return value;
  }

  function invalidate(prefix?: string): void {
    if (!prefix) {
      store.clear();
      return;
    }
    for (const key of store.keys()) {
      if (key.startsWith(prefix)) {
        store.delete(key);
      }
    }
  }

  async function cachedGet<T>(
    url: string,
    ttlMs: number,
    init: RequestInit = {},
  ): Promise<T> {
    if (init.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const cached = get<T>(url);
    if (cached !== undefined) {
      return cached;
    }
    const value = await requestJson<T>(url, { ...init, method: 'GET' });
    return set(url, value, ttlMs);
  }

  return {
    get,
    set,
    invalidate,
    cachedGet,
  };
}

/** 构造用户端与商家端共享的基础 HTTP 请求、缓存失效与短链创建方法，消除重复网关样板。 */
export function createGatewayBase(cache: GatewayCache) {
  function sendWithBody<T>(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    init: RequestInit = {},
  ): Promise<T> {
    return requestJson<T>(path, {
      ...init,
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  return {
    invalidateCache(prefix?: string): void {
      cache.invalidate(prefix);
    },

    get<T>(path: string, init: RequestInit = {}): Promise<T> {
      return requestJson<T>(path, { ...init, method: 'GET' });
    },

    cachedGet<T>(path: string, ttlMs: number, init: RequestInit = {}): Promise<T> {
      return cache.cachedGet<T>(path, ttlMs, init);
    },

    post<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
      return sendWithBody<T>('POST', path, body, init);
    },

    postEnvelope<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
      return requestJsonEnvelope<T>(path, {
        ...init,
        method: 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },

    postIdempotent<T>(
      path: string,
      body: unknown,
      idempotencyKey: string,
      init: RequestInit = {},
    ): Promise<T> {
      const headers = new Headers(init.headers);
      headers.set(IDEMPOTENCY_HEADER, idempotencyKey);
      return sendWithBody<T>('POST', path, body, { ...init, headers });
    },

    put<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
      return sendWithBody<T>('PUT', path, body, init);
    },

    patch<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
      return sendWithBody<T>('PATCH', path, body, init);
    },

    delete<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
      return sendWithBody<T>('DELETE', path, body, init);
    },

    postForm: requestFormData,
    download: requestBlob,

    createShortLink(payload: {
      targetType: string;
      targetKey: string;
    }): Promise<{ code: string; shortPath: string }> {
      return sendWithBody<{ code: string; shortPath: string }>(
        'POST',
        apiPaths.public.shortLinks,
        payload,
      );
    },
  };
}
