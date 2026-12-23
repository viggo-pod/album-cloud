import { apiPaths } from '@album-cloud/contracts';
import { i18n } from '../i18n/index.js';

export const API_VERSION = 'v1';
export const API_UNAUTHORIZED_EVENT = 'album-cloud:unauthorized';
export const API_MAINTENANCE_EVENT = 'album-cloud:maintenance';
export const CSRF_HEADER = 'X-AC-Request';
export const IDEMPOTENCY_HEADER = 'X-Idempotency-Key';

export function createIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function notifyApiMaintenance(status: number): void {
  if (status === 502 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(API_MAINTENANCE_EVENT));
  }
}

let maintenanceInterceptorInstalled = false;

// 静态拦截原生 fetch，确保任意 API 请求返回 502 时都能触发系统维护蒙版
export function installMaintenanceFetchInterceptor(): void {
  if (
    maintenanceInterceptorInstalled ||
    typeof window === 'undefined' ||
    typeof window.fetch !== 'function'
  ) {
    return;
  }
  maintenanceInterceptorInstalled = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init);
    if (response.status === 502) {
      notifyApiMaintenance(response.status);
    }
    return response;
  };
}

function withCsrfHeader(
  method: string | undefined,
  initHeaders?: HeadersInit,
): Headers {
  const headers = new Headers(initHeaders);
  if (!headers.has('Accept-Language')) {
    headers.set('Accept-Language', i18n.language || 'en-US');
  }
  const normalized = (method ?? 'GET').toUpperCase();
  if (normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS') {
    if (!headers.has(CSRF_HEADER)) {
      headers.set(CSRF_HEADER, '1');
    }
  }
  return headers;
}

export function normalizeApiUrl(url: string): string {
  if (url.startsWith('/api/') && !url.startsWith(`/api/${API_VERSION}/`)) {
    return `/api/${API_VERSION}${url.slice(4)}`;
  }
  return url;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly messageKey?: string;
  readonly messageParams?: Record<string, string | number | boolean>;

  constructor(
    status: number,
    message: string,
    meta?: {
      code?: string;
      messageKey?: string;
      messageParams?: Record<string, string | number | boolean>;
    },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = meta?.code;
    this.messageKey = meta?.messageKey;
    this.messageParams = meta?.messageParams;
  }
}

interface ApiPayload<T> {
  data?: T;
  error?: {
    code?: string;
    message?: string;
    messageKey?: string;
    messageParams?: Record<string, string | number | boolean>;
  };
}

/** 提取适合展示给用户的本地化 API 错误文案：优先前端覆写键值，其次服务端本地化消息，最后回退安全提示。 */
export function resolveApiErrorMessage(
  error: unknown,
  fallbackMessage: string,
): string {
  if (error instanceof ApiClientError) {
    if (error.messageKey) {
      const translated = i18n.t(error.messageKey, {
        ...(error.messageParams ?? {}),
        defaultValue: '',
      });
      if (translated) return translated;
    }
    if (error.message.trim()) return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallbackMessage;
}

async function parseJsonPayload<T>(
  response: Response,
): Promise<ApiPayload<T>> {
  const raw = await response.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as ApiPayload<T>;
  } catch {
    return {};
  }
}

function handleUnauthorized(url: string, status: number): void {
  if (
    status === 401 &&
    typeof window !== 'undefined' &&
    !url.includes('/admin/auth/login') &&
    !url.includes('/admin/auth/me')
  ) {
    window.dispatchEvent(new CustomEvent(API_UNAUTHORIZED_EVENT));
  }
}

function isAbortDomException(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

interface InFlightGetEntry {
  promise: Promise<unknown>;
  controller: AbortController;
  subscribers: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;

// 并发/StrictMode 相同 GET 请求去重池：仅在请求进行中复用同一底层 fetch
const inFlightGetRequests = new Map<string, InFlightGetEntry>();
// 同参数写请求在途防重池：避免用户双击提交触发重复建单/修改
const inFlightMutations = new Map<string, Promise<unknown>>();

function createTimeoutController(
  externalSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; isTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function buildApiError(
  url: string,
  response: Response,
  payload: ApiPayload<unknown>,
): ApiClientError {
  notifyApiMaintenance(response.status);
  handleUnauthorized(url, response.status);
  const meta = {
    code: payload.error?.code,
    messageKey: payload.error?.messageKey,
    messageParams: payload.error?.messageParams,
  };
  if (response.status === 429) {
    const retryAfter = response.headers.get('retry-after');
    const serverMessage = payload.error?.message;
    let message: string;
    if (serverMessage) {
      message = retryAfter ? `${serverMessage} (${retryAfter}s)` : serverMessage;
    } else if (retryAfter) {
      message = i18n.t('common.tooManyRequestsRetry', { seconds: retryAfter });
    } else {
      message = i18n.t('common.tooManyRequests');
    }
    return new ApiClientError(429, message, meta);
  }
  return new ApiClientError(
    response.status,
    payload.error?.message ?? i18n.t('common.requestFailed'),
    meta,
  );
}

function createAbortError(): DOMException {
  return new DOMException(i18n.t('common.requestAborted'), 'AbortError');
}

function attachAbortSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
  onAbort: () => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbort();
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort();
      reject(createAbortError());
    };
    signal.addEventListener('abort', handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', handleAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', handleAbort);
        reject(error);
      },
    );
  });
}

