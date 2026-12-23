import {
  normalizeLocalizedTextMap,
  type LocalizedTextLocale,
  type LocalizedTextMap,
  type LocalizedTextValue,
} from '@album-cloud/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { newArrivalCampaigns, organizations, storeSettings } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { TaskRecord } from '../infra/task-queue.js';

export const contentLocaleSchema = z.enum(['zh-CN', 'en-US']);
type Locale = z.infer<typeof contentLocaleSchema>;

export interface TranslationAdapter {
  translate(input: {
    text: string;
    sourceLocale: Locale;
    targetLocale: Locale;
    timeoutMs?: number;
  }): Promise<string>;
  translateBatch?(input: {
    texts: string[];
    sourceLocale: Locale;
    targetLocale: Locale;
    timeoutMs?: number;
  }): Promise<string[]>;
}

const DEFAULT_AZURE_TRANSLATOR_ENDPOINT =
  'https://api.cognitive.microsofttranslator.com/translate';
const DEFAULT_GOOGLE_TRANSLATE_ENDPOINT =
  'https://translation.googleapis.com/language/translate/v2';
const DEFAULT_GOOGLE_MONTHLY_CHAR_LIMIT = 450_000;
const TRANSLATION_USAGE_SETTING_KEY = 'translationMonthlyUsage';

const azureLocaleMap: Record<Locale, string> = {
  'zh-CN': 'zh-Hans',
  'en-US': 'en',
};

const googleLocaleMap: Record<LocalizedTextLocale, string> = {
  'zh-CN': 'zh-CN',
  'en-US': 'en',
  'es-ES': 'es',
};

let googleMonthlyCharUsage: { month: string; chars: number } = {
  month: '',
  chars: 0,
};

/** 仅供测试重置 Google Cloud Translation 月度字符软熔断计数器。 */
export function resetGoogleTranslateQuotaForTest(): void {
  googleMonthlyCharUsage = { month: '', chars: 0 };
}

function currentQuotaMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

const azureTranslateResponseSchema = z
  .array(
    z.object({
      translations: z
        .array(
          z.object({
            text: z.string().min(1).max(20_000),
          }),
        )
        .min(1),
    }),
  )
  .min(1);

/** 基于 Microsoft Azure AI Translator v3 HTTP API 创建多语言翻译适配器。 */
export function createAzureTranslatorAdapter(options: {
  apiKey: string;
  endpoint?: string;
  region?: string;
}): TranslationAdapter {
  const baseEndpoint = new URL(
    options.endpoint ?? DEFAULT_AZURE_TRANSLATOR_ENDPOINT,
  );
  const region = options.region?.trim();
  return {
    async translate(input) {
      if (input.text.length > 10_000) {
        throw new Error('Translation source exceeds the configured limit');
      }
      const requestUrl = new URL(baseEndpoint.toString());
      if (!requestUrl.searchParams.has('api-version')) {
        requestUrl.searchParams.set('api-version', '3.0');
      }
      requestUrl.searchParams.set('from', azureLocaleMap[input.sourceLocale]);
      requestUrl.searchParams.set('to', azureLocaleMap[input.targetLocale]);

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'Ocp-Apim-Subscription-Key': options.apiKey,
      };
      if (region) {
        headers['Ocp-Apim-Subscription-Region'] = region;
      }

      const response = await fetch(requestUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify([{ Text: input.text }]),
        signal: AbortSignal.timeout(input.timeoutMs ?? 5_000),
      });
      if (!response.ok) throw new Error('Translation provider request failed');
      const result: unknown = await response.json();
      const parsed = azureTranslateResponseSchema.parse(result);
      return parsed[0]!.translations[0]!.text;
    },
  };
}

const googleTranslateResponseSchema = z.object({
  data: z.object({
    translations: z
      .array(
        z.object({
          translatedText: z.string().min(1).max(20_000),
        }),
      )
      .min(1),
  }),
});

/**
 * 基于 Google Cloud Translation Basic v2 REST API 创建多语言翻译适配器（显式 format: 'text'、批量 q[] 与持久化月度字符软熔断）。
 */
