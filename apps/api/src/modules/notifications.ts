import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { pushSubscriptions, visitors } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { sendLocalizedError } from '../i18n/index.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import {
  encryptPushSecret,
  hashPushEndpoint,
  isAllowedPushEndpoint,
  type WebPushAdapter,
} from '../infra/web-push.js';
import { assertTrustedOrigin } from './auth.js';
import { findVisitorId, visitorFor } from './visitor-session.js';

// 兼容浏览器 PushSubscription.toJSON() 标准字段 expirationTime，避免严格模式拒绝真实订阅
export const pushInputSchema = z
  .object({
    endpoint: z.string().url().max(2_048),
    expirationTime: z.number().nullable().optional(),
    keys: z
      .object({
        auth: z.string().regex(/^[A-Za-z0-9+/_-]{22,24}={0,2}$/),
        p256dh: z.string().regex(/^[A-Za-z0-9+/_-]{86,88}={0,2}$/),
      })
      .strict(),
  })
  .strict();

/** 注册访客 Web Push 上新订阅与退订路由。 */
export function registerPushRoutes(
  app: FastifyInstance,
  options: {
    appOrigin: string;
    cookieSecure: boolean;
    database: Database;
    publicBaseUrl: string;
    webPushAdapter?: WebPushAdapter;
    pushEncryptionKey?: string;
    vapidPublicKey?: string;
  },
): void {
  const { database } = options;

  app.get('/api/v1/public/push-subscription', async (request, reply) => {
    const visitorId = await findVisitorId(request, database);
    if (!visitorId) {
      reply.send({
        data: {
          available: Boolean(options.webPushAdapter && options.pushEncryptionKey),
          subscribed: true,
          pushRegistered: false,
          publicKey: options.vapidPublicKey ?? null,
        },
      });
      return;
    }
    const [[visitorRow], [subscription]] = await Promise.all([
      database
        .select({ newArrivalAlerts: visitors.newArrivalAlerts })
        .from(visitors)
        .where(eq(visitors.id, visitorId))
        .limit(1),
      database
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.visitorId, visitorId),
            eq(pushSubscriptions.active, true),
          ),
        )
        .limit(1),
    ]);
    reply.send({
      data: {
        available: Boolean(options.webPushAdapter && options.pushEncryptionKey),
        subscribed: visitorRow ? Boolean(visitorRow.newArrivalAlerts) : true,
        pushRegistered: Boolean(subscription),
        publicKey: options.vapidPublicKey ?? null,
      },
    });
  });

  // 用户态新品上新提醒开关：不看店铺是否配置推送，状态值直接持久化到数据库
  app.put('/api/v1/public/push-subscription', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    if (!enforceRequestRate(request, reply, 'push-subscription', 20, 60_000))
      return;
    const toggleSchema = z
      .object({
        enabled: z.boolean(),
        locale: z.enum(['zh-CN', 'en-US']).optional(),
        subscription: pushInputSchema.optional(),
      })
      .strict();
    const parsed = toggleSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.notifications.invalidPreferences',
        requestId: request.id,
      });
      return;
    }
    const visitorId = await visitorFor(
      request,
      reply,
      database,
      options.cookieSecure,
    );
    if (!visitorId) return;
    await database
      .update(visitors)
      .set({ newArrivalAlerts: parsed.data.enabled, lastSeenAt: new Date() })
      .where(eq(visitors.id, visitorId));

    const storePushConfigured = Boolean(
      options.webPushAdapter && options.pushEncryptionKey,
    );
    let pushRegistered = false;

    if (!parsed.data.enabled) {
      await database
        .update(pushSubscriptions)
        .set({ active: false, updatedAt: new Date() })
        .where(eq(pushSubscriptions.visitorId, visitorId));
    } else if (
      storePushConfigured &&
      options.pushEncryptionKey &&
      parsed.data.subscription &&
      isAllowedPushEndpoint(parsed.data.subscription.endpoint)
    ) {
      const endpointHash = hashPushEndpoint(parsed.data.subscription.endpoint);
      const endpointCiphertext = encryptPushSecret(
        parsed.data.subscription.endpoint,
        options.pushEncryptionKey,
      );
      const keysCiphertext = encryptPushSecret(
        JSON.stringify(parsed.data.subscription.keys),
        options.pushEncryptionKey,
      );
      const [sub] = await database
        .insert(pushSubscriptions)
        .values({
          visitorId,
          endpointHash,
          endpointCiphertext,
          keysCiphertext,
          locale: parsed.data.locale ?? 'zh-CN',
        })
        .onConflictDoUpdate({
          target: pushSubscriptions.endpointHash,
          set: {
            endpointCiphertext,
            keysCiphertext,
            ...(parsed.data.locale ? { locale: parsed.data.locale } : {}),
            active: true,
            updatedAt: new Date(),
          },
          setWhere: eq(pushSubscriptions.visitorId, visitorId),
        })
        .returning({ id: pushSubscriptions.id });
      pushRegistered = Boolean(sub);
    } else if (parsed.data.locale) {
      // 用户仅切换界面语言时，同步更新现有订阅语言，确保下一次上新推送语种匹配
      await database
        .update(pushSubscriptions)
        .set({ locale: parsed.data.locale, updatedAt: new Date() })
        .where(eq(pushSubscriptions.visitorId, visitorId));
    }

    reply.send({
      data: {
        subscribed: parsed.data.enabled,
        available: storePushConfigured,
        pushRegistered,
        effective: Boolean(
          parsed.data.enabled && storePushConfigured && pushRegistered,
        ),
        publicKey: options.vapidPublicKey ?? null,
      },
    });
  });

  app.post('/api/v1/public/push-subscription', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    if (!enforceRequestRate(request, reply, 'push-subscription', 5, 60_000))
      return;
    if (!options.webPushAdapter || !options.pushEncryptionKey) {
      sendLocalizedError(reply, {
        status: 503,
        code: 'INTERNAL_ERROR',
        messageKey: 'api.notifications.unavailable',
        requestId: request.id,
      });
      return;
    }
    const parsed = pushInputSchema.safeParse(request.body);
    if (
      !parsed.success ||
      !isAllowedPushEndpoint(parsed.data?.endpoint ?? '')
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.notifications.invalidSubscription',
        requestId: request.id,
      });
      return;
    }
    const visitorId = await visitorFor(
      request,
      reply,
      database,
      options.cookieSecure,
    );
    if (!visitorId) return;
    const endpointHash = hashPushEndpoint(parsed.data.endpoint);
    const endpointCiphertext = encryptPushSecret(
      parsed.data.endpoint,
      options.pushEncryptionKey,
    );
    const keysCiphertext = encryptPushSecret(
      JSON.stringify(parsed.data.keys),
      options.pushEncryptionKey,
    );
    const [subscription] = await database
      .insert(pushSubscriptions)
      .values({
        visitorId,
        endpointHash,
        endpointCiphertext,
        keysCiphertext,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpointHash,
        set: {
          endpointCiphertext,
          keysCiphertext,
          active: true,
          updatedAt: new Date(),
        },
        setWhere: eq(pushSubscriptions.visitorId, visitorId),
      })
      .returning({ id: pushSubscriptions.id });
    if (!subscription) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.notifications.endpointBoundElsewhere',
        requestId: request.id,
      });
      return;
    }
    reply.code(201).send({ data: { subscribed: true } });
  });

  app.delete('/api/v1/public/push-subscription', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    if (!enforceRequestRate(request, reply, 'push-subscription', 5, 60_000))
      return;
    const parsed = z
      .object({ endpoint: pushInputSchema.shape.endpoint })
      .strict()
      .safeParse(request.body);
    if (!parsed.success || !isAllowedPushEndpoint(parsed.data.endpoint)) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.notifications.invalidEndpoint',
        requestId: request.id,
      });
      return;
    }
    const visitorId = await findVisitorId(request, database);
    if (!visitorId) {
      reply.send({ data: { subscribed: false } });
      return;
    }
    await database
      .update(pushSubscriptions)
      .set({ active: false, updatedAt: new Date() })
      .where(
        and(
          eq(pushSubscriptions.visitorId, visitorId),
          eq(
            pushSubscriptions.endpointHash,
            hashPushEndpoint(parsed.data.endpoint),
          ),
        ),
      );
    reply.send({ data: { subscribed: false } });
  });
}

/** 在调用方事务内级联清理访客 Web Push 订阅并关闭上新提醒开关（跨模块服务接口）。 */
export async function clearVisitorPushSubscriptions(
  executor: Pick<Database, 'select' | 'delete' | 'update'>,
  visitorKeyHash: string,
): Promise<number> {
  const [visitorRow] = await executor
    .select({ id: visitors.id })
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, visitorKeyHash))
    .limit(1);
  if (!visitorRow) return 0;
  const deletedSubs = await executor
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.visitorId, visitorRow.id))
    .returning({ id: pushSubscriptions.id });
  await executor
    .update(visitors)
    .set({ newArrivalAlerts: false })
    .where(eq(visitors.id, visitorRow.id));
  return deletedSubs.length;
}
