import { describe, expect, it } from 'vitest';

import {
  assertProductionApiCredentials,
  isCloudflarePurgeConfigured,
  isR2PublicWorkerConfigured,
  parseEnvironment,
} from './index.js';

const validEnvironment = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://localhost:5173',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  DATABASE_URL: 'postgres://app:app@localhost:5432/album_cloud',
  SESSION_SECRET: 'a-secure-session-secret-with-32-bytes',
  COOKIE_SECURE: 'false',
  MEDIA_ROOT: './data/media',
  MAX_UPLOAD_BYTES: '20971520',
  TASK_LEASE_MS: '30000',
  SITE_NAME: 'My Album',
  LOG_LEVEL: 'info',
};

describe('parseEnvironment', () => {
  it('parses a valid environment', () => {
    const environment = parseEnvironment(validEnvironment);

    expect(environment.API_PORT).toBe(3000);
    expect(environment.COOKIE_SECURE).toBe(false);
    expect(environment.TASK_LEASE_MS).toBe(30_000);
  });

  it('rejects a short session secret', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, SESSION_SECRET: 'too-short' }),
    ).toThrow();
  });

  it('requires complete credentials when S3 storage is selected', () => {
    expect(
      parseEnvironment({ ...validEnvironment, STORAGE_DRIVER: 'local' })
        .STORAGE_DRIVER,
    ).toBe('local');
    expect(() =>
      parseEnvironment({ ...validEnvironment, STORAGE_DRIVER: 's3' }),
    ).toThrow(/S3 storage requires/);
    expect(
      parseEnvironment({
        ...validEnvironment,
        S3_ACCESS_KEY_ID: 'access',
        S3_BUCKET: 'album',
        S3_SECRET_ACCESS_KEY: 'secret',
        STORAGE_DRIVER: 's3',
      }).STORAGE_DRIVER,
    ).toBe('s3');
  });

  it('allows S3/R2 storage in production and validates Worker origin, Purge pairing, and presigned TTL', () => {
    const prodEnv = parseEnvironment({
      ...validEnvironment,
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://album.invalid',
      PUBLIC_BASE_URL: 'https://album.invalid',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
      S3_REGION: 'auto',
      S3_BUCKET: 'album-private',
      S3_ACCESS_KEY_ID: 'access',
      S3_SECRET_ACCESS_KEY: 'secret',
      R2_PUBLIC_WORKER_ORIGIN: 'https://media.invalid',
      CLOUDFLARE_ZONE_ID: 'zone-123',
      CLOUDFLARE_PURGE_TOKEN: 'purge-token-123',
    });
    expect(prodEnv.STORAGE_DRIVER).toBe('s3');
    expect(prodEnv.R2_PRESIGNED_URL_TTL_SECONDS).toBe(120);
    expect(isCloudflarePurgeConfigured(prodEnv)).toBe(true);
    expect(isR2PublicWorkerConfigured(prodEnv)).toBe(true);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        CLOUDFLARE_ZONE_ID: 'zone-123',
      }),
    ).toThrow(/CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        R2_PUBLIC_WORKER_ORIGIN: 'http://media.invalid',
      }),
    ).toThrow(/Production R2_PUBLIC_WORKER_ORIGIN/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'http://127.0.0.1:9000',
        S3_BUCKET: 'album-private',
        S3_ACCESS_KEY_ID: 'access',
        S3_SECRET_ACCESS_KEY: 'secret',
      }),
    ).toThrow(/Production S3_ENDPOINT/);

    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        R2_PRESIGNED_URL_TTL_SECONDS: '30',
      }),
    ).toThrow();
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        R2_PRESIGNED_URL_TTL_SECONDS: '300',
      }),
    ).toThrow();
  });

  it('rejects localhost, loopback, local, and example values in production environment', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
      }),
    ).toThrow(/Production APP_ORIGIN/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://example.com',
      }),
    ).toThrow(/Production PUBLIC_BASE_URL/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'mailto:admin@example.test',
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
      }),
    ).toThrow(/Production VAPID_SUBJECT/);
    expect(() =>
      assertProductionApiCredentials({
        ADMIN_EMAIL: 'admin@example.test',
        ADMIN_PASSWORD: 'strong-password-1234',
        ADMIN_ENTRY_CODE: 'tstAdm',
      }),
    ).toThrow(/ADMIN_EMAIL/);
    expect(() =>
      assertProductionApiCredentials({
        ADMIN_EMAIL: 'owner@album.invalid',
        ADMIN_PASSWORD: 'strong-password-1234',
        ADMIN_ENTRY_CODE: 'tstAdm',
      }),
    ).not.toThrow();
  });

  it('rejects a task lease that is too short for a worker heartbeat', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, TASK_LEASE_MS: '99' }),
    ).toThrow();
  });

  it('requires all Web Push credentials together', () => {
    expect(() =>
      parseEnvironment({ ...validEnvironment, VAPID_PUBLIC_KEY: 'public' }),
    ).toThrow(/must be configured together/);

    const environment = parseEnvironment({
      ...validEnvironment,
      VAPID_PUBLIC_KEY: 'public',
      VAPID_PRIVATE_KEY: 'private',
      VAPID_SUBJECT: 'mailto:push@example.test',
      PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
    });
    expect(environment.VAPID_SUBJECT).toBe('mailto:push@example.test');
  });

  it('requires secure translation provider configuration in production', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        TRANSLATION_API_REGION: 'australiaeast',
      }),
    ).toThrow(/requires TRANSLATION_API_KEY/);
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        TRANSLATION_API_URL: 'http://translate.example.test/translate',
      }),
    ).toThrow(/translation provider must use HTTPS/);
    expect(
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        TRANSLATION_API_KEY: 'provider-secret',
        TRANSLATION_API_REGION: 'australiaeast',
      }).TRANSLATION_API_REGION,
    ).toBe('australiaeast');
    expect(
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        TRANSLATION_API_URL: 'https://api.cognitive.microsofttranslator.com/translate',
        TRANSLATION_API_KEY: 'provider-secret',
      }).TRANSLATION_API_URL,
    ).toBe('https://api.cognitive.microsofttranslator.com/translate');
  });

  it('reports invalid VAPID_SUBJECT URL via Zod issue instead of throwing TypeError', () => {
    expect(() =>
      parseEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://album.invalid',
        PUBLIC_BASE_URL: 'https://album.invalid',
        VAPID_PUBLIC_KEY: 'public',
        VAPID_PRIVATE_KEY: 'private',
        VAPID_SUBJECT: 'https://[invalid-host',
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY: 'A'.repeat(43),
      }),
    ).toThrow(/Invalid VAPID_SUBJECT URL/);
  });

});