async function executeJsonPayloadFetch<T>(
  url: string,
  init: RequestInit,
  headers: Headers,
): Promise<ApiPayload<T> & Record<string, unknown>> {
  const { signal, cleanup, isTimedOut } = createTimeoutController(
    init.signal,
    DEFAULT_REQUEST_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal,
      credentials: 'include',
      headers,
    });
  } catch (error) {
    if (isTimedOut()) {
      throw new ApiClientError(408, 'Request timed out');
    }
    if (isAbortDomException(error)) {
      throw error;
    }
    throw new ApiClientError(0, 'Network request failed');
  } finally {
    cleanup();
  }
  const payload = await parseJsonPayload<T>(response);
  if (!response.ok) {
    throw buildApiError(url, response, payload);
  }
  return payload as ApiPayload<T> & Record<string, unknown>;
}

/** 发送 JSON 请求并返回完整响应包（保留与 data 并列的顶层元数据字段，如 arrivalNotice）。 */
export async function requestJsonEnvelope<T>(
  input: string,
  init: RequestInit = {},
): Promise<T> {
  const url = normalizeApiUrl(input);
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = withCsrfHeader(method, init.headers);
  if (init.body != null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  // 仅对无自定义请求头且无请求体的幂等 GET 进行并发去重
  const canDeduplicateGet =
    method === 'GET' && init.body == null && !init.headers;

  if (!canDeduplicateGet) {
    const idempotencyHeader = headers.get(IDEMPOTENCY_HEADER)?.trim() ?? '';
    const canDeduplicateMutation =
      method !== 'GET' &&
      method !== 'HEAD' &&
      !init.signal &&
      (init.body == null || typeof init.body === 'string');
    if (!canDeduplicateMutation) {
      return executeJsonPayloadFetch<unknown>(url, init, headers) as Promise<T>;
    }
    const mutationKey = `${method}:${url}:${idempotencyHeader}:${typeof init.body === 'string' ? init.body : ''}`;
    const existing = inFlightMutations.get(mutationKey);
    if (existing) {
      return existing as Promise<T>;
    }
    const pending = executeJsonPayloadFetch<unknown>(url, init, headers).finally(() => {
      if (inFlightMutations.get(mutationKey) === pending) {
        inFlightMutations.delete(mutationKey);
      }
    });
    inFlightMutations.set(mutationKey, pending);
    return pending as Promise<T>;
  }

  if (init.signal?.aborted) {
    throw createAbortError();
  }

  let entry = inFlightGetRequests.get(url);
  if (!entry) {
    const controller = new AbortController();
    const requestPromise = executeJsonPayloadFetch<unknown>(
      url,
      { ...init, method: 'GET', signal: controller.signal },
      headers,
    ).finally(() => {
      if (inFlightGetRequests.get(url) === entry) {
        inFlightGetRequests.delete(url);
      }
    });
    entry = {
      promise: requestPromise,
      controller,
      subscribers: 0,
    };
    inFlightGetRequests.set(url, entry);
  }

  entry.subscribers += 1;
  const activeEntry = entry;
  return attachAbortSignal(activeEntry.promise as Promise<T>, init.signal, () => {
    activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
    // 延迟至微任务检查，兼容 React StrictMode 清理后立即重挂载场景
    queueMicrotask(() => {
      if (
        activeEntry.subscribers === 0 &&
        inFlightGetRequests.get(url) === activeEntry
      ) {
        inFlightGetRequests.delete(url);
        activeEntry.controller.abort();
      }
    });
  });
}

export async function requestJson<T>(
  input: string,
  init: RequestInit = {},
): Promise<T> {
  const payload = await requestJsonEnvelope<ApiPayload<T>>(input, init);
  return payload.data as T;
}

export async function requestFormData<T>(
  input: string,
  formData: FormData,
  init: Omit<RequestInit, 'body' | 'headers'> = { method: 'POST' },
): Promise<T> {
  const url = normalizeApiUrl(input);
  const headers = withCsrfHeader(init.method ?? 'POST');
  const { signal, cleanup, isTimedOut } = createTimeoutController(
    init.signal,
    DEFAULT_UPLOAD_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal,
      headers,
      body: formData,
      credentials: 'include',
    });
  } catch (error) {
    if (isTimedOut()) {
      throw new ApiClientError(408, 'Request timed out');
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiClientError(0, 'Network request failed');
  } finally {
    cleanup();
  }
  const payload = await parseJsonPayload<T>(response);
  if (!response.ok) {
    throw buildApiError(url, response, payload);
  }
  return payload.data as T;
}

