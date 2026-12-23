import { describe, expect, it } from 'vitest';

import { enUsApiMessages } from './locales/en-US.js';
import { zhCnApiMessages } from './locales/zh-CN.js';
import {
  buildApiErrorBody,
  extractLocalizedErrorMeta,
  resolveRequestLocale,
  tApi,
} from './index.js';

function placeholderSet(template: string): string[] {
  return Array.from(template.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]!).sort();
}

describe('backend api i18n catalogs', () => {
  it('keeps en-US and zh-CN keys and interpolation placeholders in 100% parity', () => {
    const enKeys = Object.keys(enUsApiMessages).sort();
    const zhKeys = Object.keys(zhCnApiMessages).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys as Array<keyof typeof enUsApiMessages>) {
      expect(zhCnApiMessages[key].trim().length).toBeGreaterThan(0);
      expect(placeholderSet(zhCnApiMessages[key])).toEqual(
        placeholderSet(enUsApiMessages[key]),
      );
    }
  });

  it('resolves locale from ?lang=, Accept-Language header, and fallback', () => {
    expect(
      resolveRequestLocale({
        headers: { 'accept-language': 'en-US,en;q=0.9' },
        query: { lang: 'zh-CN' },
      }),
    ).toBe('zh-CN');

    expect(
      resolveRequestLocale({
        headers: { 'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8' },
        query: {},
      }),
    ).toBe('zh-CN');

    expect(
      resolveRequestLocale(
        { headers: { 'accept-language': 'fr-FR,de;q=0.8' }, query: {} },
        'zh-CN',
      ),
    ).toBe('zh-CN');

    expect(resolveRequestLocale({ headers: {}, query: {} })).toBe('en-US');
  });

  it('renders parameterized localized error payloads cleanly', () => {
    const payload = buildApiErrorBody({
      code: 'VALIDATION_ERROR',
      messageKey: 'api.engagement.invalidContactTarget',
      locale: 'zh-CN',
      requestId: 'req-1',
    });
    expect(payload).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: '联系目标无效或私密分享访问已失效',
        messageKey: 'api.engagement.invalidContactTarget',
        requestId: 'req-1',
      },
    });
    expect(
      tApi('zh-CN', 'api.media.fileSizeLimit', { maxUploadBytes: 1024 }),
    ).toContain('1024');
  });

  it('respects Accept-Language q-weights and guards prototype keys in error metadata', () => {
    expect(
      resolveRequestLocale({
        headers: { 'accept-language': 'en-US;q=0, zh-CN;q=0.9' },
        query: {},
      }),
    ).toBe('zh-CN');

    expect(
      resolveRequestLocale({
        headers: { 'accept-language': 'zh-CN;q=0.2, en-US;q=0.9' },
        query: {},
      }),
    ).toBe('en-US');

    expect(
      resolveRequestLocale({
        headers: { 'accept-language': 'zh-CN;q=, en-US;q=0.5' },
        query: {},
      }),
    ).toBe('zh-CN');

    expect(extractLocalizedErrorMeta({ messageKey: 'toString' })).toEqual({});
    expect(extractLocalizedErrorMeta({ messageKey: 'constructor' })).toEqual({});
    expect(
      extractLocalizedErrorMeta({
        messageKey: 'api.media.fileSizeLimit',
        messageParams: { maxUploadBytes: 2048 },
      }),
    ).toEqual({
      messageKey: 'api.media.fileSizeLimit',
      messageParams: { maxUploadBytes: 2048 },
    });
  });
});
