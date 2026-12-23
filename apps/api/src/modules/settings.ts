import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createLocalizedTextSchema,
  featureFlagsSchema,
  newArrivalConfigSchema,
  sharePosterTemplateSchema,
  socialLinksSchema,
  storeQrTemplateSchema,
  watermarkConfigSchema,
  type LocalizedTextValue,
} from '@album-cloud/contracts';

import { sendLocalizedError } from '../i18n/index.js';
import { auditLogs, storeSettings } from '../db/schema.js';
import { assertTrustedOrigin, requirePermission, requireTrustedAppOrigin } from './auth.js';
import type { TaskQueue } from '../infra/task-queue.js';
import {
  autoCompleteLocalizedTextMap,
  type TranslationAdapter,
} from './content-translations.js';
import { resolvePublicOrganizationState } from './public-organization.js';
import type { Database } from '../infra/database.js';
import {
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import { isSafePublicHttpUrl } from './validation-helpers.js';

const LOGO_MEDIA_ID_REGEX = /^\/media\/([0-9a-f-]{36})\//i;

function extractLogoMediaId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = LOGO_MEDIA_ID_REGEX.exec(value.trim());
  return match?.[1] ?? null;
}

const SYSTEM_UPLOAD_BYTES_CAP = 512 * 1024 * 1024;
const SYSTEM_BOUND_SETTING_KEYS = new Set(['uploadMaxBytes']);

const trimNullableInput = (value: unknown) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};
const localeSchema = z.enum(['zh-CN', 'en-US']);
const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Time zone must be a valid IANA time zone');
const publicUrlSchema = z
  .url()
  .max(2_000)
  .refine(isSafePublicHttpUrl, 'URL must use a safe public HTTP or HTTPS address');
const logoUrlSchema = z.union([
  publicUrlSchema,
  z
    .string()
    .regex(/^\/media\/[A-Za-z0-9/_-]+$/)
    .max(500),
]);
const nullableLogoUrlSchema = z.preprocess(
  trimNullableInput,
  logoUrlSchema.nullable().optional(),
);
const nullableTrimmedStringSchema = (maxLength: number) =>
  z.preprocess(trimNullableInput, z.string().max(maxLength).nullable().optional());

export const settingsSchema = z
  .object({
    storeName: z.string().trim().min(1).max(120).optional(),
    logoUrl: nullableLogoUrlSchema,
    storeDescription: nullableTrimmedStringSchema(500),
    contactPhone: nullableTrimmedStringSchema(40),
    contactQrMediaId: z.uuid().nullable().optional(),
    socialLinks: socialLinksSchema.optional(),
    uploadMaxBytes: z
      .number()
      .int()
      .positive()
      .max(SYSTEM_UPLOAD_BYTES_CAP)
      .optional(),
    locale: localeSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    sharePosterTemplate: sharePosterTemplateSchema.optional(),
    storeQrTemplate: storeQrTemplateSchema.optional(),
    sharePosterSubtitle: createLocalizedTextSchema(120),
    sharePosterFooterText: createLocalizedTextSchema(240),
    watermarkConfig: watermarkConfigSchema.optional(),
    featureFlags: featureFlagsSchema.optional(),
    newArrivalConfig: newArrivalConfigSchema.optional(),
    legalEntityName: nullableTrimmedStringSchema(160),
    legalContactEmail: z.preprocess(
      trimNullableInput,
      z.email().max(160).nullable().optional(),
    ),
    legalContactAddress: nullableTrimmedStringSchema(240),
    infraProviderName: nullableTrimmedStringSchema(160),
    infraProviderPolicyUrl: z.preprocess(
      trimNullableInput,
      publicUrlSchema.nullable().optional(),
    ),
    icpFilingNumber: nullableTrimmedStringSchema(120),
    policeFilingNumber: nullableTrimmedStringSchema(120),
  })
  .strict();
