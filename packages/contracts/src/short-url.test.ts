import { describe, expect, it } from 'vitest';
import {
  API_MANIFEST,
  APP_ROUTES,
  SHORT_USER_ID_REGEX,
  appPaths,
  generateShortCode,
  isSafeWechatH5Path,
  toSafeBase62Slug,
} from './index.js';

describe('short-url & api-manifest', () => {
  it('generates 6-char Base62 user IDs and validates them strictly', () => {
    for (let i = 0; i < 20; i++) {
      const code = generateShortCode(6);
      expect(code).toMatch(SHORT_USER_ID_REGEX);
      expect(code.length).toBe(6);
    }
    expect(SHORT_USER_ID_REGEX.test('u_1234')).toBe(false);
    expect(SHORT_USER_ID_REGEX.test('aB3k9Z')).toBe(true);
  });

  it('keeps all APP_ROUTES semantic kebab-case segments WeChat-safe', () => {
    for (const pattern of Object.values(APP_ROUTES)) {
      const staticSegments = pattern
        .split('/')
        .filter((s) => s && !s.startsWith(':'));
      for (const seg of staticSegments) {
        expect(seg).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
      }
      const concrete = pattern.replace(/:[A-Za-z0-9]+/g, 'aB3k9Z');
      expect(isSafeWechatH5Path(concrete)).toBe(true);
    }
  });

  it('sanitizes slugs and blocks base64/chinese/special characters in H5 URLs', () => {
    expect(toSafeBase62Slug('测试商品-2026_v1')).toBe('2026v1');
    expect(toSafeBase62Slug('纯中文名称')).toMatch(/^[0-9a-zA-Z]{6}$/);
    expect(isSafeWechatH5Path('/c/aB3k9Z')).toBe(true);
    expect(isSafeWechatH5Path('/privacy-policy')).toBe(true);
    expect(isSafeWechatH5Path('/share#abc==')).toBe(false);
    expect(isSafeWechatH5Path('/c/测试')).toBe(false);
    expect(isSafeWechatH5Path('/c/a_b')).toBe(false);
    expect(appPaths.shortLink('aB3k9Z')).toBe('/to?code=aB3k9Z');
  });

  it('registers API endpoints without duplicate method+path', () => {
    const seen = new Set<string>();
    for (const item of API_MANIFEST) {
      const key = `${item.method} ${item.path}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    expect(API_MANIFEST.length).toBeGreaterThan(60);
  });
});
