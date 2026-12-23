/** 公共浏览器 Web Push 订阅工具：集中处理 VAPID 解码、SW 探测、超时保护与订阅载荷归一化。 */

const DEFAULT_BROWSER_PUSH_TIMEOUT_MS = 8_000;
const DEFAULT_UNSUBSCRIBE_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T | undefined>((resolve, reject) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
    promise.then(
      (value) => {
        if (timer !== undefined) clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (timer !== undefined) clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function toBase64Url(value: string): string {
  return value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeApplicationServerKey(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

/** 检测当前浏览器环境是否支持 Web Push（无痕模式常禁用 PushManager / Service Worker）。 */
export function isBrowserPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'Notification' in window &&
    'PushManager' in window
  );
}

/** 获取当前已注册的 Service Worker，避免无 SW 时调用 ready 永久挂起。 */
export async function getActiveServiceWorkerRegistration(): Promise<
  ServiceWorkerRegistration | undefined
> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return undefined;
  }
  return navigator.serviceWorker.getRegistration();
}

/** 将浏览器原生 PushSubscriptionJSON 归一化为后端所需订阅结构（过滤多余运行态字段并兼容 Safari 标准 Base64）。 */
export function normalizePushSubscription(
  raw: PushSubscriptionJSON | undefined,
): PushSubscriptionJSON | undefined {
  const endpoint = raw?.endpoint;
  const auth = raw?.keys?.auth;
  const p256dh = raw?.keys?.p256dh;
  if (!endpoint || !auth || !p256dh) return undefined;
  return {
    endpoint,
    keys: {
      auth: toBase64Url(auth),
      p256dh: toBase64Url(p256dh),
    },
  };
}

/** 确保当前浏览器对已注册 Service Worker 获取或创建 Web Push 订阅凭据（带超时防推送服务挂起）。 */
export async function ensureBrowserPushSubscription(
  publicKey: string,
  timeoutMs = DEFAULT_BROWSER_PUSH_TIMEOUT_MS,
): Promise<PushSubscriptionJSON | undefined> {
  const registration = await withTimeout(
    getActiveServiceWorkerRegistration(),
    timeoutMs,
  );
  if (!registration || !('pushManager' in registration)) {
    return undefined;
  }
  const existing = await withTimeout(
    registration.pushManager.getSubscription(),
    timeoutMs,
  );
  if (existing) {
    return normalizePushSubscription(existing.toJSON());
  }
  const created = await withTimeout(
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeApplicationServerKey(publicKey),
    }),
    timeoutMs,
  );
  if (!created) return undefined;
  return normalizePushSubscription(created.toJSON());
}

/** 退订当前浏览器已登记的 Web Push 凭据（带短超时，避免 SW 异常阻塞退订流程）。 */
export async function unsubscribeBrowserPush(
  timeoutMs = DEFAULT_UNSUBSCRIBE_TIMEOUT_MS,
): Promise<void> {
  const registration = await withTimeout(
    getActiveServiceWorkerRegistration(),
    timeoutMs,
  );
  const subscription = registration?.pushManager
    ? await withTimeout(registration.pushManager.getSubscription(), timeoutMs)
    : undefined;
  if (subscription) {
    await withTimeout(subscription.unsubscribe(), timeoutMs);
  }
}
