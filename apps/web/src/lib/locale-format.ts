export function formatMoney(
  amountMinor: number,
  currency: string,
  locale: string,
): string {
  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
  });
  const fractionDigits = currencyFractionDigits(currency, locale);
  return formatter.format(amountMinor / 10 ** fractionDigits);
}

/** 格式化标准电商优惠券计价公式：<unit>原价 - <unit>优惠价(百分比) = <unit>最终价 */
export function formatOrderDiscountFormula(
  subtotalAmount: number,
  discountAmount: number,
  totalAmount: number,
  currency: string,
  locale: string,
): string {
  const percent =
    subtotalAmount > 0
      ? Math.round((discountAmount / subtotalAmount) * 10000) / 100
      : 0;
  return `${formatMoney(subtotalAmount, currency, locale)} - ${formatMoney(discountAmount, currency, locale)} (${percent}%) = ${formatMoney(totalAmount, currency, locale)}`;
}

export function currencyFractionDigits(
  currency: string,
  locale = 'en-US',
): number {
  try {
    return (
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function formatMajorAmount(
  amountMinor: number,
  currency: string,
): string {
  const fractionDigits = currencyFractionDigits(currency);
  return (amountMinor / 10 ** fractionDigits).toFixed(fractionDigits);
}

export function parseMajorAmount(value: string, currency: string): number {
  return Math.round(Number(value) * 10 ** currencyFractionDigits(currency));
}

/** 清理价格十进制输入：保留数字与至多一个小数点，避免受控 type="number" 在输入小数点瞬间被浏览器清空。 */
export function sanitizeDecimalInput(rawValue: string): string {
  const cleaned = rawValue.replace(/[^\d.]/g, '');
  const dotIndex = cleaned.indexOf('.');
  if (dotIndex === -1) return cleaned;
  return `${cleaned.slice(0, dotIndex + 1)}${cleaned.slice(dotIndex + 1).replace(/\./g, '')}`;
}

/** 切换展示币种时保留主单位数值并按目标币种小数位重新格式化，避免按最小单位整数跨币种缩放 100 倍。 */
export function reformatMajorDecimal(
  rawValue: string,
  targetCurrency: string,
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) return null;
  return numeric.toFixed(currencyFractionDigits(targetCurrency));
}

export function formatDateTime(
  value: string | Date,
  locale: string,
  timeZone = 'UTC',
): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(value));
}

/** 格式化紧凑型日期时间（YYYY/MM/DD HH:mm），用于浏览历史与单图上传时间下标。 */
export function formatCompactDateTime(
  iso: string | undefined,
  locale: string,
  timeZone: string,
  invalidFallback?: string,
): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return invalidFallback ?? '';
  try {
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

// 常用币种与时区枚举：供店铺设置、商品与优惠券下拉框复用，并保留已配置的自定义选项
export const COMMON_CURRENCY_CODES: readonly string[] = [
  'AUD',
  'USD',
  'CNY',
  'HKD',
  'EUR',
  'GBP',
  'JPY',
  'SGD',
  'CAD',
  'NZD',
  'TWD',
  'KRW',
];

function resolveCurrencyDisplayName(code: string, locale: string): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const displayNames = new Intl.DisplayNames([locale || 'en-US'], { type: 'currency' });
      return displayNames.of(code) || code;
    }
  } catch {
    // 非法语言标识回退原币种代码
  }
  return code;
}

export const COMMON_TIME_ZONES: readonly string[] = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Asia/Seoul',
  'Asia/Bangkok',
  'Asia/Dubai',
  'Australia/Sydney',
  'Australia/Melbourne',
  'Australia/Brisbane',
  'Pacific/Auckland',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Zurich',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'America/Toronto',
];

export function buildCurrencyOptions(current?: string | null, locale = 'zh-CN') {
  const normalized = current?.trim().toUpperCase();
  const base = COMMON_CURRENCY_CODES.map((code) => ({
    value: code,
    label: `${code} · ${resolveCurrencyDisplayName(code, locale)}`,
  }));
  if (normalized && /^[A-Z]{3}$/.test(normalized) && !base.some((o) => o.value === normalized)) {
    return [
      { value: normalized, label: `${normalized} · ${resolveCurrencyDisplayName(normalized, locale)}` },
      ...base,
    ];
  }
  return base;
}

export function buildTimeZoneOptions(current?: string | null): string[] {
  const normalized = current?.trim();
  if (normalized && !COMMON_TIME_ZONES.includes(normalized)) {
    return [normalized, ...COMMON_TIME_ZONES];
  }
  return [...COMMON_TIME_ZONES];
}
