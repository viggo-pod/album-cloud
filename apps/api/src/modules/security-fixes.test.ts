import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import { transcodeVideo } from '../infra/video-processing.js';
import { settingsSchema } from './settings.js';
import { entitlementSchema } from './storage-lifecycle.js';
import {
  escapeLikePattern,
  isDatabaseErrorCode,
  isSafePublicHttpUrl,
  parseUuidParam,
} from './validation-helpers.js';

describe('security & stability validation helpers', () => {
  it('validates UUID route parameters and rejects malformed IDs', () => {
    expect(parseUuidParam('123e4567-e89b-42d3-a456-426614174000')).toBe(
      '123e4567-e89b-42d3-a456-426614174000',
    );
    expect(parseUuidParam('not-a-uuid')).toBeNull();
    expect(parseUuidParam('../etc/passwd')).toBeNull();
    expect(parseUuidParam(undefined)).toBeNull();
  });

  it('escapes SQL LIKE wildcards', () => {
    expect(escapeLikePattern('100%_test\\name')).toBe('100\\%\\_test\\\\name');
  });

  it('blocks internal, metadata, credential, and non-HTTP URLs', () => {
    expect(isSafePublicHttpUrl('https://example.com/logo.png')).toBe(true);
    expect(isSafePublicHttpUrl('http://127.0.0.1:8080/')).toBe(false);
    expect(isSafePublicHttpUrl('http://localhost/admin')).toBe(false);
    expect(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/')).toBe(
      false,
    );
    expect(isSafePublicHttpUrl('http://192.168.1.10/')).toBe(false);
    expect(isSafePublicHttpUrl('https://user:secret@example.com/')).toBe(false);
    expect(isSafePublicHttpUrl('javascript:alert(1)')).toBe(false);
  });

  it('detects PostgreSQL error codes even when wrapped inside cause', () => {
    expect(isDatabaseErrorCode({ code: '22P02' }, '22P02')).toBe(true);
    expect(
      isDatabaseErrorCode({ cause: { code: '23505' } }, '23505'),
    ).toBe(true);
    expect(isDatabaseErrorCode({ code: '99999' }, '22P02')).toBe(false);
  });

  it('caps system-bound settings and storage entitlement integers', () => {
    expect(
      settingsSchema.safeParse({ uploadMaxBytes: 1024 * 1024 * 1024 }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({
        logoUrl: 'http://169.254.169.254/latest/meta-data/',
      }).success,
    ).toBe(false);
    expect(
      entitlementSchema.safeParse({ storageQuotaBytes: 999_999_999_999_999 })
        .success,
    ).toBe(false);
  });

  it('rejects dash-prefixed arguments in ffmpeg wrappers', async () => {
    await expect(
      transcodeVideo('-malicious-arg.mp4', '/tmp/safe-dir'),
    ).rejects.toThrow('Invalid input path');
  });

  it('normalizes gateway DB syntax errors to 400 instead of leaking 500', async () => {
    const app = buildApp();
    app.get('/__test/db-22p02', async () => {
      throw Object.assign(new Error('invalid input syntax for type uuid'), {
        code: '22P02',
      });
    });
    const res = await app.inject({ method: 'GET', url: '/__test/db-22p02' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    await app.close();
  });
});
