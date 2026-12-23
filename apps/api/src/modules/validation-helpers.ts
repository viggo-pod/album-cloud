import { isIP } from 'node:net';

import { z } from 'zod';

const uuidSchema = z.uuid();

/**
 * 校验路由或请求中的 UUID 参数，避免非法字符串直传 PostgreSQL 触发 22P02 50x 异常。
 */
export function parseUuidParam(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * 转义 LIKE / ILIKE 模式中的通配符（%、_、\），防止模糊查询通配符注入或全表扫描。
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * 判断底层数据库异常（含 Drizzle cause 包装）是否匹配指定 PostgreSQL SQLSTATE。
 */
export function isDatabaseErrorCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === code) return true;
    current = record.cause;
  }
  return false;
}

function isDisallowedIpHost(hostname: string): boolean {
  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  const normalized = bare.toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized === 'metadata.google.internal'
  ) {
    return true;
  }
  const ipVersion = isIP(normalized);
  if (ipVersion === 4) {
    const octets = normalized.split('.').map(Number);
    const [a = -1, b = -1] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (ipVersion === 6) {
    // 拦截回环、未指定、IPv4-mapped IPv6（含 WHATWG hex 规范形式如 ::ffff:a9fe:a9fe）、NAT64、链路本地(fe80::/10)、私网(fc00::/7) 与组播(ff00::/8)
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('::ffff:') ||
      normalized.startsWith('64:ff9b:') ||
      /^fe[89ab][0-9a-f]:/.test(normalized) ||
      /^f[cd][0-9a-f]{2}:/.test(normalized) ||
      /^ff[0-9a-f]{2}:/.test(normalized)
    );
  }
  return false;
}

/**
 * 校验面向公网展示/跳转的外部 HTTP(S) URL，拦截凭据注入与内网/元数据 SSRF 地址。
 */
export function isSafePublicHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    if (!url.hostname || isDisallowedIpHost(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}
