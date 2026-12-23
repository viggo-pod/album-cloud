import { describe, expect, it } from 'vitest';

import {
  buildCurrencyOptions,
  formatDateTime,
  formatMajorAmount,
  formatMoney,
  parseMajorAmount,
  reformatMajorDecimal,
  sanitizeDecimalInput,
  currencyFractionDigits,
} from './locale-format.js';

describe('locale formatting', () => {
  it('formats currency using the ISO minor-unit precision without converting currency', () => {
    expect(formatMoney(123, 'JPY', 'en-US')).toBe('¥123');
    expect(formatMoney(12345, 'KWD', 'en-US')).toBe('KWD 12.345');
    expect(formatMoney(12345, 'AUD', 'de-DE')).toBe('123,45 AU$');
  });

  it('formats timestamps using the selected locale and time zone', () => {
    expect(formatDateTime('2026-01-01T00:00:00.000Z', 'en-US', 'UTC')).toBe(
      'Jan 1, 2026, 12:00 AM',
    );
    expect(
      formatDateTime('2026-01-01T00:00:00.000Z', 'en-US', 'Asia/Tokyo'),
    ).toBe('Jan 1, 2026, 9:00 AM');
  });

  it('parses and shows editable prices using each currency minor-unit scale', () => {
    expect(formatMajorAmount(123, 'JPY')).toBe('123');
    expect(parseMajorAmount('123', 'JPY')).toBe(123);
    expect(formatMajorAmount(12345, 'KWD')).toBe('12.345');
    expect(parseMajorAmount('12.345', 'KWD')).toBe(12345);
    expect(currencyFractionDigits('', 'en-US')).toBe(2);
  });

  it('localizes currency display options via Intl.DisplayNames across locales', () => {
    const zhAud = buildCurrencyOptions('AUD', 'zh-CN').find((item) => item.value === 'AUD');
    const enAud = buildCurrencyOptions('AUD', 'en-US').find((item) => item.value === 'AUD');
    expect(zhAud?.label).toContain('AUD ·');
    expect(zhAud?.label).toContain('澳大利亚元');
    expect(enAud?.label).toBe('AUD · Australian Dollar');

    // 未指定币种或小写自定义币种时保持选项完整与置顶
    expect(buildCurrencyOptions('', 'zh-CN')[0]?.value).toBe('AUD');
    const customFirst = buildCurrencyOptions('thb', 'en-US');
    expect(customFirst[0]?.value).toBe('THB');
    expect(customFirst.filter((item) => item.value === 'AUD')).toHaveLength(1);
  });

  it('reformats editable major decimal amounts across fraction scales without 100x scaling', () => {
    expect(reformatMajorDecimal('100.00', 'JPY')).toBe('100');
    expect(reformatMajorDecimal('1000', 'AUD')).toBe('1000.00');
    expect(reformatMajorDecimal('12.345', 'KWD')).toBe('12.345');
    expect(reformatMajorDecimal('not-a-number', 'AUD')).toBeNull();
    expect(reformatMajorDecimal('   ', 'AUD')).toBeNull();
  });

  it('sanitizes decimal price input while preserving partial decimal typing', () => {
    expect(sanitizeDecimalInput('18.')).toBe('18.');
    expect(sanitizeDecimalInput('18.5')).toBe('18.5');
    expect(sanitizeDecimalInput('12.3.4')).toBe('12.34');
    expect(sanitizeDecimalInput('abc99.05xyz')).toBe('99.05');
    expect(sanitizeDecimalInput('')).toBe('');
  });
});
