import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import type { Database } from '../infra/database.js';
import {
  buildArrivalPushMessage,
  parseNewArrivalConfig,
  runNewArrivalCampaignTask,
} from './new-arrivals.js';

describe('new arrival configuration & digest payloads', () => {
  it('defaults to a 600s digest window and validates 90-1800s bounds', () => {
    expect(parseNewArrivalConfig(undefined)).toEqual({
      enabled: true,
      windowSeconds: 600,
      dailyCapPerVisitor: 3,
    });
    expect(
      parseNewArrivalConfig({
        enabled: false,
        windowSeconds: 90,
        dailyCapPerVisitor: 5,
      }),
    ).toEqual({
      enabled: false,
      windowSeconds: 90,
      dailyCapPerVisitor: 5,
    });
    expect(
      parseNewArrivalConfig({
        enabled: true,
        windowSeconds: 1800,
        dailyCapPerVisitor: 1,
      }),
    ).toEqual({
      enabled: true,
      windowSeconds: 1800,
      dailyCapPerVisitor: 1,
    });
    expect(
      parseNewArrivalConfig({
        enabled: true,
        windowSeconds: 30,
        dailyCapPerVisitor: 3,
      }),
    ).toEqual({
      enabled: true,
      windowSeconds: 600,
      dailyCapPerVisitor: 3,
    });
  });

  it('builds single-album rich push payloads only with published cover media', () => {
    const withCover = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: null,
      customBody: null,
      locale: 'zh-CN',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com/',
      albums: [
        {
          id: 'a1',
          title: 'Linen Jacket Lookbook',
          slug: 'linen01',
          coverMediaId: '22222222-2222-4222-8222-222222222222',
          coverPublished: true,
        },
      ],
    });
    expect(withCover).toEqual({
      title: 'Linen Jacket Lookbook',
      body: '新相册已公开发布，点击立即浏览大图',
      url: 'https://ac.example.com/albums/linen01?arrivalCampaign=11111111-1111-4111-8111-111111111111',
      image:
        'https://ac.example.com/media/22222222-2222-4222-8222-222222222222/medium',
      tag: 'new-arrival-campaign:11111111-1111-4111-8111-111111111111',
    });

    const draftCover = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: null,
      customBody: null,
      locale: 'en-US',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com',
      albums: [
        {
          id: 'a1',
          title: 'Linen Jacket Lookbook',
          slug: 'linen01',
          coverMediaId: '22222222-2222-4222-8222-222222222222',
          coverPublished: false,
        },
      ],
    });
    expect(draftCover.image).toBeUndefined();
    expect(draftCover.body).toBe(
      'New album published — tap to browse photos',
    );
  });

  it('coalesces multiple albums into one digest notification with custom copy support', () => {
    const digest = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: '春季上新专场',
      customBody: '精选 2 本相册今日已就绪',
      locale: 'zh-CN',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com',
      albums: [
        {
          id: 'a1',
          title: 'Coat A',
          slug: 'coat01',
          coverMediaId: null,
          coverPublished: false,
        },
        {
          id: 'a2',
          title: 'Pant B',
          slug: 'pant02',
          coverMediaId: '33333333-3333-4333-8333-333333333333',
          coverPublished: true,
        },
      ],
    });
    expect(digest).toEqual({
      title: '春季上新专场',
      body: '精选 2 本相册今日已就绪',
      url: 'https://ac.example.com/?newArrivals=11111111-1111-4111-8111-111111111111',
      image:
        'https://ac.example.com/media/33333333-3333-4333-8333-333333333333/medium',
      tag: 'new-arrival-campaign:11111111-1111-4111-8111-111111111111',
    });
  });

  it('bounds custom body length and enforces strict per-locale fallback without language mixing', () => {
    const longBody = 'A'.repeat(240);
    const msg = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: null,
      customBody: longBody,
      locale: 'en-US',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com',
      albums: [
        {
          id: 'a1',
          title: 'Linen Jacket',
          slug: 'linen01',
          coverMediaId: null,
          coverPublished: false,
        },
      ],
    });
    expect(msg.body).toHaveLength(240);

    const bilingualMap = {
      'zh-CN': '冬季羊绒特辑',
      'en-US': 'Winter Cashmere Edit',
    };
    const zhMsg = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: bilingualMap,
      customBody: { 'zh-CN': '仅看中文摘要' },
      locale: 'zh-CN',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com',
      albums: [
        {
          id: 'a1',
          title: 'Linen Jacket',
          slug: 'linen01',
          coverMediaId: null,
          coverPublished: false,
        },
      ],
    });
    const enMsg = buildArrivalPushMessage({
      campaignId: '11111111-1111-4111-8111-111111111111',
      customTitle: bilingualMap,
      customBody: { 'zh-CN': '仅看中文摘要' },
      locale: 'en-US',
      storeName: 'Nord Studio',
      publicBaseUrl: 'https://ac.example.com',
      albums: [
        {
          id: 'a1',
          title: 'Linen Jacket',
          slug: 'linen01',
          coverMediaId: null,
          coverPublished: false,
        },
      ],
    });
    expect(zhMsg.title).toBe('冬季羊绒特辑');
    expect(zhMsg.body).toBe('仅看中文摘要');
    expect(enMsg.title).toBe('Winter Cashmere Edit');
    // 英文端缺少 en-US 自定义摘要时回退英文默认文案，严禁回退中文造成混排
    expect(enMsg.body).toBe('New album published — tap to browse photos');
  });

  it('guards new arrival admin routes against unauthenticated and cross-origin calls', async () => {
    const app = buildApp({
      appOrigin: 'http://localhost:5173',
      database: {} as Database,
      publicBaseUrl: 'http://localhost:5173',
    });

    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/new-arrivals/summary',
    });
    expect(summaryRes.statusCode).toBe(401);

    const csrfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/new-arrivals/test',
      headers: { origin: 'https://evil.example.test' },
      payload: {},
    });
    expect(csrfRes.statusCode).toBe(403);
    await app.close();
  });

  it('does not overwrite campaign status in finally when worker lease is lost mid-loop', async () => {
    const campaignId = '11111111-1111-4111-8111-111111111111';
    const orgId = '22222222-2222-4222-8222-222222222222';
    const subId = '33333333-3333-4333-8333-333333333333';
    const updatePayloads: Array<Record<string, unknown>> = [];
    const selectResults: Array<unknown[]> = [
      [
        {
          id: 'album-1',
          title: 'Album 1',
          slug: 'album-1',
          coverMediaId: null,
          coverStatus: null,
          coverDeletedAt: null,
          createdAt: new Date(),
        },
      ],
      [],
      [
        {
          id: subId,
          endpointCiphertext: 'enc-ep',
          keysCiphertext: 'enc-keys',
          locale: 'zh-CN',
        },
      ],
      [],
      [],
    ];
    let selectIdx = 0;
    const nextSelectResult = () => selectResults[selectIdx++] ?? [];
    const makeSelectBuilder = () => {
      const result = nextSelectResult();
      const chain: Record<string, unknown> = {
        from: () => chain,
        innerJoin: () => chain,
        leftJoin: () => chain,
        where: () => chain,
        groupBy: () => chain,
        orderBy: () => Promise.resolve(result),
        then: (
          onFulfilled: (v: unknown[]) => unknown,
          onRejected?: (r: unknown) => unknown,
        ) => Promise.resolve(result).then(onFulfilled, onRejected),
      };
      return chain;
    };

    const fakeDb = {
      select: () => makeSelectBuilder(),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updatePayloads.push(values);
          return {
            where: () => ({
              returning: async () =>
                updatePayloads.length === 1
                  ? [
                      {
                        id: campaignId,
                        organizationId: orgId,
                        status: 'sending',
                        customTitle: null,
                        customBody: null,
                      },
                    ]
                  : [],
              then: (
                onFulfilled: (v: undefined) => unknown,
                onRejected?: (r: unknown) => unknown,
              ) => Promise.resolve(undefined).then(onFulfilled, onRejected),
            }),
          };
        },
      }),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: async () => undefined,
        }),
      }),
    };

    await expect(
      runNewArrivalCampaignTask({
        database: fakeDb as unknown as Database,
        encryptionKey: 'test-key',
        publicBaseUrl: 'https://ac.example.com',
        pushAdapter: {
          send: async () => undefined,
        } as unknown as Parameters<typeof runNewArrivalCampaignTask>[0]['pushAdapter'],
        task: {
          id: 'task-1',
          organizationId: orgId,
          kind: 'new_arrival_campaign',
          status: 'running',
          payload: { campaignId },
          attempts: 3,
          maxAttempts: 3,
          idempotencyKey: 'k1',
          availableAt: new Date(),
          leaseUntil: null,
          workerId: 'w1',
          leaseToken: 'lt1',
          error: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as Parameters<typeof runNewArrivalCampaignTask>[0]['task'],
        assertLease: async () => {
          throw new Error('Lease lost');
        },
      }),
    ).rejects.toThrow('Lease lost');

    // 只有初始抢占 sending 与更新 targetAudienceCount，两次均未在 finally 中回写 completed/sending
    expect(updatePayloads.some((p) => 'sentCount' in p)).toBe(false);
    expect(updatePayloads.filter((p) => p.status === 'completed')).toHaveLength(0);
  });
});
