import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  createLocalizedTextSchema,
  DEFAULT_SUBSCRIPTION_SETTINGS,
  newArrivalConfigSchema,
  resolveLocalizedText,
  subscriptionSettingsUpdateSchema,
  type ArrivalNotifyMode,
  type LocalizedTextValue,
  type NewArrivalConfig,
} from '@album-cloud/contracts';
import { z } from 'zod';

import {
  albums,
  auditLogs,
  media,
  newArrivalCampaignItems,
  newArrivalCampaigns,
  pushDeliveries,
  pushSubscriptions,
  storeSettings,
  taskQueueTasks,
  visitors,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  tApi,
  type ApiLocale,
  type ApiMessageKey,
} from '../i18n/index.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';
import {
  decryptPushSecret,
  isAllowedPushEndpoint,
  webPushTopicForCampaign,
  type BrowserPushSubscription,
  type WebPushAdapter,
  WebPushDeliveryError,
} from '../infra/web-push.js';
import {
  sendFeishuWebhookMessage,
  type FeishuWebhookConfig,
} from './feishu-webhook.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import {
  autoCompleteLocalizedTextMap,
  type TranslationAdapter,
} from './content-translations.js';
import { albumFolderChainIsPublicSql } from './album-lifecycle.js';
import { pushInputSchema } from './notifications.js';
import { parseUuidParam } from './validation-helpers.js';

export type DbExecutor =
  | Database
  | Parameters<Parameters<Database['transaction']>[0]>[0];

export type ArrivalTriggerSource =
  | 'album_publish'
  | 'album_patch'
  | 'album_items'
  | 'folder_visibility'
  | 'directory_batch_move';

const DELIVERY_CONCURRENCY = 10;

const campaignPatchSchema = z
  .object({
    customTitle: createLocalizedTextSchema(120),
    customBody: createLocalizedTextSchema(240),
  })
  .strict();

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
): void {
  sendLocalizedError(reply, { status, code, messageKey, requestId });
}

/** 归一化解析单店上新配置，保证旧数据或缺失字段始终回落到安全默认值（600s 聚合窗口 + 日上限 3 次）。 */
export function parseNewArrivalConfig(raw: unknown): NewArrivalConfig {
  const parsed = newArrivalConfigSchema.safeParse(raw ?? {});
  return parsed.success
    ? parsed.data
    : {
        enabled: true,
        windowSeconds: 600,
        dailyCapPerVisitor: 3,
      };
}

/** 判定公开可见相册条件：已发布、visibility='public'、未软删、未过期，且所在文件夹完整祖先链公开未删。 */
function isPublicAlbumCondition(organizationId: string) {
  return and(
    eq(albums.organizationId, organizationId),
    eq(albums.status, 'published'),
    eq(albums.visibility, 'public'),
    isNull(albums.deletedAt),
    sql`(${albums.expiresAt} IS NULL OR ${albums.expiresAt} > now())`,
    albumFolderChainIsPublicSql(),
  );
}

/** 查询给定候选相册中当前对外公域真正可见的相册 ID 集合。 */
export async function findPubliclyVisibleAlbumIds(
  db: DbExecutor,
  organizationId: string,
  albumIds: readonly string[],
): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(albumIds));
  if (!uniqueIds.length) return new Set();
  const rows = await db
    .select({ id: albums.id })
    .from(albums)
    .where(and(inArray(albums.id, uniqueIds), isPublicAlbumCondition(organizationId)));
  return new Set(rows.map((row) => row.id));
}

/**
 * 订阅提醒公域相册准入评估与防轰炸聚合入队：
 * 1. 仅当相册已发布、公开可见、未删除且未过期时，视为进入公域曝光；
 * 2. 以 `albums.publicFirstPublishedAt IS NULL` 原子抢占防止重复通知；
 * 3. `notifyMode === 'silent'` 或全局开关关闭时仅落库首次公域时间（静默发布），不发推送；
 * 4. 在 `windowSeconds`（默认 600s）聚合窗口内复用当前 `pending_window` 批次合并发送。
 */
