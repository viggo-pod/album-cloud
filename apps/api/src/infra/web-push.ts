import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { isIP } from 'node:net';

import * as webpush from 'web-push';

export interface BrowserPushSubscription {
  endpoint: string;
  keys: { auth: string; p256dh: string };
}

export interface WebPushAdapter {
  send(
    subscription: BrowserPushSubscription,
    payload: {
      title: string;
      body?: string;
      url: string;
      image?: string;
      tag?: string;
    },
    topic: string,
  ): Promise<void>;
}

// 受信任的浏览器 Web Push 官方域名白名单（禁止转发到任意第三方或内网主机）
export const ALLOWED_WEB_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export function isAllowedPushEndpoint(value: string): boolean {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    return false;
  }
  const hostname = endpoint.hostname.toLowerCase();
  const address =
    hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1)
      : hostname;
  return (
    endpoint.protocol === 'https:' &&
    !endpoint.username &&
    !endpoint.password &&
    (!endpoint.port || endpoint.port === '443') &&
    isIP(address) === 0 &&
    ALLOWED_WEB_PUSH_HOSTS.some(
      (host) => hostname === host || hostname.endsWith(`.${host}`),
    )
  );
}

export function hashPushEndpoint(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex');
}

export function webPushTopicForProduct(productId: string): string {
  return createHash('sha256')
    .update(productId)
    .digest('base64url')
    .slice(0, 32);
}

/** 生成符合 RFC 8030 的上新批次 Web Push Topic（<=32 字符）。 */
export function webPushTopicForCampaign(campaignId: string): string {
  return createHash('sha256')
    .update(`campaign:${campaignId}`)
    .digest('base64url')
    .slice(0, 32);
}

function encryptionKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, 'base64url');
  if (key.length !== 32)
    throw new Error('Push encryption key must be 32 bytes');
  return key;
}

export function encryptPushSecret(value: string, encodedKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(encodedKey), iv);
  const ciphertext = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString('base64url'))
    .join('.');
}

export function decryptPushSecret(value: string, encodedKey: string): string {
  const [encodedIv, encodedTag, encodedCiphertext, extra] = value.split('.');
  if (!encodedIv || !encodedTag || !encodedCiphertext || extra)
    throw new Error('Encrypted push secret is malformed');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey(encodedKey),
    Buffer.from(encodedIv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export class WebPushDeliveryError extends Error {
  constructor(readonly statusCode: number | undefined) {
    super('Web Push delivery failed');
    this.name = 'WebPushDeliveryError';
  }
}

export function createWebPushAdapter(options: {
  subject: string;
  publicKey: string;
  privateKey: string;
}): WebPushAdapter {
  return {
    async send(subscription, payload, topic) {
      if (!isAllowedPushEndpoint(subscription.endpoint))
        throw new WebPushDeliveryError(undefined);
      try {
        await webpush.sendNotification(subscription, JSON.stringify(payload), {
          TTL: 3600,
          topic,
          urgency: 'normal',
          vapidDetails: {
            subject: options.subject,
            publicKey: options.publicKey,
            privateKey: options.privateKey,
          },
        });
      } catch (error) {
        const statusCode =
          typeof error === 'object' && error !== null && 'statusCode' in error
            ? Number(error.statusCode)
            : undefined;
        throw new WebPushDeliveryError(
          Number.isInteger(statusCode) ? statusCode : undefined,
        );
      }
    },
  };
}