export async function requestBlob(
  input: string,
  init: RequestInit = {},
): Promise<Blob> {
  const url = normalizeApiUrl(input);
  const headers = withCsrfHeader(init.method, init.headers);
  if (init.body != null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });
  if (!response.ok) {
    notifyApiMaintenance(response.status);
    handleUnauthorized(url, response.status);
    const payload = await parseJsonPayload<unknown>(response);
    throw new ApiClientError(
      response.status,
      payload.error?.message ?? 'Export failed',
    );
  }
  return response.blob();
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

export function uploadMediaFile(
  file: File,
  onProgress?: (progress: UploadProgress) => void,
): Promise<MediaUploadResult[]> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', normalizeApiUrl(apiPaths.admin.media));
    request.withCredentials = true;
    request.setRequestHeader(CSRF_HEADER, '1');
    request.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      onProgress?.({
        loaded: event.loaded,
        total: event.total,
        percent: Math.round((event.loaded / event.total) * 100),
      });
    };
    request.onerror = () =>
      reject(new ApiClientError(0, 'Network request failed'));
    request.onload = () => {
      let payload: { data?: MediaUploadResult[]; error?: { message?: string } };
      try {
        payload = JSON.parse(request.responseText) as typeof payload;
      } catch {
        reject(new ApiClientError(request.status, 'Invalid server response'));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        const uploadUrl = normalizeApiUrl(apiPaths.admin.media);
        notifyApiMaintenance(request.status);
        handleUnauthorized(uploadUrl, request.status);
        reject(
          new ApiClientError(
            request.status,
            payload.error?.message ?? 'Upload failed',
          ),
        );
        return;
      }
      resolve(payload.data ?? []);
    };
    const formData = new FormData();
    formData.append('file', file, file.name);
    request.send(formData);
  });
}

/** 计算本地待传文件的全量 SHA-256 十六进制指纹，用于秒传预检与分片完整性校验。 */
export async function computeFileSha256Hex(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export async function uploadVideoMediaFile(
  file: File,
  onProgress: (progress: UploadProgress) => void,
  waitIfPaused: () => Promise<void>,
  expectedSha256?: string,
): Promise<MediaUploadResult> {
  const chunkSize = 1024 * 1024;
  const uploadInitKey = createIdempotencyKey();
  const session = await requestJson<{ id: string; chunkSize: number }>(
    apiPaths.admin.mediaUploads,
    {
      method: 'POST',
      headers: { [IDEMPOTENCY_HEADER]: uploadInitKey },
      body: JSON.stringify({
        filename: file.name,
        totalBytes: file.size,
        chunkSize,
        ...(expectedSha256 ? { expectedSha256 } : {}),
      }),
    },
  );
  let loaded = 0;
  try {
    for (let offset = 0; offset < file.size; offset += session.chunkSize) {
      await waitIfPaused();
      const chunk = new Uint8Array(
        await file.slice(offset, offset + session.chunkSize).arrayBuffer(),
      );
      const digest = await crypto.subtle.digest('SHA-256', chunk);
      const sha256 = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      let binary = '';
      for (let index = 0; index < chunk.length; index += 32_768) {
        binary += String.fromCharCode(...chunk.subarray(index, index + 32_768));
      }
      await requestJson(apiPaths.admin.mediaUploadSession(session.id), {
        method: 'PATCH',
        body: JSON.stringify({
          offset,
          chunkBase64: btoa(binary),
          sha256,
        }),
      });
      loaded += chunk.length;
      onProgress({
        loaded,
        total: file.size,
        percent: Math.round((loaded / file.size) * 100),
      });
    }
    return await requestJson<MediaUploadResult>(
      apiPaths.admin.mediaUploadComplete(session.id),
      { method: 'POST', body: JSON.stringify({}) },
    );
  } catch (error) {
    await requestJson(apiPaths.admin.mediaUploadSession(session.id), {
      method: 'DELETE',
      body: JSON.stringify({}),
    }).catch(() => undefined);
    throw error;
  }
}

export interface MediaUploadResult {
  id: string;
  originalName: string;
  kind: 'image' | 'video';
  processingStatus: 'pending' | 'ready' | 'failed';
  processingError: string | null;
}
