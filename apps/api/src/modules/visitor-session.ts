import { createHash, randomBytes } from 'node:crypto';

import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { visitors } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';

const VISITOR_COOKIE = 'album_visitor';
const VISITOR_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
const VISITOR_COOKIE_REGEX = /^[A-Za-z0-9_-]{32,200}$/;
const visitorHash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** 只读查找当前访客 ID（不创建新访客记录、不签发 Cookie），用于公开 GET/DELETE 查询避免空浏览写库。 */
export async function findVisitorId(
  request: FastifyRequest,
  database: Database,
): Promise<string | null> {
  const value = request.cookies?.[VISITOR_COOKIE];
  if (!value || !VISITOR_COOKIE_REGEX.test(value)) return null;
  const keyHash = visitorHash(value);
  const [existing] = await database
    .select({ id: visitors.id })
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, keyHash))
    .limit(1);
  return existing?.id ?? null;
}

/**
 * 获取或创建匿名访客标识（用于 Web Push 订阅提醒偏好持久化，不做访客注册或登录）。
 * 为防会话固定攻击与客户端低熵令牌注入：若传入 Cookie 未命中既有记录，必须丢弃并重新由服务端签发 256-bit 随机令牌。
 */
export async function visitorFor(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  cookieSecure: boolean,
): Promise<string | null> {
  const incomingValue = request.cookies?.[VISITOR_COOKIE];
  if (incomingValue && VISITOR_COOKIE_REGEX.test(incomingValue)) {
    const incomingHash = visitorHash(incomingValue);
    const [existing] = await database
      .select()
      .from(visitors)
      .where(eq(visitors.visitorKeyHash, incomingHash))
      .limit(1);
    if (existing) {
      reply.setCookie(VISITOR_COOKIE, incomingValue, {
        httpOnly: true,
        secure: cookieSecure,
        sameSite: 'lax',
        path: '/',
        maxAge: VISITOR_COOKIE_MAX_AGE_SECONDS,
      });
      await database
        .update(visitors)
        .set({ lastSeenAt: new Date() })
        .where(eq(visitors.id, existing.id));
      return existing.id;
    }
  }

  // 新建访客 ID 前执行按 IP 的滑动窗口防刷限流，防止频繁清缓存无限建号膨胀数据库
  if (!enforceRequestRate(request, reply, 'visitor-create-ip', 5, 60_000)) {
    return null;
  }
  const freshToken = randomBytes(32).toString('base64url');
  const freshHash = visitorHash(freshToken);
  reply.setCookie(VISITOR_COOKIE, freshToken, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: VISITOR_COOKIE_MAX_AGE_SECONDS,
  });
  const [created] = await database
    .insert(visitors)
    .values({ visitorKeyHash: freshHash })
    .onConflictDoNothing({ target: visitors.visitorKeyHash })
    .returning({ id: visitors.id });
  if (created) return created.id;
  const [raced] = await database
    .select({ id: visitors.id })
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, freshHash))
    .limit(1);
  return raced?.id ?? null;
}