const publicSettingsQuerySchema = z.object({}).strict();
export const posterCopyTranslateSchema = z
  .object({
    sourceLocale: localeSchema,
    targetLocale: localeSchema,
    subtitle: z.string().trim().max(120).optional().nullable(),
    footerText: z.string().trim().max(240).optional().nullable(),
  })
  .strict()
  .refine((value) => value.sourceLocale !== value.targetLocale, {
    message: 'sourceLocale and targetLocale must be different',
  });

export type FeatureFlag = 'downloads';

export function featureFlagEnabled(
  value: unknown,
  feature: FeatureFlag,
): boolean {
  const parsed = featureFlagsSchema.safeParse(value);
  return parsed.success ? (parsed.data[feature] ?? true) : true;
}

export async function isFeatureEnabled(
  database: Database,
  organizationId: string,
  feature: FeatureFlag,
): Promise<boolean> {
  const [setting] = await database
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, organizationId),
        eq(storeSettings.key, 'featureFlags'),
      ),
    )
    .limit(1);
  return featureFlagEnabled(setting?.value, feature);
}

// 对历史数据库中的设置键值做单键容错解析，避免旧脏值导致整包配置丢失或管理端回传 400
export function sanitizeStoredSettingValue(key: string, rawValue: unknown): unknown {
  const shape = settingsSchema.shape;
  if (!(key in shape)) return undefined;
  let candidate = rawValue;
  if (key === 'featureFlags' && rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
    const rawFlags = rawValue as Record<string, unknown>;
    candidate = {
      ...(typeof rawFlags.downloads === 'boolean' ? { downloads: rawFlags.downloads } : {}),
    };
  }
  const keySchema = shape[key as keyof typeof shape];
  // 兼容历史库中被 jsonb 解析为数字的纯数字字符串配置值（如 '12345' -> 12345）
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    const asStringField = keySchema.safeParse(String(candidate));
    if (asStringField.success && asStringField.data !== null) {
      return asStringField.data;
    }
  }
  const parsedField = keySchema.safeParse(candidate);
  if (parsedField.success) {
    return parsedField.data !== null ? parsedField.data : undefined;
  }
  return undefined;
}

const DEFAULT_POSTER_SUBTITLE_COPY = {
  'zh-CN': '向你推荐好物',
  'en-US': 'Recommend good things to you',
} as const;
const DEFAULT_POSTER_FOOTER_COPY = {
  'zh-CN': '精选好物推荐！\n长按识别二维码查看 👉',
  'en-US': 'Curated store picks!\nIdentify QR code to view 👉',
} as const;

