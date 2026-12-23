import { isIP } from 'node:net';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { buildApiErrorBody, resolveRequestLocale } from '../i18n/index.js';
import { recordRateLimitHit } from './metrics.js';

interface Counter {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /**
   * 'ip'：按客户端可信 IP 维度（默认）；
   * 'subject'：有 discriminator 时优先按账号/业务主体隔离（避免 CGNAT 共享 IP 牵连）。
   */
  keyBy?: 'ip' | 'subject';
}

const counters = new Map<string, Counter>();
const MAX_COUNTERS = 10_000;

/**
 * 在可信代理/Cloudflare 环境下解析真实客户端 IP：
 * 仅当 Fastify 启用了 trustProxy 时才读取 CF-Connecting-IP，防止客户端直连源站伪造请求头绕过限流。
 */
export function resolveRateLimitClientIp(request: FastifyRequest): string {
  const trustProxyEnabled = Boolean(
    (request.server as { initialConfig?: { trustProxy?: unknown } }).initialConfig
      ?.trustProxy,
  );
  if (trustProxyEnabled) {
    const cfHeader = request.headers['cf-connecting-ip'];
    const rawCfIp = Array.isArray(cfHeader) ? cfHeader[0] : cfHeader;
    const candidate = rawCfIp?.trim();
    if (candidate && isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return request.ip;
}

// 惰性清理过期限流计数并在超容时淘汰最早记录，防止长周期运行下内存 Map 无限膨胀 OOM
function pruneCounters(now: number): void {
  if (counters.size < MAX_COUNTERS) return;
  for (const [key, entry] of counters) {
    if (entry.resetAt <= now) {
      counters.delete(key);
    }
  }
  while (counters.size >= MAX_COUNTERS) {
    const oldestKey = counters.keys().next().value;
    if (oldestKey === undefined) break;
    counters.delete(oldestKey);
  }
}

export function enforceRequestRate(
  request: FastifyRequest,
  reply: FastifyReply,
  scope: string,
  max: number,
  windowMs: number,
  discriminator?: string,
  options?: RateLimitOptions,
): boolean {
  const now = Date.now();
  const clientIp = resolveRateLimitClientIp(request);
  const identity =
    options?.keyBy === 'subject' && discriminator
      ? `${scope}:subject:${discriminator}`
      : `${scope}:${clientIp}:${discriminator ?? ''}`;
  const current = counters.get(identity);
  if (!current) {
    pruneCounters(now);
  } else {
    // 刷新 LRU 顺序
    counters.delete(identity);
  }
  const counter =
    !current || current.resetAt <= now
      ? { count: 0, resetAt: now + windowMs }
      : current;
  counter.count += 1;
  counters.set(identity, counter);
  if (counter.count <= max) return true;
  recordRateLimitHit(scope);
  reply
    .code(429)
    .header('retry-after', Math.ceil((counter.resetAt - now) / 1_000))
    .send(
      buildApiErrorBody({
        code: 'RATE_LIMITED',
        messageKey: 'api.common.tooManyRequests',
        locale: resolveRequestLocale(request),
        requestId: request.id,
      }),
    );
  return false;
}

export function resetRequestRate(
  request: FastifyRequest,
  scope: string,
  discriminator?: string,
  options?: RateLimitOptions,
): void {
  const clientIp = resolveRateLimitClientIp(request);
  const identity =
    options?.keyBy === 'subject' && discriminator
      ? `${scope}:subject:${discriminator}`
      : `${scope}:${clientIp}:${discriminator ?? ''}`;
  counters.delete(identity);
}
