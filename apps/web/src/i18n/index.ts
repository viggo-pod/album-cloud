// 基于 i18next + react-i18next 的前端多语言基建（参照 mental-health-screen 方案）：
// - 按模块拆分为 zh-CN/*.ts 与 en/*.ts，支持 `{var}` 参数插值与向后兼容键值
// - 提供 enumLabel(family, code) 枚举统一转译，缺失时回显原代码
import type { Locale } from '@album-cloud/contracts';
import i18next, { type i18n as I18nInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.js';
import zhCN from './zh-CN.js';
import { readRoleItem, writeRoleItem } from '../lib/role-storage.js';

// 语言偏好按角色隔离存储：用户端 ac:user:locale，商家端 ac:admin:locale
export const LOCALE_STORAGE_NAME = 'locale';
export const SUPPORTED_LOCALES: readonly Locale[] = ['zh-CN', 'en-US'];

// URL ?lang= 仅在当前页面会话内生效，不写入本地存储，避免分享链接改写同设备已保存的语言偏好
let sessionLocaleOverride: Locale | null = null;

export function readStoredLocale(): Locale | null {
  const stored = readRoleItem(LOCALE_STORAGE_NAME);
  return stored === 'zh-CN' || stored === 'en-US' ? stored : null;
}

/** 仅在用户主动切换语言时调用：持久化当前角色语言并清除会话级覆盖。 */
export function persistLocaleValue(nextLocale: Locale): void {
  sessionLocaleOverride = null;
  writeRoleItem(LOCALE_STORAGE_NAME, nextLocale);
}

/** 规范化语言标签：简繁中文归并为 zh-CN，英语及其他非中文语言统一归并为 en-US。 */
export function normalizeBrowserLocale(languageTag: string | null | undefined): Locale | null {
  const normalized = languageTag?.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return null;
  if (
    normalized === 'zh' ||
    normalized.startsWith('zh-') ||
    normalized === 'cmn' ||
    normalized.startsWith('cmn-')
  ) {
    return 'zh-CN';
  }
  return 'en-US';
}

/** 查询 Chrome/Firefox/Edge 标准首选语言接口（navigator.languages 优先，navigator.language 兜底）。 */
export function detectBrowserPreferredLocale(): Locale | null {
  if (typeof navigator === 'undefined') return null;
  const preferredList = Array.isArray(navigator.languages)
    ? navigator.languages
    : [];
  const primary = preferredList.find((item) => typeof item === 'string' && item.trim()) ??
    navigator.language;
  return normalizeBrowserLocale(primary);
}

export function resolveEffectiveLocale(storeDefaultLocale?: Locale | null): Locale {
  if (typeof window === 'undefined') return storeDefaultLocale ?? 'en-US';
  const requested = new URLSearchParams(window.location.search).get('lang');
  const normalizedRequested = normalizeBrowserLocale(requested);
  if (normalizedRequested) {
    sessionLocaleOverride = normalizedRequested;
    return normalizedRequested;
  }
  if (sessionLocaleOverride) return sessionLocaleOverride;
  const stored = readStoredLocale();
  if (stored) return stored;
  const browserLocale = detectBrowserPreferredLocale();
  if (browserLocale) return browserLocale;
  if (storeDefaultLocale === 'zh-CN' || storeDefaultLocale === 'en-US') {
    return storeDefaultLocale;
  }
  return 'en-US';
}

export const i18n: I18nInstance = i18next.createInstance();

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    'en-US': { translation: en },
  },
  lng: resolveEffectiveLocale(),
  fallbackLng: 'en-US',
  keySeparator: false,
  nsSeparator: false,
  interpolation: {
    escapeValue: false,
    prefix: '{',
    suffix: '}',
  },
  returnEmptyString: false,
});

export type EnumFamily =
  | 'availability'
  | 'publishStatus'
  | 'visibility'
  | 'orderStatus'
  | 'leadStatus'
  | 'paymentStatus'
  | 'commentStatus'
  | 'mediaKind'
  | 'similarityReason'
  | 'analyticsEvent'
  | 'analyticsTarget';

/** 枚举代码本地化标签，未配置映射时安全回显原枚举值。 */
export function enumLabel(family: EnumFamily, code: unknown): string {
  if (code == null || code === '') return '—';
  const key = `enum.${family}.${String(code)}`;
  const translated = i18n.t(key);
  return translated === key ? String(code) : translated;
}