export function createGoogleTranslateAdapter(options: {
  apiKey: string;
  endpoint?: string;
  monthlyCharLimit?: number;
  timeoutMs?: number;
  database?: Database;
}): TranslationAdapter {
  const endpointUrl = new URL(
    options.endpoint ?? DEFAULT_GOOGLE_TRANSLATE_ENDPOINT,
  );
  const monthlyCharLimit = Math.max(
    1,
    options.monthlyCharLimit ?? DEFAULT_GOOGLE_MONTHLY_CHAR_LIMIT,
  );

  async function readPersistedMonthlyChars(month: string): Promise<{
    organizationId: string;
    chars: number;
  } | null> {
    if (!options.database) return null;
    const [org] = await options.database
      .select({ id: organizations.id })
      .from(organizations)
      .limit(1);
    if (!org) return null;
    const [row] = await options.database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, org.id),
          eq(storeSettings.key, TRANSLATION_USAGE_SETTING_KEY),
        ),
      )
      .limit(1);
    const val = row?.value as { month?: unknown; chars?: unknown } | undefined;
    const chars =
      val && val.month === month && typeof val.chars === 'number' && Number.isFinite(val.chars)
        ? Math.max(0, Math.floor(val.chars))
        : 0;
    return { organizationId: org.id, chars };
  }

  async function recordPersistedMonthlyChars(
    organizationId: string,
    month: string,
    deltaChars: number,
  ): Promise<void> {
    if (!options.database) return;
    const now = new Date();
    const initialJson = JSON.stringify({ month, chars: deltaChars });
    await options.database
      .insert(storeSettings)
      .values({
        organizationId,
        key: TRANSLATION_USAGE_SETTING_KEY,
        value: sql`${initialJson}::jsonb`,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [storeSettings.organizationId, storeSettings.key],
        set: {
          value: sql`CASE
            WHEN ${storeSettings.value}->>'month' = ${month}
            THEN jsonb_build_object(
              'month', ${month}::text,
              'chars', COALESCE((${storeSettings.value}->>'chars')::int, 0) + ${deltaChars}
            )
            ELSE ${initialJson}::jsonb
          END`,
          updatedAt: now,
        },
      });
  }

  async function translateBatch(input: {
    texts: string[];
    sourceLocale: Locale;
    targetLocale: Locale;
    timeoutMs?: number;
  }): Promise<string[]> {
    if (input.texts.length === 0) return [];
    let batchChars = 0;
    for (const item of input.texts) {
      if (item.length > 10_000) {
        throw new Error('Translation source exceeds the configured limit');
      }
      batchChars += item.length;
    }
    const month = currentQuotaMonth();
    const persisted = await readPersistedMonthlyChars(month).catch(() => null);
    if (persisted) {
      if (persisted.chars + batchChars > monthlyCharLimit) {
        throw new Error('Translation monthly character soft limit reached');
      }
    } else {
      if (googleMonthlyCharUsage.month !== month) {
        googleMonthlyCharUsage = { month, chars: 0 };
      }
      if (googleMonthlyCharUsage.chars + batchChars > monthlyCharLimit) {
        throw new Error('Translation monthly character soft limit reached');
      }
    }

    const response = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Goog-Api-Key': options.apiKey,
      },
      body: JSON.stringify({
        q: input.texts,
        source: googleLocaleMap[input.sourceLocale] ?? input.sourceLocale,
        target: googleLocaleMap[input.targetLocale] ?? input.targetLocale,
        format: 'text',
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? options.timeoutMs ?? 5_000),
    });
    if (!response.ok) {
      throw new Error('Translation provider request failed');
    }
    const result: unknown = await response.json();
    const parsed = googleTranslateResponseSchema.parse(result);
    if (parsed.data.translations.length !== input.texts.length) {
      throw new Error('Translation batch length mismatch');
    }
    if (persisted) {
      await recordPersistedMonthlyChars(
        persisted.organizationId,
        month,
        batchChars,
      ).catch(() => undefined);
    } else {
      googleMonthlyCharUsage.chars += batchChars;
    }
    return parsed.data.translations.map((item) => item.translatedText);
  }

  return {
    translateBatch,
    async translate(input) {
      const [translated] = await translateBatch({
        texts: [input.text],
        sourceLocale: input.sourceLocale,
        targetLocale: input.targetLocale,
        timeoutMs: input.timeoutMs,
      });
      if (!translated) {
        throw new Error('Empty translation response');
      }
      return translated;
    },
  };
}

