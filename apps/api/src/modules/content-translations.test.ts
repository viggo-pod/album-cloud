import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Database } from '../infra/database.js';
import type { TaskRecord } from '../infra/task-queue.js';
import {
  autoCompleteLocalizedTextMap,
  createAzureTranslatorAdapter,
  createConfiguredTranslationAdapter,
  createGoogleTranslateAdapter,
  resetGoogleTranslateQuotaForTest,
  runLocalizedCopyTranslationTask,
} from './content-translations.js';

afterEach(() => {
  vi.unstubAllGlobals();
  resetGoogleTranslateQuotaForTest();
});

describe('Azure Translator adapter', () => {
  it('sends Azure v3 headers, mapped locale pair, and parses translated text', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify([{ translations: [{ text: '红帽子', to: 'zh-Hans' }] }]),
        {
          status: 200,
        },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createAzureTranslatorAdapter({
      apiKey: 'azure-secret-key',
      region: 'australiaeast',
    });

    await expect(
      adapter.translate({
        text: 'Red hat',
        sourceLocale: 'en-US',
        targetLocale: 'zh-CN',
      }),
    ).resolves.toBe('红帽子');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=zh-Hans',
    );
    expect(JSON.parse(String(init?.body))).toEqual([{ Text: 'Red hat' }]);
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      'Ocp-Apim-Subscription-Key': 'azure-secret-key',
      'Ocp-Apim-Subscription-Region': 'australiaeast',
    });
  });

  it('rejects oversized input, failed requests, and invalid responses', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createAzureTranslatorAdapter({
      apiKey: 'azure-secret-key',
      endpoint: 'https://translate.example/translate',
    });

    await expect(
      adapter.translate({
        text: 'x'.repeat(10_001),
        sourceLocale: 'en-US',
        targetLocale: 'zh-CN',
      }),
    ).rejects.toThrow('configured limit');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(
      adapter.translate({
        text: 'Red hat',
        sourceLocale: 'en-US',
        targetLocale: 'zh-CN',
      }),
    ).rejects.toThrow('provider request failed');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ translations: [{ text: '' }] }]), {
        status: 200,
      }),
    );
    await expect(
      adapter.translate({
        text: 'Red hat',
        sourceLocale: 'en-US',
        targetLocale: 'zh-CN',
      }),
    ).rejects.toThrow();
  });

  it('builds adapter when TRANSLATION_API_KEY is configured without requiring URL', () => {
    expect(
      createConfiguredTranslationAdapter({ NODE_ENV: 'production' }),
    ).toBeUndefined();
    expect(
      createConfiguredTranslationAdapter({
        NODE_ENV: 'production',
        TRANSLATION_API_KEY: 'azure-key',
        TRANSLATION_API_REGION: 'eastasia',
      }),
    ).toBeDefined();
    expect(
      createConfiguredTranslationAdapter({
        NODE_ENV: 'production',
        TRANSLATION_PROVIDER: 'google',
        GOOGLE_TRANSLATE_API_KEY: 'google-key',
      }),
    ).toBeDefined();
  });
});

