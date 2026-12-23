import { describe, expect, it, vi } from 'vitest';
import * as webpush from 'web-push';

import {
  decryptPushSecret,
  encryptPushSecret,
  isAllowedPushEndpoint,
  createWebPushAdapter,
  webPushTopicForProduct,
} from './web-push.js';

vi.mock('web-push', () => ({ sendNotification: vi.fn() }));

describe('Web Push endpoint and secret handling', () => {
  it('accepts known HTTPS push providers and rejects untrusted destinations', () => {
    expect(
      isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/test'),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint(
        'https://updates.push.services.mozilla.com/wpush/v2/test',
      ),
    ).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/test')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/test')).toBe(false);
    expect(isAllowedPushEndpoint('https://localhost/test')).toBe(false);
    expect(isAllowedPushEndpoint('https://127.0.0.1/test')).toBe(false);
    expect(isAllowedPushEndpoint('https://attacker.example.test/test')).toBe(
      false,
    );
    expect(
      isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/test'),
    ).toBe(false);
  });

  it('encrypts secrets with authenticated encryption', () => {
    const key = Buffer.alloc(32, 7).toString('base64url');
    const encrypted = encryptPushSecret('endpoint-secret', key);

    expect(encrypted).not.toContain('endpoint-secret');
    expect(decryptPushSecret(encrypted, key)).toBe('endpoint-secret');
    expect(() =>
      decryptPushSecret(encrypted, Buffer.alloc(32, 8).toString('base64url')),
    ).toThrow();
  });

  it('uses the product-scoped topic when sending a notification', async () => {
    const adapter = createWebPushAdapter({
      subject: 'mailto:test@example.com',
      publicKey: 'public',
      privateKey: 'private',
    });
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test',
      keys: { auth: 'auth', p256dh: 'p256dh' },
    };
    const payload = { title: 'Product', url: 'https://shop.example/p/item' };

    await adapter.send(subscription, payload, 'product-topic-a');
    await adapter.send(subscription, payload, 'product-topic-b');

    expect(vi.mocked(webpush.sendNotification).mock.calls).toHaveLength(2);
    expect(
      vi.mocked(webpush.sendNotification).mock.calls[0]?.[2],
    ).toMatchObject({
      topic: 'product-topic-a',
    });
    expect(
      vi.mocked(webpush.sendNotification).mock.calls[1]?.[2],
    ).toMatchObject({
      topic: 'product-topic-b',
    });
  });

  it('derives a stable RFC-compatible topic for each product', () => {
    const firstProduct = '63cb67e4-e34f-47b2-a702-4dc978b4913c';
    const secondProduct = '3bc0618e-e2dc-40e1-a99b-046c7046d1f0';
    const firstTopic = webPushTopicForProduct(firstProduct);

    expect(webPushTopicForProduct(firstProduct)).toBe(firstTopic);
    expect(webPushTopicForProduct(secondProduct)).not.toBe(firstTopic);
    expect(firstTopic).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
