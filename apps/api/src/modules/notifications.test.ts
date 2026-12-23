import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import { pushSubscriptions, visitors } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { pushInputSchema, registerPushRoutes } from './notifications.js';

describe('new arrival notifications defaults', () => {
  it('defaults visitors.newArrivalAlerts to true and pushSubscriptions.locale to zh-CN in schema', () => {
    expect(visitors.newArrivalAlerts.default).toBe(true);
    expect(pushSubscriptions.locale.default).toBe('zh-CN');
  });

  it('returns subscribed: true for a fresh visitor without an identity cookie', async () => {
    const app = buildApp();
    registerPushRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database: {} as Database,
      publicBaseUrl: 'http://localhost:5173',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/push-subscription',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      data: {
        available: false,
        subscribed: true,
        pushRegistered: false,
        publicKey: null,
      },
    });
    await app.close();
  });

  it('accepts browser PushSubscriptionJSON with expirationTime: null and Safari standard Base64 keys', () => {
    const parsed = pushInputSchema.parse({
      endpoint: 'https://fcm.googleapis.com/fcm/send/example-token',
      expirationTime: null,
      keys: {
        auth: 'PltVPtqB4fW5EBaNmNcDDA',
        p256dh:
          'BNg5sAtlycf_-8lJKUw5TJPK9hdlN5EsBAkBD1dnFGDENohQMPX_wElC5ll-FKNQSRKaziEbkXZqJyipou93ttM',
      },
    });
    expect(parsed.endpoint).toBe(
      'https://fcm.googleapis.com/fcm/send/example-token',
    );

    const safariParsed = pushInputSchema.parse({
      endpoint: 'https://web.push.apple.com/example-safari-token',
      keys: {
        auth: 'PltVPtq+4fW5/BaNmNcDDA==',
        p256dh:
          'BNg5sAtlycf+/8lJKUw5TJPK9hdlN5EsBAkBD1dnFGDENohQMPX/wElC5ll+FKNQSRKaziEbkXZqJyipou93ttM=',
      },
    });
    expect(safariParsed.endpoint).toBe(
      'https://web.push.apple.com/example-safari-token',
    );
  });

  it('rotates unknown or low-entropy client cookies instead of accepting session fixation', async () => {
    const insertedHashes: string[] = [];
    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      })),
      insert: vi.fn().mockImplementation(() => ({
        values: (val: { visitorKeyHash: string }) => {
          insertedHashes.push(val.visitorKeyHash);
          return {
            onConflictDoNothing: () => ({
              returning: async () => [{ id: 'visitor-new-1' }],
            }),
          };
        },
      })),
      update: vi.fn().mockImplementation(() => ({
        set: () => ({
          where: async () => [],
        }),
      })),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerPushRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'http://localhost:5173',
    });

    const attackerToken = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/public/push-subscription',
      headers: {
        origin: 'http://localhost:5173',
        cookie: `album_visitor=${attackerToken}`,
      },
      payload: { enabled: true },
    });

    expect(res.statusCode).toBe(200);
    const setCookieHeader = String(res.headers['set-cookie'] ?? '');
    expect(setCookieHeader).toContain('album_visitor=');
    expect(setCookieHeader).not.toContain(`album_visitor=${attackerToken}`);
    expect(insertedHashes).toHaveLength(1);
    await app.close();
  });

  it('does not create a visitor row or set a cookie on DELETE /api/v1/public/push-subscription without a valid visitor', async () => {
    const insertSpy = vi.fn();
    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      })),
      insert: insertSpy,
      update: vi.fn(),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerPushRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'http://localhost:5173',
    });

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/public/push-subscription',
      headers: {
        origin: 'http://localhost:5173',
      },
      payload: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/example-token',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { subscribed: false } });
    expect(insertSpy).not.toHaveBeenCalled();
    expect(res.headers['set-cookie']).toBeUndefined();
    await app.close();
  });
});
