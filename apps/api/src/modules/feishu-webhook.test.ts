import { describe, expect, it, vi } from 'vitest';
import {
  enqueueFeishuAlert,
  runFeishuWebhookTask,
  sendFeishuWebhookMessage,
  signFeishuTimestamp,
} from './feishu-webhook.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';

const VALID_FEISHU_URL =
  'https://open.feishu.cn/open-apis/bot/v2/hook/00000000-0000-4000-8000-000000000001';

describe('feishu-webhook (v2 reuse)', () => {
  it('signs timestamp and secret deterministically with HMAC-SHA256', () => {
    const sig1 = signFeishuTimestamp('1700000000', 'demo-secret');
    const sig2 = signFeishuTimestamp('1700000000', 'demo-secret');
    const sig3 = signFeishuTimestamp('1700000001', 'demo-secret');
    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sig3);
    expect(sig1.length).toBeGreaterThan(20);
  });

  it('blocks non-official Feishu webhook URLs to prevent SSRF', async () => {
    await expect(
      sendFeishuWebhookMessage(
        { webhookUrl: 'https://evil.example.com/open-apis/bot/v2/hook/abc' },
        'hello',
      ),
    ).rejects.toThrow('Blocked untrusted Feishu webhook URL');
  });

  it('sends signed payload and verifies Feishu business status code', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 }),
    );
    const sent = await sendFeishuWebhookMessage(
      { webhookUrl: VALID_FEISHU_URL, secret: 'my-secret' },
      'Quota warning: 85% used',
      fetchMock,
    );
    expect(sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(VALID_FEISHU_URL);
    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(payload.msg_type).toBe('text');
    expect(payload.content).toEqual({ text: 'Quota warning: 85% used' });
    expect(typeof payload.timestamp).toBe('string');
    expect(typeof payload.sign).toBe('string');
  });

  it('throws when Feishu returns non-zero business code', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ code: 19021, msg: 'sign match fail' }), {
        status: 200,
      }),
    );
    await expect(
      sendFeishuWebhookMessage(
        { webhookUrl: VALID_FEISHU_URL, secret: 'bad' },
        'test',
        fetchMock,
      ),
    ).rejects.toThrow('Feishu webhook error code 19021');
  });

  it('enqueues idempotent v2 alert tasks and executes via runFeishuWebhookTask', async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const queue = { enqueue } as unknown as TaskQueue;

    await enqueueFeishuAlert(queue, 'org-1', {
      eventType: 'recycle.purge_notice',
      entityId: '2026-12-19',
      text: '3 items will be purged in 3 days',
    });

    expect(enqueue).toHaveBeenCalledWith({
      organizationId: 'org-1',
      kind: 'report',
      payload: {
        task: 'feishu-webhook',
        eventType: 'recycle.purge_notice',
        entityId: '2026-12-19',
        text: '3 items will be purged in 3 days',
      },
      idempotencyKey: 'feishu:recycle.purge_notice:2026-12-19',
      maxAttempts: 5,
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ StatusCode: 0 }), { status: 200 }),
    );
    const assertLease = vi.fn().mockResolvedValue(undefined);
    await runFeishuWebhookTask({
      task: {
        id: 't1',
        kind: 'report',
        payload: { task: 'feishu-webhook', text: '3 items will be purged in 3 days' },
      } as unknown as TaskRecord,
      config: { webhookUrl: VALID_FEISHU_URL },
      assertLease,
      fetchImpl: fetchMock,
    });
    expect(assertLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('triggers storage quota alerts at 80%, 90%, 100% tiers and deduplicates within same tier', async () => {
    const { checkAndNotifyStorageQuotaAlert } = await import(
      './storage-lifecycle.js'
    );

    const alertState: { current: { lastNotifiedTier?: string | null } | null } = {
      current: null,
    };
    let usedBytes = 80 * 1024 * 1024;
    const quotaBytes = 100 * 1024 * 1024; // 100MB quota

    const mockDb = {
      select: vi.fn().mockImplementation((fields?: unknown) => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              const isStoreSettings =
                Boolean(fields) &&
                typeof fields === 'object' &&
                'value' in (fields as Record<string, unknown>);
              if (isStoreSettings) {
                return alertState.current ? [{ value: alertState.current }] : [];
              }
              return [
                {
                  id: 'org-1',
                  storageQuotaBytes: quotaBytes,
                  singleFileMaxBytes: 10 * 1024 * 1024,
                  maxVideoBytes: 50 * 1024 * 1024,
                  recycleRetentionDays: 30,
                  usedBytes,
                  reservedBytes: 0,
                  mediaCount: 10,
                  updatedAt: new Date(),
                },
              ];
            },
          }),
        }),
      })),
      insert: vi.fn().mockImplementation(() => ({
        values: (data: { value: { lastNotifiedTier?: string | null } }) => ({
          onConflictDoUpdate: async () => {
            alertState.current = data.value;
          },
        }),
      })),
    };

    const sentTexts: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { content?: { text?: string } };
      if (body.content?.text) sentTexts.push(body.content.text);
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    });

    // 1. 80% 触发预警
    const res80 = await checkAndNotifyStorageQuotaAlert(mockDb as never, 'org-1', {
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: '测试画册店',
      fetchImpl: fetchMock,
    });
    expect(res80.tier).toBe('80');
    expect(res80.notified).toBe(true);
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toContain('📢 存储空间容量预警（80%）');
    expect(alertState.current?.lastNotifiedTier).toBe('80');

    // 2. 依然处于 80%~89% 阶梯（85%），幂等不重复推送
    usedBytes = 85 * 1024 * 1024;
    const res85 = await checkAndNotifyStorageQuotaAlert(mockDb as never, 'org-1', {
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: '测试画册店',
      fetchImpl: fetchMock,
    });
    expect(res85.tier).toBe('80');
    expect(res85.notified).toBe(false);
    expect(sentTexts).toHaveLength(1);

    // 3. 升阶至 90% 触发高度预警
    usedBytes = 92 * 1024 * 1024;
    const res90 = await checkAndNotifyStorageQuotaAlert(mockDb as never, 'org-1', {
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: '测试画册店',
      fetchImpl: fetchMock,
    });
    expect(res90.tier).toBe('90');
    expect(res90.notified).toBe(true);
    expect(sentTexts).toHaveLength(2);
    expect(sentTexts[1]).toContain('⚠️ 存储空间容量高度预警（92%）');
    expect(alertState.current?.lastNotifiedTier).toBe('90');

    // 4. 升阶至 100% 触发满额预警
    usedBytes = 100 * 1024 * 1024;
    const res100 = await checkAndNotifyStorageQuotaAlert(mockDb as never, 'org-1', {
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: '测试画册店',
      fetchImpl: fetchMock,
    });
    expect(res100.tier).toBe('100');
    expect(res100.notified).toBe(true);
    expect(sentTexts).toHaveLength(3);
    expect(sentTexts[2]).toContain('⚠️ 存储空间已达配额上限（100%）');
    expect(alertState.current?.lastNotifiedTier).toBe('100');

    // 5. 降阶至 70%，清除记录并不发消息
    usedBytes = 70 * 1024 * 1024;
    const res70 = await checkAndNotifyStorageQuotaAlert(mockDb as never, 'org-1', {
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: '测试画册店',
      fetchImpl: fetchMock,
    });
    expect(res70.tier).toBe(null);
    expect(res70.notified).toBe(false);
    expect(sentTexts).toHaveLength(3);
    expect(alertState.current?.lastNotifiedTier).toBe(null);
  });

  it('sends feishu webhook summary notification when push campaign completes', async () => {
    const { runNewArrivalCampaignTask } = await import('./new-arrivals.js');

    const sentTexts: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { content?: { text?: string } };
      if (body.content?.text) sentTexts.push(body.content.text);
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    });

    const campaignId = '00000000-0000-4000-8000-000000000099';
    const mockDb = {
      update: vi.fn().mockImplementation(() => ({
        set: () => ({
          where: () => ({
            returning: async () => [
              {
                id: campaignId,
                organizationId: 'org-1',
                status: 'sending',
              },
            ],
          }),
        }),
      })),
      select: vi.fn().mockImplementation(() => ({
        from: () => {
          return {
            innerJoin: () => ({
              where: async () => [],
              leftJoin: () => ({
                where: () => ({
                  orderBy: async () => [
                    {
                      id: 'album-1',
                      title: '春季客片精选',
                      slug: 'spring-2026',
                      coverMediaId: 'media-1',
                      coverStatus: 'published',
                      coverProcessingStatus: 'ready',
                      coverDeletedAt: null,
                    },
                  ],
                }),
              }),
            }),
            where: () => {
              const p = Promise.resolve([
                { key: 'newArrivalConfig', value: { enabled: true } },
              ]);
              Object.assign(p, {
                groupBy: () => Promise.resolve([]),
                limit: async () => [
                  {
                    sentCount: 128,
                    failedCount: 3,
                    skippedCapCount: 0,
                  },
                ],
              });
              return p;
            },
          };
        },
      })),
    };

    await runNewArrivalCampaignTask({
      database: mockDb as never,
      task: {
        id: 't-campaign',
        payload: { campaignId },
        attempts: 1,
        maxAttempts: 3,
      } as never,
      assertLease: async () => undefined,
      publicBaseUrl: 'https://album.example.com',
      feishuWebhook: { webhookUrl: VALID_FEISHU_URL },
      storeName: 'Sample Studio',
      fetchImpl: fetchMock,
    });

    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toContain('[Sample Studio] 新品相册 Web Push 推送完成：《春季客片精选》');
    expect(sentTexts[0]).toContain('成功送达 0 人，无有效订阅访客');
  });
});
