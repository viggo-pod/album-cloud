import { z } from 'zod';

export const errorCodes = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'RATE_LIMITED',
  'UPLOAD_REJECTED',
  'CONFLICT',
  'INTERNAL_ERROR',
] as const;

export const errorCodeSchema = z.enum(errorCodes);

export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    messageKey: z.string().optional(),
    messageParams: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
    requestId: z.string(),
  }),
});

export const healthStatusSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const albumVisibilitySchema = z.enum(['public', 'private', 'hidden']);

export type AlbumVisibility = z.infer<typeof albumVisibilitySchema>;

export const localeSchema = z.enum(['zh-CN', 'en-US']);
export type Locale = z.infer<typeof localeSchema>;

export const featureFlagsSchema = z
  .object({
    downloads: z.boolean().optional(),
  })
  .strict();

/**
 * 功能开关类型（仅保留单站云相册有效开关）。
 */
export interface FeatureFlags {
  downloads?: boolean;
}

export const themeSettingsSchema = z.object({
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  logoUrl: z.string().url().nullable().optional(),
});
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;

/** 分享海报模板枚举（12 款预设，默认模板 5：曜石黑金 VIP 画册） */
export const SHARE_POSTER_TEMPLATE_IDS = [
  'poster_classic_card',
  'poster_fullbleed_hero',
  'poster_xiaohongshu_note',
  'poster_polaroid_retro',
  'poster_dark_luxury',
  'poster_magazine_vogue',
  'poster_taobao_promo',
  'poster_apple_gallery',
  'poster_aurora_glass',
  'poster_split_bauhaus',
  'poster_botanical_cream',
  'poster_ticket_pass',
] as const;

export const sharePosterTemplateSchema = z.enum(SHARE_POSTER_TEMPLATE_IDS);
export type SharePosterTemplateId = z.infer<typeof sharePosterTemplateSchema>;
export const DEFAULT_SHARE_POSTER_TEMPLATE: SharePosterTemplateId = 'poster_dark_luxury';

export function resolveSharePosterTemplateId(
  candidate?: string | null,
): SharePosterTemplateId {
  return (SHARE_POSTER_TEMPLATE_IDS as readonly string[]).includes(candidate ?? '')
    ? (candidate as SharePosterTemplateId)
    : DEFAULT_SHARE_POSTER_TEMPLATE;
}

/** 店铺二维码模板枚举（12 款预设，默认模板 1：液态水滴码） */
export const STORE_QR_TEMPLATE_IDS = [
  'qr_liquid_fluid',
  'qr_classic_card',
  'qr_fullbleed_dark',
  'qr_xiaohongshu_note',
  'qr_polaroid_retro',
  'qr_dark_luxury',
  'qr_magazine_vogue',
  'qr_taobao_promo',
  'qr_apple_gallery',
  'qr_aurora_glass',
  'qr_split_bauhaus',
  'qr_botanical_cream',
] as const;

export const storeQrTemplateSchema = z.enum(STORE_QR_TEMPLATE_IDS);
export type StoreQrTemplateId = z.infer<typeof storeQrTemplateSchema>;
export const DEFAULT_STORE_QR_TEMPLATE: StoreQrTemplateId = 'qr_liquid_fluid';

export function resolveStoreQrTemplateId(
  candidate?: string | null,
): StoreQrTemplateId {
  return (STORE_QR_TEMPLATE_IDS as readonly string[]).includes(candidate ?? '')
    ? (candidate as StoreQrTemplateId)
    : DEFAULT_STORE_QR_TEMPLATE;
}

/** 商家发布/上架时的上新通知策略：auto 触发公域准入与聚合推送，silent 为静默上架。 */
export const arrivalNotifyModeSchema = z.enum(['auto', 'silent']);
export type ArrivalNotifyMode = z.infer<typeof arrivalNotifyModeSchema>;