export async function evaluateAndEnqueuePublicArrivals(
  db: DbExecutor,
  input: {
    organizationId: string;
    candidateAlbumIds?: readonly string[];
    albumId?: string;
    triggerSource: ArrivalTriggerSource;
    notifyMode?: ArrivalNotifyMode;
    now?: Date;
    windowSecondsOverride?: number;
  },
): Promise<{
  qualifiedAlbumIds: string[];
  campaignId: string | null;
  windowEndsAt: Date | null;
  silent: boolean;
}> {
  const explicitIds = input.candidateAlbumIds
    ? Array.from(new Set(input.candidateAlbumIds))
    : input.albumId
      ? [input.albumId]
      : undefined;
  if (explicitIds && explicitIds.length === 0) {
    return {
      qualifiedAlbumIds: [],
      campaignId: null,
      windowEndsAt: null,
      silent: false,
    };
  }
  const now = input.now ?? new Date();
  const executeInTx = async <T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> => {
    const maybeDatabase = db as { transaction?: Database['transaction'] };
    return typeof maybeDatabase.transaction === 'function'
      ? maybeDatabase.transaction((tx) => fn(tx))
      : fn(db);
  };

  return executeInTx(async (tx) => {
    const candidates = await tx
      .select({ id: albums.id })
      .from(albums)
      .where(
        and(
          isPublicAlbumCondition(input.organizationId),
          isNull(albums.publicFirstPublishedAt),
          explicitIds ? inArray(albums.id, explicitIds) : undefined,
        ),
      );
    if (!candidates.length) {
      return {
        qualifiedAlbumIds: [],
        campaignId: null,
        windowEndsAt: null,
        silent: false,
      };
    }

    const candidateIds = candidates.map((row) => row.id);
    const claimed = await tx
      .update(albums)
      .set({
        publicFirstPublishedAt: now,
      })
      .where(
        and(
          isPublicAlbumCondition(input.organizationId),
          inArray(albums.id, candidateIds),
          isNull(albums.publicFirstPublishedAt),
        ),
      )
      .returning({ id: albums.id });

    const claimedIds = claimed.map((row) => row.id);
    if (!claimedIds.length) {
      return {
        qualifiedAlbumIds: [],
        campaignId: null,
        windowEndsAt: null,
        silent: false,
      };
    }

    const [configSetting] = await tx
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, input.organizationId),
          eq(storeSettings.key, 'newArrivalConfig'),
        ),
      )
      .limit(1);
    const config = parseNewArrivalConfig(configSetting?.value);

    if (!config.enabled || input.notifyMode === 'silent') {
      return {
        qualifiedAlbumIds: claimedIds,
        campaignId: null,
        windowEndsAt: null,
        silent: true,
      };
    }

    // 同一店铺串行化窗口创建与追加，防止并发触发生成重复 pending_window 批次
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`new_arrival:${input.organizationId}`}))`,
    );

    const [openCampaign] = await tx
      .select()
      .from(newArrivalCampaigns)
      .where(
        and(
          eq(newArrivalCampaigns.organizationId, input.organizationId),
          eq(newArrivalCampaigns.status, 'pending_window'),
          gt(newArrivalCampaigns.windowEndsAt, now),
        ),
      )
      .orderBy(desc(newArrivalCampaigns.createdAt))
      .limit(1)
      .for('update');

    if (openCampaign) {
      await tx
        .insert(newArrivalCampaignItems)
        .values(
          claimedIds.map((albumId) => ({
            campaignId: openCampaign.id,
            albumId,
          })),
        )
        .onConflictDoNothing();
      await tx
        .update(newArrivalCampaigns)
        .set({ updatedAt: now })
        .where(
          and(
            eq(newArrivalCampaigns.id, openCampaign.id),
            eq(newArrivalCampaigns.status, 'pending_window'),
          ),
        );
      return {
        qualifiedAlbumIds: claimedIds,
        campaignId: openCampaign.id,
        windowEndsAt: openCampaign.windowEndsAt,
        silent: false,
      };
    }

    const windowSeconds =
      input.windowSecondsOverride !== undefined
        ? Math.max(0, input.windowSecondsOverride)
        : config.windowSeconds;
    const windowEndsAt = new Date(now.getTime() + windowSeconds * 1_000);
    const [createdCampaign] = await tx
      .insert(newArrivalCampaigns)
      .values({
        organizationId: input.organizationId,
        status: 'pending_window',
        triggerSource: input.triggerSource,
        windowEndsAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!createdCampaign) {
      return {
        qualifiedAlbumIds: claimedIds,
        campaignId: null,
        windowEndsAt: null,
        silent: false,
      };
    }

    await tx
      .insert(newArrivalCampaignItems)
      .values(
        claimedIds.map((albumId) => ({
          campaignId: createdCampaign.id,
          albumId,
        })),
      )
      .onConflictDoNothing();

    await tx
      .insert(taskQueueTasks)
      .values({
        organizationId: input.organizationId,
        kind: 'report',
        payload: {
          task: 'new-arrival-campaign',
          campaignId: createdCampaign.id,
        },
        idempotencyKey: `new-arrival-campaign:${createdCampaign.id}`,
        availableAt: windowEndsAt,
        maxAttempts: 3,
      })
      .onConflictDoNothing();

    return {
      qualifiedAlbumIds: claimedIds,
      campaignId: createdCampaign.id,
      windowEndsAt,
      silent: false,
    };
  });
}

/** 构造按订阅者语言定制的富媒体订阅提醒推送载荷（指向公域相册或公开目录）。 */
export function buildArrivalPushMessage(input: {
  campaignId: string;
  customTitle: LocalizedTextValue | null;
  customBody: LocalizedTextValue | null;
  locale: 'zh-CN' | 'en-US';
  storeName: string;
  publicBaseUrl: string;
  albums: Array<{
    id: string;
    title: string;
    slug: string;
    coverMediaId: string | null;
    coverPublished: boolean;
  }>;
}): {
  title: string;
  body: string;
  url: string;
  image?: string;
  tag: string;
} {
  const baseUrl = input.publicBaseUrl.replace(/\/$/, '');
  const first = input.albums[0]!;
  const isSingle = input.albums.length === 1;
  const locale: ApiLocale = input.locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const count = input.albums.length;
  const sampleNames = input.albums
    .slice(0, 2)
    .map((item) => item.title)
    .join(' / ');

  const defaultTitle = isSingle
    ? first.title
    : tApi(locale, 'api.arrivals.digestTitle', {
        storeName: input.storeName,
        count,
      });
  const defaultBody = isSingle
    ? tApi(locale, 'api.arrivals.singleBody')
    : tApi(locale, 'api.arrivals.digestBody', { sampleNames });

  const url = isSingle
    ? `${baseUrl}/albums/${encodeURIComponent(first.slug)}?arrivalCampaign=${encodeURIComponent(input.campaignId)}`
    : `${baseUrl}/?newArrivals=${encodeURIComponent(input.campaignId)}`;
  const coverSource = input.albums.find(
    (item) => item.coverMediaId && item.coverPublished,
  );

  const resolvedCustomTitle = resolveLocalizedText(
    input.customTitle,
    locale,
    '',
  );
  const resolvedCustomBody = resolveLocalizedText(
    input.customBody,
    locale,
    '',
  );

  return {
    title: (resolvedCustomTitle || defaultTitle).slice(0, 120),
    body: (resolvedCustomBody || defaultBody).slice(0, 240),
    url,
    ...(coverSource?.coverMediaId
      ? { image: `${baseUrl}/media/${coverSource.coverMediaId}/medium` }
      : {}),
    tag: `new-arrival-campaign:${input.campaignId}`,
  };
}

/** 根据 push_deliveries 持久化明细幂等回算批次送达/失败/频控计数。 */
async function syncCampaignDeliveryMetrics(
  database: Database,
  campaignId: string,
  extra?: Partial<{
    status: 'sending' | 'completed';
    sentAt: Date;
  }>,
): Promise<void> {
  const rows = await database
    .select({
      status: pushDeliveries.status,
      errorCode: pushDeliveries.errorCode,
      count: sql<number>`count(*)::int`,
    })
    .from(pushDeliveries)
    .where(eq(pushDeliveries.campaignId, campaignId))
    .groupBy(pushDeliveries.status, pushDeliveries.errorCode);
  let sentCount = 0;
  let failedCount = 0;
  let skippedCapCount = 0;
  for (const row of rows) {
    const count = Number(row.count);
    if (row.status === 'sent') {
      sentCount += count;
    } else if (
      row.status === 'failed' &&
      row.errorCode === 'daily_cap_reached'
    ) {
      skippedCapCount += count;
    } else if (row.status === 'failed') {
      failedCount += count;
    }
  }
  await database
    .update(newArrivalCampaigns)
    .set({
      sentCount,
      failedCount,
      skippedCapCount,
      ...(extra ?? {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(newArrivalCampaigns.id, campaignId),
        // 仅在仍处于发送态时回写统计与完结态，防止旧租约 Worker 覆盖已 completed/cancelled 批次
        eq(newArrivalCampaigns.status, 'sending'),
      ),
    );
}

/** Worker 执行上新聚合批次任务：二次核验公域状态 -> 日频控过滤 -> 10 路分片并发推送 -> 统计闭环。 */
export async function runNewArrivalCampaignTask(options: {
  database: Database;
  encryptionKey?: string;
  publicBaseUrl: string;
  pushAdapter?: WebPushAdapter;
  task: TaskRecord;
  assertLease: () => Promise<void>;
  feishuWebhook?: FeishuWebhookConfig;
  storeName?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const campaignIdResult = z.uuid().safeParse(options.task.payload.campaignId);
  if (!campaignIdResult.success) {
    throw new Error('New-arrival campaign task has invalid campaignId');
  }
  const campaignId = campaignIdResult.data;

  // 原子抢占执行态：若后台已取消或已完成则立即退出，杜绝覆盖 cancelled/skipped 状态
  const [campaign] = await options.database
    .update(newArrivalCampaigns)
    .set({ status: 'sending', updatedAt: new Date() })
    .where(
      and(
        eq(newArrivalCampaigns.id, campaignId),
        inArray(newArrivalCampaigns.status, ['pending_window', 'sending']),
      ),
    )
    .returning();
  if (!campaign) {
    return;
  }

  const validAlbumsRaw = await options.database
    .select({
      id: albums.id,
      title: albums.title,
      slug: albums.slug,
      coverMediaId: albums.coverMediaId,
      coverStatus: media.publicationStatus,
      coverProcessingStatus: media.processingStatus,
      coverDeletedAt: media.deletedAt,
      createdAt: newArrivalCampaignItems.createdAt,
    })
    .from(newArrivalCampaignItems)
    .innerJoin(albums, eq(newArrivalCampaignItems.albumId, albums.id))
    .leftJoin(media, eq(albums.coverMediaId, media.id))
    .where(
      and(
        eq(newArrivalCampaignItems.campaignId, campaign.id),
        isPublicAlbumCondition(campaign.organizationId),
      ),
    )
    .orderBy(asc(newArrivalCampaignItems.createdAt), asc(albums.id));

  const validAlbums = validAlbumsRaw.map((row) => ({
    id: row.id,
    title: row.title,
    slug: row.slug,
    coverMediaId: row.coverMediaId,
    coverPublished:
      row.coverStatus === 'published' &&
      row.coverProcessingStatus === 'ready' &&
      row.coverDeletedAt === null,
  }));

  if (!validAlbums.length) {
    await options.database
      .update(newArrivalCampaigns)
      .set({ status: 'skipped', updatedAt: new Date() })
      .where(
        and(
          eq(newArrivalCampaigns.id, campaign.id),
          eq(newArrivalCampaigns.status, 'sending'),
        ),
      );
    return;
  }

  const leadAlbum = validAlbums[0]!;
  const [settingsRows, subscribers] = await Promise.all([
    options.database
      .select({ key: storeSettings.key, value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, campaign.organizationId),
          inArray(storeSettings.key, [
            'newArrivalConfig',
            'storeName',
            'locale',
          ]),
        ),
      ),
    options.database
      .select({
        id: pushSubscriptions.id,
        endpointCiphertext: pushSubscriptions.endpointCiphertext,
        keysCiphertext: pushSubscriptions.keysCiphertext,
        locale: pushSubscriptions.locale,
      })
      .from(pushSubscriptions)
      .innerJoin(visitors, eq(pushSubscriptions.visitorId, visitors.id))
      .where(
        and(
          eq(pushSubscriptions.active, true),
          eq(visitors.newArrivalAlerts, true),
        ),
      ),
  ]);

  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]));
  const config = parseNewArrivalConfig(settingsMap.get('newArrivalConfig'));
  if (!config.enabled) {
    await options.database
      .update(newArrivalCampaigns)
      .set({ status: 'skipped', updatedAt: new Date() })
      .where(
        and(
          eq(newArrivalCampaigns.id, campaign.id),
          eq(newArrivalCampaigns.status, 'sending'),
        ),
      );
    return;
  }

  const fallbackLocale: 'zh-CN' | 'en-US' =
    settingsMap.get('locale') === 'en-US' ? 'en-US' : 'zh-CN';
  const rawStoreName = settingsMap.get('storeName');
  const storeName =
    typeof rawStoreName === 'string' && rawStoreName.trim()
      ? rawStoreName.trim()
      : fallbackLocale === 'zh-CN'
        ? '店铺上新'
        : 'Store Arrivals';

  await options.database
    .update(newArrivalCampaigns)
    .set({
      targetAudienceCount: subscribers.length,
      updatedAt: new Date(),
    })
    .where(eq(newArrivalCampaigns.id, campaign.id));

  if (!subscribers.length) {
    await syncCampaignDeliveryMetrics(options.database, campaign.id, {
      status: 'completed',
      sentAt: new Date(),
    });
    if (options.feishuWebhook?.webhookUrl) {
      const storeLabel = options.storeName?.trim() || 'Album Cloud';
      const albumTitle = leadAlbum.title || '新品相册';
      const albumLabel =
        validAlbums.length > 1
          ? `《${albumTitle}》等 ${validAlbums.length} 个相册`
          : `《${albumTitle}》`;
      await sendFeishuWebhookMessage(
        options.feishuWebhook,
        `[${storeLabel}] 新品相册 Web Push 推送完成：${albumLabel}（成功送达 0 人，无有效订阅访客）`,
        options.fetchImpl,
      ).catch(() => undefined);
    }
    return;
  }

  if (!options.pushAdapter || !options.encryptionKey) {
    throw new Error('Web Push is not configured');
  }

  // 日频控统计：计算各订阅自今日 UTC 零点以来已送达的推送数，超出上限自动抑制打扰
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const subIds = subscribers.map((item) => item.id);
  const [dailyRows, existingCampaignRows] = await Promise.all([
    options.database
      .select({
        subscriptionId: pushDeliveries.subscriptionId,
        sentToday: sql<number>`count(*)::int`,
      })
      .from(pushDeliveries)
      .where(
        and(
          inArray(pushDeliveries.subscriptionId, subIds),
          eq(pushDeliveries.status, 'sent'),
          gte(pushDeliveries.sentAt, todayStart),
        ),
      )
      .groupBy(pushDeliveries.subscriptionId),
    options.database
      .select({
        subscriptionId: pushDeliveries.subscriptionId,
        status: pushDeliveries.status,
      })
      .from(pushDeliveries)
      .where(
        and(
          eq(pushDeliveries.campaignId, campaign.id),
          inArray(pushDeliveries.subscriptionId, subIds),
        ),
      ),
  ]);

  const dailySentMap = new Map(
    dailyRows.map((row) => [row.subscriptionId, Number(row.sentToday)]),
  );
  const existingStatusMap = new Map(
    existingCampaignRows.map((row) => [row.subscriptionId, row.status]),
  );

  const targetsToSend: typeof subscribers = [];
  const newQueuedTargets: typeof subscribers = [];
  const dailyCapQueuedIds: string[] = [];
  const dailyCapInsertIds: string[] = [];
  for (const sub of subscribers) {
    const prevStatus = existingStatusMap.get(sub.id);
    if (prevStatus === 'sent' || prevStatus === 'failed') continue;
    const sentToday = dailySentMap.get(sub.id) ?? 0;
    if (sentToday >= config.dailyCapPerVisitor) {
      if (prevStatus === 'queued') {
        dailyCapQueuedIds.push(sub.id);
      } else {
        dailyCapInsertIds.push(sub.id);
      }
      continue;
    }
    targetsToSend.push(sub);
    if (!prevStatus) {
      newQueuedTargets.push(sub);
    }
  }

  if (dailyCapQueuedIds.length) {
    await options.database
      .update(pushDeliveries)
      .set({
        status: 'failed',
        errorCode: 'daily_cap_reached',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(pushDeliveries.campaignId, campaign.id),
          inArray(pushDeliveries.subscriptionId, dailyCapQueuedIds),
          eq(pushDeliveries.status, 'queued'),
        ),
      );
  }
  if (dailyCapInsertIds.length) {
    await options.database
      .insert(pushDeliveries)
      .values(
        dailyCapInsertIds.map((subscriptionId) => ({
          campaignId: campaign.id,
          subscriptionId,
          albumId: leadAlbum.id,
          status: 'failed' as const,
          errorCode: 'daily_cap_reached',
        })),
      )
      .onConflictDoNothing();
  }

  if (newQueuedTargets.length) {
    await options.database
      .insert(pushDeliveries)
      .values(
        newQueuedTargets.map((sub) => ({
          campaignId: campaign.id,
          subscriptionId: sub.id,
          albumId: leadAlbum.id,
          status: 'queued' as const,
        })),
      )
      .onConflictDoNothing();
  }

  const zhPayload = buildArrivalPushMessage({
    campaignId: campaign.id,
    customTitle: campaign.customTitle,
    customBody: campaign.customBody,
    locale: 'zh-CN',
    storeName,
    publicBaseUrl: options.publicBaseUrl,
    albums: validAlbums,
  });
  const enPayload = buildArrivalPushMessage({
    campaignId: campaign.id,
    customTitle: campaign.customTitle,
    customBody: campaign.customBody,
    locale: 'en-US',
    storeName,
    publicBaseUrl: options.publicBaseUrl,
    albums: validAlbums,
  });
  const topic = webPushTopicForCampaign(campaign.id);

  let shouldRetry = false;
  let loopCompleted = false;
  let leaseLost = false;
  try {
    for (
      let offset = 0;
      offset < targetsToSend.length;
      offset += DELIVERY_CONCURRENCY
    ) {
      try {
        await options.assertLease();
      } catch (error) {
        leaseLost = true;
        throw error;
      }
      const chunk = targetsToSend.slice(offset, offset + DELIVERY_CONCURRENCY);
      await Promise.allSettled(
        chunk.map(async (sub) => {
          const now = new Date();
          try {
            const endpoint = decryptPushSecret(
              sub.endpointCiphertext,
              options.encryptionKey!,
            );
            if (!isAllowedPushEndpoint(endpoint)) {
              await Promise.all([
                options.database
                  .update(pushSubscriptions)
                  .set({ active: false, updatedAt: now })
                  .where(eq(pushSubscriptions.id, sub.id)),
                options.database
                  .update(pushDeliveries)
                  .set({
                    status: 'failed',
                    errorCode: 'invalid_endpoint',
                    updatedAt: now,
                  })
                  .where(
                    and(
                      eq(pushDeliveries.campaignId, campaign.id),
                      eq(pushDeliveries.subscriptionId, sub.id),
                    ),
                  ),
              ]);
              return;
            }
            const keys = JSON.parse(
              decryptPushSecret(sub.keysCiphertext, options.encryptionKey!),
            ) as BrowserPushSubscription['keys'];
            let locale: 'zh-CN' | 'en-US' = fallbackLocale;
            if (sub.locale === 'en-US' || sub.locale === 'zh-CN') {
              locale = sub.locale;
            }
            const payload = locale === 'zh-CN' ? zhPayload : enPayload;

            await options.pushAdapter!.send({ endpoint, keys }, payload, topic);

            await Promise.all([
              options.database
                .update(pushDeliveries)
                .set({
                  status: 'sent',
                  attempts: sql`${pushDeliveries.attempts} + 1`,
                  errorCode: null,
                  sentAt: now,
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(pushDeliveries.campaignId, campaign.id),
                    eq(pushDeliveries.subscriptionId, sub.id),
                  ),
                ),
              options.database
                .update(pushSubscriptions)
                .set({
                  lastDeliveredAt: now,
                  failureCount: 0,
                  updatedAt: now,
                })
                .where(eq(pushSubscriptions.id, sub.id)),
            ]);
          } catch (error) {
            const statusCode =
              error instanceof WebPushDeliveryError ? error.statusCode : undefined;
            const expired = statusCode === 404 || statusCode === 410;
            const finalAttempt =
              expired || options.task.attempts >= options.task.maxAttempts;
            await options.database
              .update(pushDeliveries)
              .set({
                status: finalAttempt ? 'failed' : 'queued',
                attempts: sql`${pushDeliveries.attempts} + 1`,
                errorCode: expired ? 'endpoint_expired' : 'delivery_failed',
                updatedAt: now,
              })
              .where(
                and(
                  eq(pushDeliveries.campaignId, campaign.id),
                  eq(pushDeliveries.subscriptionId, sub.id),
                ),
              );
            if (expired) {
              await options.database
                .update(pushSubscriptions)
                .set({
                  active: false,
                  failureCount: sql`${pushSubscriptions.failureCount} + 1`,
                  updatedAt: now,
                })
                .where(eq(pushSubscriptions.id, sub.id));
            } else {
              await options.database
                .update(pushSubscriptions)
                .set({
                  failureCount: sql`${pushSubscriptions.failureCount} + 1`,
                  updatedAt: now,
                })
                .where(eq(pushSubscriptions.id, sub.id));
              shouldRetry = true;
            }
          }
        }),
      );
    }
    loopCompleted = true;
  } finally {
    // 仅在未丢失租约时回算指标；且仅当完整跑完发送循环后才允许标记 completed，防止异常中断误结单
    if (!leaseLost) {
      const finished =
        loopCompleted &&
        (!shouldRetry || options.task.attempts >= options.task.maxAttempts);
      await syncCampaignDeliveryMetrics(options.database, campaign.id, {
        status: finished ? 'completed' : 'sending',
        ...(finished ? { sentAt: new Date() } : {}),
      });

      if (finished && options.feishuWebhook?.webhookUrl) {
        const storeLabel = options.storeName?.trim() || 'Album Cloud';
        const albumTitle = leadAlbum.title || '新品相册';
        const albumLabel =
          validAlbums.length > 1
            ? `《${albumTitle}》等 ${validAlbums.length} 个相册`
            : `《${albumTitle}》`;
        const [updatedCampaign] = await options.database
          .select({
            sentCount: newArrivalCampaigns.sentCount,
            failedCount: newArrivalCampaigns.failedCount,
            skippedCapCount: newArrivalCampaigns.skippedCapCount,
          })
          .from(newArrivalCampaigns)
          .where(eq(newArrivalCampaigns.id, campaign.id))
          .limit(1);
        const sent = updatedCampaign?.sentCount ?? 0;
        const failed = updatedCampaign?.failedCount ?? 0;
        const cap = updatedCampaign?.skippedCapCount ?? 0;
        const extraNote = cap > 0 ? `，频控跳过 ${cap} 人` : '';
        await sendFeishuWebhookMessage(
          options.feishuWebhook,
          `[${storeLabel}] 新品相册 Web Push 推送完成：${albumLabel}（成功送达 ${sent} 人，失效退订 ${failed} 人${extraNote}）`,
          options.fetchImpl,
        ).catch(() => undefined);
      }
    }
  }

  if (shouldRetry && options.task.attempts < options.task.maxAttempts) {
    throw new Error('One or more Web Push campaign deliveries failed');
  }
}

/** 注册商家端上新推送中心路由：战报汇总、等待期编辑、立即发送、取消与测试预览。 */
export function registerNewArrivalAdminRoutes(
  app: FastifyInstance,
  options: {
    appOrigin?: string;
    database: Database;
    publicBaseUrl?: string;
    webPushAdapter?: WebPushAdapter;
    translationAdapter?: TranslationAdapter;
    taskQueue?: TaskQueue;
  },
): void {
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);
  const publicBaseUrl = options.publicBaseUrl?.trim() || appOrigin;

  app.get('/api/v1/admin/new-arrivals/summary', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.read',
    );
    if (!admin) return;

    const [
      [configSetting],
      [storeSetting],
      [optedInRow],
      [activeDevicesRow],
      campaignRows,
    ] = await Promise.all([
      options.database
        .select({ value: storeSettings.value })
        .from(storeSettings)
        .where(
          and(
            eq(storeSettings.organizationId, admin.organizationId!),
            eq(storeSettings.key, 'newArrivalConfig'),
          ),
        )
        .limit(1),
      options.database
        .select({ value: storeSettings.value })
        .from(storeSettings)
        .where(
          and(
            eq(storeSettings.organizationId, admin.organizationId!),
            eq(storeSettings.key, 'storeName'),
          ),
        )
        .limit(1),
      options.database
        .select({ total: sql<number>`count(*)::int` })
        .from(visitors)
        .where(eq(visitors.newArrivalAlerts, true)),
      options.database
        .select({ total: sql<number>`count(*)::int` })
        .from(pushSubscriptions)
        .innerJoin(visitors, eq(pushSubscriptions.visitorId, visitors.id))
        .where(
          and(
            eq(pushSubscriptions.active, true),
            eq(visitors.newArrivalAlerts, true),
          ),
        ),
      options.database
        .select()
        .from(newArrivalCampaigns)
        .where(eq(newArrivalCampaigns.organizationId, admin.organizationId!))
        .orderBy(desc(newArrivalCampaigns.createdAt))
        .limit(20),
    ]);

    const campaignIds = campaignRows.map((c) => c.id);
    const itemsByCampaign = new Map<
      string,
      Array<{ id: string; name: string; slug: string; coverMediaId: string | null }>
    >();
    if (campaignIds.length) {
      const itemRows = await options.database
        .select({
          campaignId: newArrivalCampaignItems.campaignId,
          id: albums.id,
          name: albums.title,
          slug: albums.slug,
          coverMediaId: albums.coverMediaId,
        })
        .from(newArrivalCampaignItems)
        .innerJoin(albums, eq(newArrivalCampaignItems.albumId, albums.id))
        .where(inArray(newArrivalCampaignItems.campaignId, campaignIds));
      for (const row of itemRows) {
        const list = itemsByCampaign.get(row.campaignId) ?? [];
        list.push({
          id: row.id,
          name: row.name,
          slug: row.slug,
          coverMediaId: row.coverMediaId,
        });
        itemsByCampaign.set(row.campaignId, list);
      }
    }

    const config = parseNewArrivalConfig(configSetting?.value);
    const storeName =
      typeof storeSetting?.value === 'string' && storeSetting.value.trim()
        ? storeSetting.value.trim()
        : 'Store Arrivals';

    reply.send({
      data: {
        config,
        pushConfigured: Boolean(options.webPushAdapter),
        storeName,
        subscriberStats: {
          optedInVisitors: Number(optedInRow?.total ?? 0),
          activeDevices: Number(activeDevicesRow?.total ?? 0),
        },
        campaigns: campaignRows.map((row) => {
          const items = itemsByCampaign.get(row.id) ?? [];
          return {
            id: row.id,
            status: row.status,
            triggerSource: row.triggerSource,
            customTitle: row.customTitle,
            customBody: row.customBody,
            windowEndsAt: row.windowEndsAt,
            sentAt: row.sentAt,
            targetAudienceCount: row.targetAudienceCount,
            sentCount: row.sentCount,
            failedCount: row.failedCount,
            skippedCapCount: row.skippedCapCount,
            clickCount: row.clickCount,
            itemCount: items.length,
            previewItems: items.slice(0, 5),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          };
        }),
      },
    });
  });

  app.patch('/api/v1/admin/new-arrivals/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.arrivals.campaignNotFound', request.id);
      return;
    }
    const parsed = campaignPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.arrivals.invalidCampaignUpdate',
        request.id,
      );
      return;
    }
    let nextCustomTitle = parsed.data.customTitle;
    let nextCustomBody = parsed.data.customBody;
    const pendingLocalizedFields: Array<'customTitle' | 'customBody'> = [];
    if (parsed.data.customTitle !== undefined) {
      const completed = await autoCompleteLocalizedTextMap({
        value: parsed.data.customTitle,
        adapter: options.translationAdapter,
        maxLength: 120,
        timeoutMs: 3_000,
      });
      nextCustomTitle = completed.map;
      if (completed.map && completed.pendingTargets.length > 0) {
        pendingLocalizedFields.push('customTitle');
      }
    }
    if (parsed.data.customBody !== undefined) {
      const completed = await autoCompleteLocalizedTextMap({
        value: parsed.data.customBody,
        adapter: options.translationAdapter,
        maxLength: 240,
        timeoutMs: 3_000,
      });
      nextCustomBody = completed.map;
      if (completed.map && completed.pendingTargets.length > 0) {
        pendingLocalizedFields.push('customBody');
      }
    }
    const [updated] = await options.database
      .update(newArrivalCampaigns)
      .set({
        ...(nextCustomTitle !== undefined ? { customTitle: nextCustomTitle } : {}),
        ...(nextCustomBody !== undefined ? { customBody: nextCustomBody } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(newArrivalCampaigns.id, id),
          eq(newArrivalCampaigns.organizationId, admin.organizationId!),
          eq(newArrivalCampaigns.status, 'pending_window'),
        ),
      )
      .returning();
    if (!updated) {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.arrivals.notPendingWindow',
        request.id,
      );
      return;
    }
    if (options.taskQueue && pendingLocalizedFields.length > 0) {
      for (const field of pendingLocalizedFields) {
        await options.taskQueue
          .enqueue({
            organizationId: admin.organizationId!,
            kind: 'translation',
            payload: {
              task: 'localized-copy',
              target: 'new_arrival_campaign',
              campaignId: updated.id,
              field,
            },
            idempotencyKey: `localized-copy:campaign:${updated.id}:${field}:${Date.now()}`,
          })
          .catch(() => undefined);
      }
    }
    reply.send({ data: updated });
  });

  app.post('/api/v1/admin/new-arrivals/:id/send-now', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.arrivals.campaignNotFound', request.id);
      return;
    }
    const now = new Date();
    const updated = await options.database.transaction(async (tx) => {
      const [campaign] = await tx
        .update(newArrivalCampaigns)
        .set({ windowEndsAt: now, updatedAt: now })
        .where(
          and(
            eq(newArrivalCampaigns.id, id),
            eq(newArrivalCampaigns.organizationId, admin.organizationId!),
            eq(newArrivalCampaigns.status, 'pending_window'),
          ),
        )
        .returning();
      if (!campaign) return null;
      await tx
        .update(taskQueueTasks)
        .set({ availableAt: now, updatedAt: now })
        .where(
          and(
            eq(taskQueueTasks.organizationId, admin.organizationId!),
            eq(taskQueueTasks.kind, 'report'),
            inArray(taskQueueTasks.status, ['queued', 'retry']),
            sql`${taskQueueTasks.payload}->>'task' = 'new-arrival-campaign'`,
            sql`${taskQueueTasks.payload}->>'campaignId' = ${id}`,
          ),
        );
      await tx.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'new_arrival_campaign.send_now',
        targetType: 'new_arrival_campaign',
        targetId: id,
        summary: {},
      });
      return campaign;
    });
    if (!updated) {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.arrivals.notWaitingToSend',
        request.id,
      );
      return;
    }
    reply.send({ data: updated });
  });

  app.post('/api/v1/admin/new-arrivals/:id/cancel', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.arrivals.campaignNotFound', request.id);
      return;
    }
    const now = new Date();
    const cancelled = await options.database.transaction(async (tx) => {
      const [campaign] = await tx
        .update(newArrivalCampaigns)
        .set({ status: 'cancelled', updatedAt: now })
        .where(
          and(
            eq(newArrivalCampaigns.id, id),
            eq(newArrivalCampaigns.organizationId, admin.organizationId!),
            eq(newArrivalCampaigns.status, 'pending_window'),
          ),
        )
        .returning();
      if (!campaign) return null;
      await tx
        .update(taskQueueTasks)
        .set({ status: 'cancelled', updatedAt: now })
        .where(
          and(
            eq(taskQueueTasks.organizationId, admin.organizationId!),
            eq(taskQueueTasks.kind, 'report'),
            inArray(taskQueueTasks.status, ['queued', 'retry']),
            sql`${taskQueueTasks.payload}->>'task' = 'new-arrival-campaign'`,
            sql`${taskQueueTasks.payload}->>'campaignId' = ${id}`,
          ),
        );
      await tx.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'new_arrival_campaign.cancel',
        targetType: 'new_arrival_campaign',
        targetId: id,
        summary: {},
      });
      return campaign;
    });
    if (!cancelled) {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.arrivals.cannotCancel',
        request.id,
      );
      return;
    }
    reply.send({ data: cancelled });
  });

  app.post('/api/v1/admin/new-arrivals/test', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.write',
    );
    if (!admin) return;
    if (!options.webPushAdapter) {
      sendError(
        reply,
        503,
        'INTERNAL_ERROR',
        'api.arrivals.pushNotConfigured',
        request.id,
      );
      return;
    }
    const bodySchema = z
      .object({
        subscription: pushInputSchema,
        locale: z.enum(['zh-CN', 'en-US']).default('zh-CN'),
      })
      .strict();
    const parsed = bodySchema.safeParse(request.body);
    if (
      !parsed.success ||
      !isAllowedPushEndpoint(parsed.data.subscription.endpoint)
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.arrivals.invalidPreviewSubscription',
        request.id,
      );
      return;
    }
    const previewLocale: ApiLocale = parsed.data.locale;
    try {
      await options.webPushAdapter.send(
        {
          endpoint: parsed.data.subscription.endpoint,
          keys: parsed.data.subscription.keys,
        },
        {
          title: tApi(previewLocale, 'api.arrivals.previewTitle'),
          body: tApi(previewLocale, 'api.arrivals.previewBody'),
          url: `${publicBaseUrl.replace(/\/$/, '')}/`,
          tag: 'new-arrival-test-preview',
        },
        'new-arrival-test-preview',
      );
      reply.send({ data: { sent: true } });
    } catch (error) {
      const statusCode =
        error instanceof WebPushDeliveryError ? error.statusCode : undefined;
      sendError(
        reply,
        statusCode && statusCode >= 400 && statusCode < 500 ? 400 : 502,
        'UPSTREAM_ERROR',
        statusCode === 404 || statusCode === 410
          ? 'api.arrivals.previewSubscriptionExpired'
          : 'api.arrivals.previewDeliveryFailed',
        request.id,
      );
    }
  });

  // v2 订阅提醒管理接口（统一命名为「订阅提醒」，底层同步 newArrivalConfig 与 Web Push 队列）
  app.get('/api/v1/admin/subscriptions', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.read',
    );
    if (!admin) return;
    const [settingRows, [optedInRow], [activeDevicesRow], campaignRows] =
      await Promise.all([
        options.database
          .select({ key: storeSettings.key, value: storeSettings.value })
          .from(storeSettings)
          .where(
            and(
              eq(storeSettings.organizationId, admin.organizationId!),
              inArray(storeSettings.key, [
                'subscriptionSettings',
                'newArrivalConfig',
              ]),
            ),
          ),
        options.database
          .select({ total: sql<number>`count(*)::int` })
          .from(visitors)
          .where(eq(visitors.newArrivalAlerts, true)),
        options.database
          .select({ total: sql<number>`count(*)::int` })
          .from(pushSubscriptions)
          .innerJoin(visitors, eq(pushSubscriptions.visitorId, visitors.id))
          .where(
            and(
              eq(pushSubscriptions.active, true),
              eq(visitors.newArrivalAlerts, true),
            ),
          ),
        options.database
          .select()
          .from(newArrivalCampaigns)
          .where(eq(newArrivalCampaigns.organizationId, admin.organizationId!))
          .orderBy(desc(newArrivalCampaigns.createdAt))
          .limit(20),
      ]);
    const byKey = new Map(settingRows.map((row) => [row.key, row.value]));
    const parsedSub = subscriptionSettingsUpdateSchema.safeParse(
      byKey.get('subscriptionSettings'),
    );
    const legacyCfg = parseNewArrivalConfig(byKey.get('newArrivalConfig'));
    const settings = parsedSub.success
      ? parsedSub.data
      : {
          enabled: legacyCfg.enabled ?? DEFAULT_SUBSCRIPTION_SETTINGS.enabled,
          debounceMinutes: Math.max(
            2,
            Math.min(30, Math.round(legacyCfg.windowSeconds / 60)),
          ),
        };
    reply.send({
      data: {
        settings,
        pushConfigured: Boolean(options.webPushAdapter),
        subscriberStats: {
          optedInVisitors: Number(optedInRow?.total ?? 0),
          activeDevices: Number(activeDevicesRow?.total ?? 0),
        },
        campaigns: campaignRows,
      },
    });
  });

  app.put('/api/v1/admin/subscriptions', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'settings.write',
    );
    if (!admin) return;
    const parsed = subscriptionSettingsUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.invalid',
        params: { fields: 'subscriptionSettings' },
        requestId: request.id,
      });
      return;
    }
    const now = new Date();
    const [existingLegacy] = await options.database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, admin.organizationId!),
          eq(storeSettings.key, 'newArrivalConfig'),
        ),
      )
      .limit(1);
    const legacyCfg = parseNewArrivalConfig(existingLegacy?.value);
    const syncedLegacy: NewArrivalConfig = {
      enabled: parsed.data.enabled,
      windowSeconds: parsed.data.debounceMinutes * 60,
      dailyCapPerVisitor: legacyCfg.dailyCapPerVisitor,
    };
    const subJsonb = sql`${JSON.stringify(parsed.data)}::jsonb`;
    const legacyJsonb = sql`${JSON.stringify(syncedLegacy)}::jsonb`;
    await options.database.transaction(async (tx) => {
      await tx
        .insert(storeSettings)
        .values({
          organizationId: admin.organizationId!,
          key: 'subscriptionSettings',
          value: subJsonb,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [storeSettings.organizationId, storeSettings.key],
          set: { value: subJsonb, updatedAt: now },
        });
      await tx
        .insert(storeSettings)
        .values({
          organizationId: admin.organizationId!,
          key: 'newArrivalConfig',
          value: legacyJsonb,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [storeSettings.organizationId, storeSettings.key],
          set: { value: legacyJsonb, updatedAt: now },
        });
      await tx.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'subscriptions.settings_updated',
        targetType: 'store_settings',
        summary: parsed.data,
      });
    });
    reply.send({ data: { settings: parsed.data } });
  });

  app.post('/api/v1/admin/subscriptions/notify', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'album.write',
    );
    if (!admin) return;
    const bodySchema = z
      .object({
        campaignId: z.uuid().optional(),
      })
      .strict();
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.common.invalidPayload',
        request.id,
      );
      return;
    }
    const now = new Date();
    const flushed = await options.database.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(newArrivalCampaigns)
        .where(
          and(
            eq(newArrivalCampaigns.organizationId, admin.organizationId!),
            eq(newArrivalCampaigns.status, 'pending_window'),
            ...(parsed.data.campaignId
              ? [eq(newArrivalCampaigns.id, parsed.data.campaignId)]
              : []),
          ),
        )
        .orderBy(desc(newArrivalCampaigns.createdAt))
        .limit(1);
      if (!target) return null;
      const [updated] = await tx
        .update(newArrivalCampaigns)
        .set({ windowEndsAt: now, updatedAt: now })
        .where(eq(newArrivalCampaigns.id, target.id))
        .returning();
      await tx
        .update(taskQueueTasks)
        .set({ availableAt: now, updatedAt: now })
        .where(
          and(
            eq(taskQueueTasks.organizationId, admin.organizationId!),
            eq(taskQueueTasks.kind, 'report'),
            inArray(taskQueueTasks.status, ['queued', 'retry']),
            sql`${taskQueueTasks.payload}->>'task' = 'new-arrival-campaign'`,
            sql`${taskQueueTasks.payload}->>'campaignId' = ${target.id}`,
          ),
        );
      await tx.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'subscriptions.notify_triggered',
        targetType: 'new_arrival_campaign',
        targetId: target.id,
        summary: {},
      });
      return updated ?? target;
    });
    if (!flushed) {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.arrivals.notWaitingToSend',
        request.id,
      );
      return;
    }
    reply.send({
      data: {
        triggered: true,
        campaignId: flushed.id,
        status: flushed.status,
      },
    });
  });
}
