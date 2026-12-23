// 浏览器本地存储的角色命名空间：用户端与商家端同源共用 localStorage，
// 所有键统一为 `ac:<role>:<name>`，避免同设备同时使用两端时互相覆盖或误清理。
import { isAdminPathname } from '@album-cloud/contracts';

export type StorageRole = 'user' | 'admin';
export type StorageArea = 'local' | 'session';

interface RoleStorageOptions {
  role?: StorageRole;
  area?: StorageArea;
}

const ROLE_KEY_PREFIX = 'ac';

/** 按当前页面路径解析所属角色：商家端入口路径下为 admin，其余均为 user。 */
export function resolveStorageRole(pathname?: string): StorageRole {
  const path =
    pathname ??
    (typeof window !== 'undefined' ? window.location?.pathname : undefined) ??
    '/';
  return isAdminPathname(path) ? 'admin' : 'user';
}

export function roleStoragePrefix(role: StorageRole): string {
  return `${ROLE_KEY_PREFIX}:${role}:`;
}

export function roleStorageKey(
  name: string,
  role: StorageRole = resolveStorageRole(),
): string {
  return `${roleStoragePrefix(role)}${name}`;
}

function resolveArea(area: StorageArea = 'local'): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return area === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

export function readRoleItem(
  name: string,
  options: RoleStorageOptions = {},
): string | null {
  try {
    return (
      resolveArea(options.area)?.getItem(roleStorageKey(name, options.role)) ??
      null
    );
  } catch {
    return null;
  }
}

export function writeRoleItem(
  name: string,
  value: string,
  options: RoleStorageOptions = {},
): void {
  try {
    resolveArea(options.area)?.setItem(roleStorageKey(name, options.role), value);
  } catch {
    // 无痕模式或配额受限时忽略写入异常
  }
}

export function removeRoleItem(
  name: string,
  options: RoleStorageOptions = {},
): void {
  try {
    resolveArea(options.area)?.removeItem(roleStorageKey(name, options.role));
  } catch {
    // 忽略存储异常
  }
}

/** 仅清除指定角色命名空间下的键（localStorage 与 sessionStorage），不触碰另一角色的数据。 */
export function clearRoleStorage(role: StorageRole): void {
  const prefix = roleStoragePrefix(role);
  for (const area of ['local', 'session'] as const) {
    const storage = resolveArea(area);
    if (!storage) continue;
    try {
      const staleKeys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) staleKeys.push(key);
      }
      for (const key of staleKeys) storage.removeItem(key);
    } catch {
      // 忽略存储异常
    }
  }
}

/** 订阅其他标签页对同一角色键的写入（storage 事件仅在其他文档触发，不会回环）。 */
export function subscribeRoleItem(
  name: string,
  listener: () => void,
  role: StorageRole = resolveStorageRole(),
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const targetKey = roleStorageKey(name, role);
  const onStorage = (event: StorageEvent) => {
    // key 为 null 表示整库被 clear()，同样需要刷新
    if (event.key === null || event.key === targetKey) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