/** 商家后台可调的全局上新推送防轰炸与频控配置（默认 600 秒聚合窗口，可调 90~1800 秒）。 */
export const NEW_ARRIVAL_WINDOW_MIN_SECONDS = 90;
export const NEW_ARRIVAL_WINDOW_MAX_SECONDS = 1_800;
export const NEW_ARRIVAL_WINDOW_DEFAULT_SECONDS = 600;
export const NEW_ARRIVAL_DAILY_CAP_DEFAULT = 3;

export const newArrivalConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    windowSeconds: z
      .number()
      .int()
      .min(NEW_ARRIVAL_WINDOW_MIN_SECONDS)
      .max(NEW_ARRIVAL_WINDOW_MAX_SECONDS)
      .default(NEW_ARRIVAL_WINDOW_DEFAULT_SECONDS),
    dailyCapPerVisitor: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(NEW_ARRIVAL_DAILY_CAP_DEFAULT),
  })
  .strict();
export type NewArrivalConfig = z.infer<typeof newArrivalConfigSchema>;

export const newArrivalCampaignStatusSchema = z.enum([
  'pending_window',
  'sending',
  'completed',
  'cancelled',
  'skipped',
]);
export type NewArrivalCampaignStatus = z.infer<typeof newArrivalCampaignStatusSchema>;

export const LOCALIZED_TEXT_LOCALES = ['zh-CN', 'en-US', 'es-ES'] as const;
export type LocalizedTextLocale = (typeof LOCALIZED_TEXT_LOCALES)[number];
export type LocalizedTextMap = Partial<Record<LocalizedTextLocale, string>>;
export type LocalizedTextValue = string | LocalizedTextMap;

/** 规范化多语种 JSONB 文案映射，剔除空白键并保留已启用语种（兼容 es-ES）。 */
export function normalizeLocalizedTextMap(
  input: unknown,
  maxLength?: number,
): LocalizedTextMap {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const result: LocalizedTextMap = {};
  for (const locale of LOCALIZED_TEXT_LOCALES) {
    const raw = source[locale];
    if (typeof raw !== 'string') continue;
    const trimmed = maxLength ? raw.trim().slice(0, maxLength) : raw.trim();
    if (trimmed.length > 0) {
      result[locale] = trimmed;
    }
  }
  return result;
}

/** 按目标语种解析多语种 JSONB 文案或兼容旧版纯字符串，严禁跨语种回退混排。 */
export function resolveLocalizedText(
  value: LocalizedTextValue | null | undefined,
  locale: string,
  fallback = '',
): string {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  const normalizedLocale: LocalizedTextLocale =
    locale === 'zh-CN' ? 'zh-CN' : locale === 'es-ES' ? 'es-ES' : 'en-US';
  const exact = value[normalizedLocale]?.trim();
  return exact && exact.length > 0 ? exact : fallback;
}

/** 构造同时兼容纯字符串与多语种 JSONB 映射的 Zod 校验器，全空自动归并为 null。 */
export function createLocalizedTextSchema(maxLength: number) {
  const localeString = z.string().min(1).max(maxLength);
  const mapSchema = z
    .object({
      'zh-CN': localeString.optional(),
      'en-US': localeString.optional(),
      'es-ES': localeString.optional(),
    })
    .strict();
  return z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      const source = value as Record<string, unknown>;
      const known = new Set<string>(LOCALIZED_TEXT_LOCALES);
      for (const [key, entry] of Object.entries(source)) {
        if (!known.has(key)) return value;
        if (entry !== undefined && typeof entry !== 'string') return value;
      }
      const normalized = normalizeLocalizedTextMap(source);
      return Object.keys(normalized).length > 0 ? normalized : null;
    }
    return value;
  }, z.union([localeString, mapSchema]).nullable().optional());
}

export * from './short-url.js';
export * from './api-manifest.js';
export * from './social-config.js';
export * from './cloud-album.js';