export function registerSettingsRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  systemLimits: R2PublicEdgeStorageOptions & {
    maxUploadBytes?: number;
    infraProviderName?: string;
    storageProviderName?: string;
    translationAdapter?: TranslationAdapter;
    taskQueue?: TaskQueue;
    feishuWebhookConfigured?: boolean;
    gdriveBackupConfigured?: boolean;
  } = {},
): void {
  const defaultInfraProvider =
    systemLimits.infraProviderName?.trim() || 'Cloudflare';
  const defaultStorageProvider =
    systemLimits.storageProviderName?.trim() || 'Cloudflare R2';
  const applySystemSettingsDefaults = (data: Record<string, unknown>) => {
    if (!data.infraProviderName) {
      data.infraProviderName = defaultInfraProvider;
    }
    if (
      !data.infraProviderPolicyUrl &&
      String(data.infraProviderName).toLowerCase().includes('cloudflare')
    ) {
      data.infraProviderPolicyUrl = 'https://www.cloudflare.com/privacypolicy/';
    }
    data.storageProviderName = defaultStorageProvider;
  };
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  const maxUploadBytesCeiling = Math.min(
    SYSTEM_UPLOAD_BYTES_CAP,
    systemLimits.maxUploadBytes ?? SYSTEM_UPLOAD_BYTES_CAP,
  );
  const allowedSettingKeys = new Set(Object.keys(settingsSchema.shape));

  app.get('/api/v1/admin/settings', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'organization.read',
    );
    if (!admin) return;

    const rows = await database
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.organizationId, admin.organizationId!));
    // 仅返回校验通过的白名单站点配置键；非店主不可读取系统配额相关保留字段
    const data: Record<string, unknown> = {};
    for (const row of rows) {
      if (
        !allowedSettingKeys.has(row.key) ||
        (admin.role !== 'owner' && SYSTEM_BOUND_SETTING_KEYS.has(row.key))
      ) {
        continue;
      }
      const sanitized = sanitizeStoredSettingValue(row.key, row.value);
      if (sanitized !== undefined) {
        data[row.key] = sanitized;
      }
    }
    applySystemSettingsDefaults(data);
    data.feishuWebhookConfigured = Boolean(systemLimits.feishuWebhookConfigured);
    data.gdriveBackupConfigured = Boolean(systemLimits.gdriveBackupConfigured);
    reply.send({ data });
  });

  app.put('/api/v1/admin/settings', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'settings.write',
    );
    if (!admin) return;
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success) {
      const failedFields = Array.from(
        new Set(
          parsed.error.issues.map((issue) => issue.path.join('.') || 'body'),
        ),
      );
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.invalid',
        params: { fields: failedFields.join(', ') },
        requestId: request.id,
      });
      return;
    }
    const writesSystemBoundField = Object.keys(parsed.data).some((key) =>
      SYSTEM_BOUND_SETTING_KEYS.has(key),
    );
    if (writesSystemBoundField && admin.role !== 'owner') {
      sendLocalizedError(reply, {
        status: 403,
        code: 'FORBIDDEN',
        messageKey: 'api.settings.ownerOnlyCaps',
        requestId: request.id,
      });
      return;
    }
    if (
      parsed.data.uploadMaxBytes !== undefined &&
      parsed.data.uploadMaxBytes > maxUploadBytesCeiling
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.exceedsHostLimits',
        requestId: request.id,
      });
      return;
    }

    const effectiveData: Record<string, unknown> = { ...parsed.data };
    for (const posterKey of ['sharePosterSubtitle', 'sharePosterFooterText'] as const) {
      if (!(posterKey in parsed.data)) continue;
      const rawVal = parsed.data[posterKey] as LocalizedTextValue | null | undefined;
      const maxLen = posterKey === 'sharePosterSubtitle' ? 120 : 240;
      const completed = await autoCompleteLocalizedTextMap({
        value: rawVal,
        maxLength: maxLen,
        defaultByLocale:
          posterKey === 'sharePosterSubtitle'
            ? DEFAULT_POSTER_SUBTITLE_COPY
            : DEFAULT_POSTER_FOOTER_COPY,
      });
      effectiveData[posterKey] = completed.map;
    }

    const trackLogoEdgeSync =
      'logoUrl' in parsed.data &&
      Boolean(systemLimits.storage && systemLimits.r2PublicWorkerOrigin);
    let previousLogoMediaId: string | null = null;
    if (trackLogoEdgeSync) {
      const [existingLogoRow] = await database
        .select({ value: storeSettings.value })
        .from(storeSettings)
        .where(
          and(
            eq(storeSettings.organizationId, admin.organizationId!),
            eq(storeSettings.key, 'logoUrl'),
          ),
        )
        .limit(1);
      previousLogoMediaId = extractLogoMediaId(existingLogoRow?.value);
    }

    const now = new Date();
    await database.transaction(async (transaction) => {
      for (const [key, value] of Object.entries(effectiveData)) {
        // store_settings.value 为 NOT NULL，清空可空配置项时删除对应键而非写入 SQL NULL
        if (value === null || value === undefined) {
          await transaction
            .delete(storeSettings)
            .where(
              and(
                eq(storeSettings.organizationId, admin.organizationId!),
                eq(storeSettings.key, key),
              ),
            );
          continue;
        }
        // 显式按 JSON 文本序列化写入 jsonb，避免纯数字字符串（如 '12345'）被驱动或 PG 解析成数字
        const jsonbValue = sql`${JSON.stringify(value)}::jsonb`;
        await transaction
          .insert(storeSettings)
          .values({
            organizationId: admin.organizationId!,
            key,
            value: jsonbValue,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [storeSettings.organizationId, storeSettings.key],
            set: { value: jsonbValue, updatedAt: now },
          });
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'settings.updated',
        targetType: 'store_settings',
        summary: { keys: Object.keys(effectiveData) },
      });
    });
    if (trackLogoEdgeSync && systemLimits.storage && systemLimits.r2PublicWorkerOrigin) {
      const affectedLogoMediaIds = Array.from(
        new Set(
          [
            previousLogoMediaId,
            extractLogoMediaId(effectiveData.logoUrl),
          ].filter((value): value is string => Boolean(value)),
        ),
      );
      if (affectedLogoMediaIds.length > 0) {
        try {
          await syncMediaPublicEdgeVisibility({
            database,
            storage: systemLimits.storage,
            organizationId: admin.organizationId!,
            mediaIds: affectedLogoMediaIds,
            r2PublicWorkerOrigin: systemLimits.r2PublicWorkerOrigin,
            publicBaseUrl: systemLimits.publicBaseUrl,
            cloudflarePurge: systemLimits.cloudflarePurge,
          });
        } catch (syncError) {
          request.log.warn(
            { err: syncError, mediaIds: affectedLogoMediaIds },
            'Failed to sync public R2 media prefix after logoUrl change',
          );
        }
      }
    }
    reply.send({ data: effectiveData });
  });

  // 海报文案显式即时翻译接口：由商家手动点击「生成翻译译文」触发，返回双字段译文给前端文本框确认微调，不直接写库
  app.post('/api/v1/admin/settings/poster-copy/translate', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'settings.write',
    );
    if (!admin) return;
    const parsed = posterCopyTranslateSchema.safeParse(request.body);
    if (!parsed.success) {
      const failedFields = Array.from(
        new Set(
          parsed.error.issues.map((issue) => issue.path.join('.') || 'body'),
        ),
      );
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.invalid',
        params: { fields: failedFields.join(', ') },
        requestId: request.id,
      });
      return;
    }

    const cleanSub = parsed.data.subtitle?.trim().slice(0, 120) || null;
    const cleanFoot = parsed.data.footerText?.trim().slice(0, 240) || null;
    if (!cleanSub && !cleanFoot) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.posterTranslateEmpty',
        requestId: request.id,
      });
      return;
    }
    const adapter = systemLimits.translationAdapter;
    if (!adapter) {
      sendLocalizedError(reply, {
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        messageKey: 'api.settings.translationUnavailable',
        requestId: request.id,
      });
      return;
    }

    const texts: string[] = [];
    const subIdx = cleanSub ? texts.push(cleanSub) - 1 : -1;
    const footIdx = cleanFoot ? texts.push(cleanFoot) - 1 : -1;
    try {
      const translatedList = adapter.translateBatch
        ? await adapter.translateBatch({
            texts,
            sourceLocale: parsed.data.sourceLocale,
            targetLocale: parsed.data.targetLocale,
            timeoutMs: 30_000,
          })
        : await Promise.all(
            texts.map((text) =>
              adapter.translate({
                text,
                sourceLocale: parsed.data.sourceLocale,
                targetLocale: parsed.data.targetLocale,
                timeoutMs: 30_000,
              }),
            ),
          );
      const translatedSub =
        subIdx >= 0
          ? (translatedList[subIdx]?.trim().slice(0, 120) || null)
          : null;
      const translatedFoot =
        footIdx >= 0
          ? (translatedList[footIdx]?.trim().slice(0, 240) || null)
          : null;
      reply.send({
        data: {
          targetLocale: parsed.data.targetLocale,
          subtitle: translatedSub,
          footerText: translatedFoot,
        },
      });
    } catch (error) {
      request.log.warn(
        {
          errName: error instanceof Error ? error.name : 'Error',
          errMessage: error instanceof Error ? error.message : 'unknown',
        },
        'poster copy translation request failed',
      );
      sendLocalizedError(reply, {
        status: 502,
        code: 'BAD_GATEWAY',
        messageKey: 'api.settings.translationFailed',
        requestId: request.id,
      });
    }
  });

  app.get('/api/v1/admin/social-links', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'organization.read',
    );
    if (!admin) return;
    const [row] = await database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, admin.organizationId!),
          eq(storeSettings.key, 'socialLinks'),
        ),
      )
      .limit(1);
    const sanitized = sanitizeStoredSettingValue('socialLinks', row?.value);
    reply.send({ data: { socialLinks: sanitized ?? [] } });
  });

  app.put('/api/v1/admin/social-links', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'settings.write',
    );
    if (!admin) return;
    const rawBody =
      request.body &&
      typeof request.body === 'object' &&
      !Array.isArray(request.body) &&
      'socialLinks' in request.body
        ? (request.body as { socialLinks: unknown }).socialLinks
        : request.body;
    const parsed = socialLinksSchema.safeParse(rawBody);
    if (!parsed.success) {
      const failedFields = Array.from(
        new Set(
          parsed.error.issues.map((issue) => issue.path.join('.') || 'socialLinks'),
        ),
      );
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.invalid',
        params: { fields: failedFields.join(', ') },
        requestId: request.id,
      });
      return;
    }
    const now = new Date();
    const jsonbValue = sql`${JSON.stringify(parsed.data)}::jsonb`;
    await database.transaction(async (transaction) => {
      await transaction
        .insert(storeSettings)
        .values({
          organizationId: admin.organizationId!,
          key: 'socialLinks',
          value: jsonbValue,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [storeSettings.organizationId, storeSettings.key],
          set: { value: jsonbValue, updatedAt: now },
        });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'social_links.updated',
        targetType: 'store_settings',
        summary: { platforms: parsed.data.map((item) => item.platform) },
      });
    });
    reply.send({ data: { socialLinks: parsed.data } });
  });

  app.get('/api/v1/public/settings', async (request, reply) => {
    const publicKeys = new Set([
      'storeName',
      'logoUrl',
      'storeDescription',
      'contactPhone',
      'contactQrMediaId',
      'socialLinks',
      'locale',
      'timeZone',
      'sharePosterTemplate',
      'storeQrTemplate',
      'sharePosterSubtitle',
      'sharePosterFooterText',
      'featureFlags',
      'legalEntityName',
      'legalContactEmail',
      'legalContactAddress',
      'infraProviderName',
      'infraProviderPolicyUrl',
      'icpFilingNumber',
      'policeFilingNumber',
    ]);
    const query = publicSettingsQuerySchema.safeParse(request.query);
    if (!query.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.settings.invalidPublicQuery',
        requestId: request.id,
      });
      return;
    }
    const { organizationId, hasPublicCatalog } =
      await resolvePublicOrganizationState(database);
    const rows = organizationId
      ? await database
          .select()
          .from(storeSettings)
          .where(eq(storeSettings.organizationId, organizationId))
      : [];
    const data: Record<string, unknown> = {};
    for (const row of rows) {
      if (!publicKeys.has(row.key)) continue;
      // 当店铺尚无任何已发布公开相册或商品时（空店状态），不向公网暴露种子/测试店铺名、Logo 与海报文案，交由前端展示默认内容
      if (
        !hasPublicCatalog &&
        (row.key === 'storeName' ||
          row.key === 'logoUrl' ||
          row.key === 'sharePosterSubtitle' ||
          row.key === 'sharePosterFooterText')
      ) {
        continue;
      }
      const sanitized = sanitizeStoredSettingValue(row.key, row.value);
      if (sanitized !== undefined) {
        data[row.key] = sanitized;
      }
    }
    applySystemSettingsDefaults(data);
    reply.send({ data });
  });
}