/** 按运行环境配置构建生产翻译适配器（默认优先 Google Basic v2，支持切换 Azure）。 */
export function createConfiguredTranslationAdapter(
  environment: {
    NODE_ENV?: string;
    TRANSLATION_PROVIDER?: 'google' | 'azure';
    GOOGLE_TRANSLATE_API_KEY?: string;
    TRANSLATION_MONTHLY_CHAR_LIMIT?: number;
    TRANSLATION_API_KEY?: string;
    TRANSLATION_API_URL?: string;
    TRANSLATION_API_REGION?: string;
  },
  options?: { database?: Database },
): TranslationAdapter | undefined {
  const provider = environment.TRANSLATION_PROVIDER;
  if (provider === 'azure') {
    return environment.TRANSLATION_API_KEY
      ? createAzureTranslatorAdapter({
          apiKey: environment.TRANSLATION_API_KEY,
          endpoint: environment.TRANSLATION_API_URL,
          region: environment.TRANSLATION_API_REGION,
        })
      : undefined;
  }
  if (environment.GOOGLE_TRANSLATE_API_KEY) {
    return createGoogleTranslateAdapter({
      apiKey: environment.GOOGLE_TRANSLATE_API_KEY,
      monthlyCharLimit: environment.TRANSLATION_MONTHLY_CHAR_LIMIT,
      database: options?.database,
    });
  }
  if (environment.TRANSLATION_API_KEY) {
    return createAzureTranslatorAdapter({
      apiKey: environment.TRANSLATION_API_KEY,
      endpoint: environment.TRANSLATION_API_URL,
      region: environment.TRANSLATION_API_REGION,
    });
  }
  return undefined;
}

const DEFAULT_ENABLED_COPY_LOCALES: readonly Locale[] = ['zh-CN', 'en-US'];

function inferStringLocale(
  value: string,
  hint?: Locale,
): Locale {
  if (/[\u4e00-\u9fff]/.test(value)) return 'zh-CN';
  return hint ?? 'en-US';
}

/**
 * 商家写时双语补全助手：人工输入优先、系统默认文案去重、全空归 null，并带短超时调翻译适配器（超时/失败不阻塞保存）。
 */
export async function autoCompleteLocalizedTextMap(input: {
  value: LocalizedTextValue | null | undefined;
  adapter?: TranslationAdapter;
  maxLength: number;
  timeoutMs?: number;
  sourceLocaleHint?: Locale;
  enabledLocales?: readonly Locale[];
  defaultByLocale?: Partial<Record<LocalizedTextLocale, string>>;
}): Promise<{
  map: LocalizedTextMap | null;
  pendingTargets: Locale[];
}> {
  if (input.value == null) {
    return { map: null, pendingTargets: [] };
  }
  let working: LocalizedTextMap;
  if (typeof input.value === 'string') {
    const trimmed = input.value.trim().slice(0, input.maxLength);
    if (!trimmed) return { map: null, pendingTargets: [] };
    working = {
      [inferStringLocale(trimmed, input.sourceLocaleHint)]: trimmed,
    };
  } else {
    working = normalizeLocalizedTextMap(input.value, input.maxLength);
  }

  if (input.defaultByLocale) {
    for (const loc of Object.keys(working) as LocalizedTextLocale[]) {
      const defVal = input.defaultByLocale[loc]?.trim();
      if (defVal && working[loc]?.trim() === defVal) {
        delete working[loc];
      }
    }
  }

  const enabled = input.enabledLocales ?? DEFAULT_ENABLED_COPY_LOCALES;
  const presentLocales = enabled.filter((loc) => Boolean(working[loc]?.trim()));
  if (presentLocales.length === 0) {
    return { map: null, pendingTargets: [] };
  }

  const missingLocales = enabled.filter((loc) => !working[loc]?.trim());
  const pendingTargets: Locale[] = [];
  if (missingLocales.length > 0 && input.adapter) {
    const sourceLocale = presentLocales[0]!;
    const sourceText = working[sourceLocale]!;
    for (const targetLocale of missingLocales) {
      try {
        const translated = await input.adapter.translate({
          text: sourceText,
          sourceLocale,
          targetLocale,
          timeoutMs: input.timeoutMs ?? 3_000,
        });
        const clean = translated.trim().slice(0, input.maxLength);
        if (clean) {
          working[targetLocale] = clean;
        } else {
          pendingTargets.push(targetLocale);
        }
      } catch {
        pendingTargets.push(targetLocale);
      }
    }
  }

  return {
    map: Object.keys(working).length > 0 ? working : null,
    pendingTargets,
  };
}