describe('Google Cloud Translation Basic v2 adapter & autoCompleteLocalizedTextMap', () => {
  it('uses X-Goog-Api-Key header, explicit format=text, batch q[], and enforces monthly char soft limit', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            translations: [
              { translatedText: 'Curated picks' },
              { translatedText: 'Spring drop' },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createGoogleTranslateAdapter({
      apiKey: 'google-secret-key',
      monthlyCharLimit: 12,
    });

    await expect(
      adapter.translateBatch!({
        texts: ['精选好物', '春季上新'],
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
      }),
    ).resolves.toEqual(['Curated picks', 'Spring drop']);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://translation.googleapis.com/language/translate/v2',
    );
    expect(String(url)).not.toContain('google-secret-key');
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      'X-Goog-Api-Key': 'google-secret-key',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      q: ['精选好物', '春季上新'],
      source: 'zh-CN',
      target: 'en',
      format: 'text',
    });

    await expect(
      adapter.translate({
        text: '超过月度字符软熔断',
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
      }),
    ).rejects.toThrow('monthly character soft limit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('persists Google Translate monthly character quota in store_settings when database is provided', async () => {
    const month = new Date().toISOString().slice(0, 7);
    let storedUsage: { month: string; chars: number } | null = null;
    const upsertCalls: unknown[] = [];
    const mockDb = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          const isOrg = String(table).includes('organizations') || (table as { id?: unknown }).id !== undefined && !('key' in (table as object));
          return {
            limit: async () =>
              isOrg ? [{ id: '00000000-0000-4000-8000-000000000001' }] : [],
            where: () => ({
              limit: async () => (storedUsage ? [{ value: storedUsage }] : []),
            }),
          };
        },
      })),
      insert: vi.fn().mockImplementation(() => ({
        values: (payload: unknown) => {
          upsertCalls.push(payload);
          return {
            onConflictDoUpdate: async () => {
              storedUsage = {
                month,
                chars: (storedUsage?.chars ?? 0) + 4,
              };
            },
          };
        },
      })),
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { translations: [{ translatedText: 'Hello' }] },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = createGoogleTranslateAdapter({
      apiKey: 'google-secret-key',
      monthlyCharLimit: 6,
      database: mockDb as never,
    });

    await expect(
      adapter.translate({
        text: '你好世界',
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
      }),
    ).resolves.toBe('Hello');
    expect(upsertCalls).toHaveLength(1);
    expect(storedUsage).toEqual({ month, chars: 4 });

    await expect(
      adapter.translate({
        text: '再次触发熔断',
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
      }),
    ).rejects.toThrow('monthly character soft limit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('auto-completes missing locale with manual override priority, deduplicates defaults, and falls back gracefully on timeout/failure', async () => {
    const deduped = await autoCompleteLocalizedTextMap({
      value: { 'zh-CN': '向你推荐好物', 'en-US': '' },
      maxLength: 120,
      defaultByLocale: {
        'zh-CN': '向你推荐好物',
        'en-US': 'Recommend good things to you',
      },
    });
    expect(deduped).toEqual({ map: null, pendingTargets: [] });

    const adapter = {
      translate: vi.fn(async () => 'Auto EN copy'),
    };
    const manualKept = await autoCompleteLocalizedTextMap({
      value: { 'zh-CN': '手工中文', 'en-US': 'Manual EN' },
      adapter,
      maxLength: 120,
    });
    expect(adapter.translate).not.toHaveBeenCalled();
    expect(manualKept).toEqual({
      map: { 'zh-CN': '手工中文', 'en-US': 'Manual EN' },
      pendingTargets: [],
    });

    const timeoutAdapter = {
      translate: vi.fn(async () => {
        throw new Error('Request timeout');
      }),
    };
    const degraded = await autoCompleteLocalizedTextMap({
      value: { 'zh-CN': '冬季新款上架' },
      adapter: timeoutAdapter,
      maxLength: 120,
      timeoutMs: 1_500,
    });
    expect(degraded).toEqual({
      map: { 'zh-CN': '冬季新款上架' },
      pendingTargets: ['en-US'],
    });
  });

  it('throws when localized-copy background translation still has pending targets so the worker retries', async () => {
    const updatedValues: unknown[] = [];
    const database = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ value: { 'zh-CN': '春季新品' } }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: unknown) => {
          updatedValues.push(vals);
          return {
            where: async () => undefined,
          };
        },
      }),
    } as unknown as Database;
    const adapter = {
      translate: vi.fn(async () => {
        throw new Error('Request timeout');
      }),
    };
    const task: TaskRecord = {
      id: '00000000-0000-4000-8000-000000000099',
      organizationId: '00000000-0000-4000-8000-000000000001',
      kind: 'translation',
      status: 'running',
      payload: {
        task: 'localized-copy',
        target: 'store_setting',
        key: 'sharePosterSubtitle',
      },
      idempotencyKey: 'localized-copy:test',
      attempts: 1,
      maxAttempts: 5,
      leaseToken: 'lease-test',
      availableAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await expect(
      runLocalizedCopyTranslationTask({
        database,
        adapter,
        assertLease: async () => undefined,
        task,
      }),
    ).rejects.toThrow('Localized copy translation incomplete for en-US');
    expect(updatedValues).toHaveLength(1);
  });
});