/** 异步队列降级补偿：补全 store_settings 或 new_arrival_campaigns 中仍缺失的目标语种，绝不覆盖人工已填写译文。 */
export async function runLocalizedCopyTranslationTask(input: {
  database: Database;
  task: TaskRecord;
  adapter: TranslationAdapter;
  assertLease: () => Promise<void>;
}): Promise<void> {
  const payload = input.task.payload;
  await input.assertLease();
  if (payload.target === 'store_setting') {
    const key = z
      .enum(['sharePosterSubtitle', 'sharePosterFooterText'])
      .parse(payload.key);
    const maxLength = key === 'sharePosterSubtitle' ? 120 : 240;
    const [row] = await input.database
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(
        and(
          eq(storeSettings.organizationId, input.task.organizationId),
          eq(storeSettings.key, key),
        ),
      )
      .limit(1);
    if (!row) return;
    const { map, pendingTargets } = await autoCompleteLocalizedTextMap({
      value: row.value as LocalizedTextValue,
      adapter: input.adapter,
      maxLength,
      timeoutMs: 8_000,
    });
    if (!map) return;
    await input.assertLease();
    const jsonbValue = sql`${JSON.stringify(map)}::jsonb`;
    await input.database
      .update(storeSettings)
      .set({ value: jsonbValue, updatedAt: new Date() })
      .where(
        and(
          eq(storeSettings.organizationId, input.task.organizationId),
          eq(storeSettings.key, key),
        ),
      );
    if (pendingTargets.length > 0) {
      throw new Error(
        `Localized copy translation incomplete for ${pendingTargets.join(', ')}`,
      );
    }
    return;
  }

  if (payload.target === 'new_arrival_campaign') {
    const campaignId = z.string().uuid().parse(payload.campaignId);
    const field = z.enum(['customTitle', 'customBody']).parse(payload.field);
    const [campaign] = await input.database
      .select({
        customTitle: newArrivalCampaigns.customTitle,
        customBody: newArrivalCampaigns.customBody,
      })
      .from(newArrivalCampaigns)
      .where(
        and(
          eq(newArrivalCampaigns.id, campaignId),
          eq(newArrivalCampaigns.organizationId, input.task.organizationId),
        ),
      )
      .limit(1);
    if (!campaign) return;
    const rawValue =
      field === 'customTitle' ? campaign.customTitle : campaign.customBody;
    if (!rawValue) return;
    const maxLength = field === 'customTitle' ? 120 : 240;
    const { map, pendingTargets } = await autoCompleteLocalizedTextMap({
      value: rawValue,
      adapter: input.adapter,
      maxLength,
      timeoutMs: 8_000,
    });
    if (!map) return;
    await input.assertLease();
    await input.database
      .update(newArrivalCampaigns)
      .set({
        ...(field === 'customTitle' ? { customTitle: map } : { customBody: map }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(newArrivalCampaigns.id, campaignId),
          eq(newArrivalCampaigns.organizationId, input.task.organizationId),
        ),
      );
    if (pendingTargets.length > 0) {
      throw new Error(
        `Localized copy translation incomplete for ${pendingTargets.join(', ')}`,
      );
    }
  }
}
