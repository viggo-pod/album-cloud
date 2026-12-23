import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_SHARE_POSTER_TEMPLATE,
  DEFAULT_STORE_QR_TEMPLATE,
  normalizeLocalizedTextMap,
  resolveSharePosterTemplateId,
  resolveStoreQrTemplateId,
  type FeatureFlags,
  type Locale,
  type LocalizedTextValue,
  type SharePosterTemplateId,
  type SocialLinkItem,
  type StoreQrTemplateId,
  type ThemeSettings,
} from '@album-cloud/contracts';
import { Languages, Monitor, Moon, Sun } from 'lucide-react';
import { Select } from './components/ui/select.js';
import { I18nextProvider, useTranslation } from 'react-i18next';
import {
  API_UNAUTHORIZED_EVENT,
  ApiClientError,
} from './lib/api-client.js';
import { adminApiGateway } from './lib/admin-api-gateway.js';
import {
  SELLER_SESSION_REFRESH_NAME,
  shouldRefreshSellerSession,
} from './lib/input-helpers.js';
import {
  readRoleItem,
  removeRoleItem,
  subscribeRoleItem,
  writeRoleItem,
} from './lib/role-storage.js';
import { publicApiGateway } from './lib/public-api-gateway.js';
import {
  enumLabel,
  i18n,
  LOCALE_STORAGE_NAME,
  persistLocaleValue,
  readStoredLocale,
  resolveEffectiveLocale,
} from './i18n/index.js';

export { enumLabel, i18n, resolveEffectiveLocale };

export const defaultFeatureFlags: Required<FeatureFlags> = {
  downloads: true,
};

export const defaultTheme: ThemeSettings = {
  primaryColor: '#2563eb',
  accentColor: '#0ea5e9',
  logoUrl: null,
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale, options?: { persist?: boolean }) => void;
  timeZone: string;
  setTimeZone: (timeZone: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  tx: (en: string, zh: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

// 以下均为角色隔离键名（实际键为 ac:user:* 或 ac:admin:*），用户端与商家端互不影响
const COLOR_MODE_STORAGE_NAME = 'color-mode';
const THEME_COLORS_STORAGE_NAME = 'theme-colors';
const SHARE_TEMPLATE_PREFS_STORAGE_NAME = 'share-template-prefs';
const SELLER_PROFILE_STORAGE_NAME = 'seller-profile';

export interface UserThemeColors {
  primaryColor: string;
  accentColor: string;
}

export interface ShareTemplatePreferences {
  sharePosterTemplate: SharePosterTemplateId;
  storeQrTemplate: StoreQrTemplateId;
}

export const defaultShareTemplatePrefs: ShareTemplatePreferences = {
  sharePosterTemplate: DEFAULT_SHARE_POSTER_TEMPLATE,
  storeQrTemplate: DEFAULT_STORE_QR_TEMPLATE,
};

const DEFAULT_LIGHT_PRIMARY = '#2563eb';
const DEFAULT_LIGHT_ACCENT = '#0ea5e9';
const LIGHT_SURFACE_BASE = '#f8fafd';
const DARK_SURFACE_BASE = '#111720';
const DARK_SURFACE_ELEVATED = '#18202c';

const CUSTOM_THEME_CSS_VARS = [
  '--primary',
  '--primary-foreground',
  '--ring',
  '--ac-link-color',
  '--ac-btn-primary-border',
  '--accent',
  '--accent-foreground',
  '--ac-badge-accent-bg',
  '--ac-badge-accent-fg',
  '--ac-badge-accent-border',
  '--ac-color-primary',
  '--ac-color-accent',
  '--ac-color-brand',
  '--ac-color-brand-text',
] as const;

export type ColorMode = 'light' | 'dark' | 'system';
export type ResolvedColorMode = 'light' | 'dark';

export function sanitizeColorMode(
  value: string | null | undefined,
): ColorMode | undefined {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return undefined;
}

export function nextColorMode(current: ColorMode): ColorMode {
  if (current === 'light') return 'dark';
  if (current === 'dark') return 'system';
  return 'light';
}

function detectColorMode(): ColorMode {
  if (typeof window === 'undefined') return 'system';
  const stored = sanitizeColorMode(readRoleItem(COLOR_MODE_STORAGE_NAME));
  if (stored) return stored;
  return 'system';
}

function resolveSystemColorMode(): ResolvedColorMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function detectLocale(): Locale {
  return resolveEffectiveLocale();
}

function I18nInnerProvider({ children }: { children: ReactNode }) {
  const { t: i18nextTranslate } = useTranslation();
  const [locale, setLocaleState] = useState<Locale>(detectLocale);
  const [timeZone, setTimeZoneState] = useState('UTC');
  const setLocale = useCallback(
    (nextLocale: Locale, options?: { persist?: boolean }) => {
      setLocaleState(nextLocale);
      // 仅在用户主动切换语言时持久化到 localStorage，保证空状态始终跟随浏览器首选语言
      if (options?.persist !== false) {
        persistLocaleValue(nextLocale);
      }
      void i18n.changeLanguage(nextLocale);
    },
    [],
  );
  const setTimeZone = useCallback((nextTimeZone: string) => {
    setTimeZoneState(nextTimeZone);
  }, []);
  const t = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      params ? i18nextTranslate(key, params) : i18nextTranslate(key),
    [i18nextTranslate],
  );
  const tx = useCallback(
    (enText: string, zhText: string) => (locale === 'zh-CN' ? zhText : enText),
    [locale],
  );
  // 同角色其他标签页切换语言后同步当前标签页
  useEffect(
    () =>
      subscribeRoleItem(LOCALE_STORAGE_NAME, () => {
        const stored = readStoredLocale();
        if (!stored) return;
        setLocaleState(stored);
        void i18n.changeLanguage(stored);
      }),
    [],
  );
  useEffect(() => {
    if (i18n.language !== locale) {
      void i18n.changeLanguage(locale);
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
    }
  }, [locale]);
  const value = useMemo(
    () => ({
      locale,
      setLocale,
      timeZone,
      setTimeZone,
      t,
      tx,
    }),
    [locale, setLocale, setTimeZone, t, timeZone, tx],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <I18nInnerProvider>{children}</I18nInnerProvider>
    </I18nextProvider>
  );
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used within I18nProvider');
  return value;
}

export type VisualThemeId = 'atelier-gallery';

export interface VisualThemePreset {
  id: VisualThemeId;
  nameKey: string;
  taglineKey: string;
  grammarKey: string;
  swatches: readonly [string, string, string, string];
  previewRadius: string;
  isDark: boolean;
}

export const VISUAL_THEME_STORAGE_KEY = 'album-cloud:visual-theme';

export const defaultVisualTheme: VisualThemeId = 'atelier-gallery';

// 仅保留当前素白画廊唯一主题
export const VISUAL_THEMES: readonly VisualThemePreset[] = [
  {
    id: 'atelier-gallery',
    nameKey: 'settings.theme.atelierGallery.name',
    taglineKey: 'settings.theme.atelierGallery.tagline',
    grammarKey: 'settings.theme.atelierGallery.grammar',
    swatches: ['#f8fafd', '#eff4fa', '#2563eb', '#0ea5e9'],
    previewRadius: '0.75rem',
    isDark: false,
  },
];

export function sanitizeVisualTheme(
  value: string | null | undefined,
): VisualThemeId | undefined {
  return value === 'atelier-gallery' ? 'atelier-gallery' : undefined;
}

function detectVisualTheme(): VisualThemeId {
  return defaultVisualTheme;
}

interface ThemeContextValue {
  theme: ThemeSettings;
  setTheme: (theme: ThemeSettings) => void;
  brandStoreName: string;
  setBrandStoreName: (storeName: string) => void;
  userThemeColors: UserThemeColors | null;
  setUserThemeColors: (next: Partial<UserThemeColors>) => void;
  resetUserThemeColors: () => void;
  shareTemplatePrefs: ShareTemplatePreferences;
  setShareTemplatePrefs: (next: Partial<ShareTemplatePreferences>) => void;
  resetShareTemplatePrefs: () => void;
  visualTheme: VisualThemeId;
  setVisualTheme: (visualTheme: VisualThemeId) => void;
  colorMode: ColorMode;
  resolvedColorMode: ResolvedColorMode;
  setColorMode: (mode: ColorMode) => void;
  cycleColorMode: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function sanitizeHexColor(
  value: string | undefined,
): string | undefined {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

// 按权重混合两个十六进制颜色（weight 为目标色占比 0~1）
export function mixHexColors(
  baseHex: string,
  targetHex: string,
  weight: number,
): string {
  const [r1, g1, b1] = hexToRgb(baseHex);
  const [r2, g2, b2] = hexToRgb(targetHex);
  const w = Math.min(1, Math.max(0, weight));
  return rgbToHex(
    r1 + (r2 - r1) * w,
    g1 + (g2 - g1) * w,
    b1 + (b2 - b1) * w,
  );
}

function linearizeChannel(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [bright, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

// 为填充色自动选择更高 WCAG 对比度的前景色
export function pickContrastForeground(bgHex: string): string {
  return contrastRatio(bgHex, DARK_SURFACE_BASE) >=
    contrastRatio(bgHex, LIGHT_SURFACE_BASE)
    ? DARK_SURFACE_BASE
    : LIGHT_SURFACE_BASE;
}

// 确保前景文字色在指定底色上至少达到目标对比度（默认 4.5:1）
function ensureMinContrast(
  fgHex: string,
  surfaceHex: string,
  targetHex: string,
  minRatio = 4.5,
): string {
  if (contrastRatio(fgHex, surfaceHex) >= minRatio) return fgHex;
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHexColors(fgHex, targetHex, step * 0.05);
    if (contrastRatio(candidate, surfaceHex) >= minRatio) return candidate;
  }
  return targetHex;
}

export function deriveCustomThemeTokens(
  colors: UserThemeColors,
  mode: ResolvedColorMode,
): Record<(typeof CUSTOM_THEME_CSS_VARS)[number], string> {
  const rawPrimary = sanitizeHexColor(colors.primaryColor) ?? DEFAULT_LIGHT_PRIMARY;
  const rawAccent = sanitizeHexColor(colors.accentColor) ?? DEFAULT_LIGHT_ACCENT;

  if (mode === 'dark') {
    const primary = ensureMinContrast(
      rawPrimary,
      DARK_SURFACE_ELEVATED,
      '#dce9f8',
      4.5,
    );
    const accentFg = ensureMinContrast(
      rawAccent,
      DARK_SURFACE_ELEVATED,
      '#e6eef7',
      4.5,
    );
    const accentBg = mixHexColors(DARK_SURFACE_ELEVATED, rawAccent, 0.24);
    const linkColor = ensureMinContrast(
      mixHexColors(primary, '#e6eef7', 0.25),
      DARK_SURFACE_BASE,
      '#e6eef7',
      4.5,
    );
    const primaryBorder = mixHexColors(primary, '#ffffff', 0.35);
    return {
      '--primary': primary,
      '--primary-foreground': pickContrastForeground(primary),
      '--ring': primary,
      '--ac-link-color': linkColor,
      '--ac-btn-primary-border': primaryBorder,
      '--accent': accentBg,
      '--accent-foreground': accentFg,
      '--ac-badge-accent-bg': accentBg,
      '--ac-badge-accent-fg': accentFg,
      '--ac-badge-accent-border': mixHexColors(primary, DARK_SURFACE_ELEVATED, 0.45),
      '--ac-color-primary': primary,
      '--ac-color-accent': rawAccent,
      '--ac-color-brand': primary,
      '--ac-color-brand-text': accentFg,
    };
  }

  // 浅色模式下确保按钮/链接对比度安全且忠实还原用户选色
  const primary = rawPrimary;
  const primaryText = ensureMinContrast(
    rawPrimary,
    LIGHT_SURFACE_BASE,
    '#1b2a3a',
    4.5,
  );
  const accentBg = mixHexColors(LIGHT_SURFACE_BASE, rawAccent, 0.16);
  const accentFg = ensureMinContrast(
    rawAccent,
    accentBg,
    '#1b2a3a',
    4.5,
  );
  return {
    '--primary': primary,
    '--primary-foreground': pickContrastForeground(primary),
    '--ring': primaryText,
    '--ac-link-color': primaryText,
    '--ac-btn-primary-border': mixHexColors(primary, '#000000', 0.18),
    '--accent': accentBg,
    '--accent-foreground': accentFg,
    '--ac-badge-accent-bg': accentBg,
    '--ac-badge-accent-fg': accentFg,
    '--ac-badge-accent-border': mixHexColors(rawAccent, '#ffffff', 0.55),
    '--ac-color-primary': primary,
    '--ac-color-accent': rawAccent,
    '--ac-color-brand': primary,
    '--ac-color-brand-text': primaryText,
  };
}

function detectUserThemeColors(): UserThemeColors | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = readRoleItem(THEME_COLORS_STORAGE_NAME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserThemeColors>;
    const primaryColor = sanitizeHexColor(parsed.primaryColor);
    const accentColor = sanitizeHexColor(parsed.accentColor);
    if (!primaryColor && !accentColor) return null;
    return {
      primaryColor: primaryColor ?? DEFAULT_LIGHT_PRIMARY,
      accentColor: accentColor ?? DEFAULT_LIGHT_ACCENT,
    };
  } catch {
    return null;
  }
}

function sanitizeShareTemplatePrefs(
  input: Partial<ShareTemplatePreferences> | null | undefined,
): ShareTemplatePreferences {
  return {
    sharePosterTemplate: resolveSharePosterTemplateId(input?.sharePosterTemplate),
    storeQrTemplate: resolveStoreQrTemplateId(input?.storeQrTemplate),
  };
}

/** 读取当前角色已保存的模板偏好；未保存或解析失败返回 null。 */
function readStoredShareTemplatePrefs(): ShareTemplatePreferences | null {
  try {
    const raw = readRoleItem(SHARE_TEMPLATE_PREFS_STORAGE_NAME);
    if (!raw) return null;
    return sanitizeShareTemplatePrefs(JSON.parse(raw) as Partial<ShareTemplatePreferences>);
  } catch {
    return null;
  }
}

function detectShareTemplatePrefs(): ShareTemplatePreferences {
  return readStoredShareTemplatePrefs() ?? defaultShareTemplatePrefs;
}

export function sanitizePublicUrl(
  value: string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\/media\/[A-Za-z0-9/_-]+$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\/api\/v1\/admin\/media\/[A-Za-z0-9_-]+\/preview\/(?:thumbnail|medium|original)$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const protocol = new URL(trimmed).protocol;
    return protocol === 'http:' || protocol === 'https:' ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

/** 校验「联系店铺」动态外链协议（仅放行安全 HTTPS/HTTP、mailto: 与 tel:，拦截脚本伪协议）。 */
export function sanitizeContactHref(
  value: string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const protocol = new URL(trimmed).protocol;
    return protocol === 'http:' ||
      protocol === 'https:' ||
      protocol === 'mailto:' ||
      protocol === 'tel:'
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeSettings>(defaultTheme);
  const [brandStoreName, setBrandStoreName] = useState('');
  const [userThemeColors, setUserThemeColorsState] =
    useState<UserThemeColors | null>(detectUserThemeColors);
  const [shareTemplatePrefs, setShareTemplatePrefsState] =
    useState<ShareTemplatePreferences>(detectShareTemplatePrefs);
  const [visualTheme, setVisualThemeState] =
    useState<VisualThemeId>(detectVisualTheme);
  const [colorMode, setColorModeState] = useState<ColorMode>(detectColorMode);
  const [systemMode, setSystemMode] = useState<ResolvedColorMode>(
    resolveSystemColorMode,
  );

  const setUserThemeColors = useCallback((next: Partial<UserThemeColors>) => {
    setUserThemeColorsState((current) => {
      // 以存储中的最新值为基准合并，避免内存旧值覆盖其他标签页刚保存的颜色
      const base = detectUserThemeColors() ?? current;
      const merged: UserThemeColors = {
        primaryColor:
          sanitizeHexColor(next.primaryColor) ??
          base?.primaryColor ??
          DEFAULT_LIGHT_PRIMARY,
        accentColor:
          sanitizeHexColor(next.accentColor) ??
          base?.accentColor ??
          DEFAULT_LIGHT_ACCENT,
      };
      writeRoleItem(THEME_COLORS_STORAGE_NAME, JSON.stringify(merged));
      return merged;
    });
  }, []);

  const resetUserThemeColors = useCallback(() => {
    setUserThemeColorsState(null);
    removeRoleItem(THEME_COLORS_STORAGE_NAME);
  }, []);

  const setShareTemplatePrefs = useCallback(
    (next: Partial<ShareTemplatePreferences>) => {
      setShareTemplatePrefsState((current) => {
        // 以存储中的最新值为基准合并，存储不可用时回退到内存状态
        const merged = sanitizeShareTemplatePrefs({
          ...(readStoredShareTemplatePrefs() ?? current),
          ...next,
        });
        writeRoleItem(SHARE_TEMPLATE_PREFS_STORAGE_NAME, JSON.stringify(merged));
        return merged;
      });
    },
    [],
  );

  const resetShareTemplatePrefs = useCallback(() => {
    setShareTemplatePrefsState(defaultShareTemplatePrefs);
    removeRoleItem(SHARE_TEMPLATE_PREFS_STORAGE_NAME);
  }, []);

  // 同角色多标签页同步本地偏好（模板、主题色、外观模式），不响应另一角色的写入
  useEffect(() => {
    const unsubscribers = [
      subscribeRoleItem(SHARE_TEMPLATE_PREFS_STORAGE_NAME, () =>
        setShareTemplatePrefsState(detectShareTemplatePrefs()),
      ),
      subscribeRoleItem(THEME_COLORS_STORAGE_NAME, () =>
        setUserThemeColorsState(detectUserThemeColors()),
      ),
      subscribeRoleItem(COLOR_MODE_STORAGE_NAME, () =>
        setColorModeState(detectColorMode()),
      ),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, []);

  const resolvedColorMode: ResolvedColorMode =
    colorMode === 'system' ? systemMode : colorMode;

  const setColorMode = useCallback((mode: ColorMode) => {
    setColorModeState(mode);
    writeRoleItem(COLOR_MODE_STORAGE_NAME, mode);
  }, []);

  const cycleColorMode = useCallback(() => {
    setColorModeState((current) => {
      const next = nextColorMode(current);
      writeRoleItem(COLOR_MODE_STORAGE_NAME, next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () =>
      setSystemMode(mediaQuery.matches ? 'dark' : 'light');
    onChange();
    mediaQuery.addEventListener('change', onChange);
    return () => mediaQuery.removeEventListener('change', onChange);
  }, []);

  const setVisualTheme = useCallback((nextTheme: VisualThemeId) => {
    setVisualThemeState(sanitizeVisualTheme(nextTheme) ?? defaultVisualTheme);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.acTheme = defaultVisualTheme;
    root.dataset.colorMode = resolvedColorMode;
    root.classList.toggle('dark', resolvedColorMode === 'dark');
    root.style.colorScheme = resolvedColorMode;
    const themeColor =
      resolvedColorMode === 'dark' ? DARK_SURFACE_BASE : LIGHT_SURFACE_BASE;
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (meta) {
      meta.setAttribute('content', themeColor);
    }
  }, [resolvedColorMode, visualTheme]);

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    const serverPrimary = sanitizeHexColor(theme.primaryColor);
    const serverAccent = sanitizeHexColor(theme.accentColor);
    const effectiveColors =
      userThemeColors ??
      (serverPrimary || serverAccent
        ? {
            primaryColor: serverPrimary ?? DEFAULT_LIGHT_PRIMARY,
            accentColor: serverAccent ?? DEFAULT_LIGHT_ACCENT,
          }
        : null);
    if (effectiveColors) {
      const derived = deriveCustomThemeTokens(effectiveColors, resolvedColorMode);
      for (const key of CUSTOM_THEME_CSS_VARS) {
        rootStyle.setProperty(key, derived[key]);
      }
    } else {
      for (const key of CUSTOM_THEME_CSS_VARS) {
        rootStyle.removeProperty(key);
      }
    }
    if (theme.logoUrl) document.documentElement.dataset.logoUrl = theme.logoUrl;
    else delete document.documentElement.dataset.logoUrl;
  }, [resolvedColorMode, theme.accentColor, theme.logoUrl, theme.primaryColor, userThemeColors]);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      brandStoreName,
      setBrandStoreName,
      userThemeColors,
      setUserThemeColors,
      resetUserThemeColors,
      shareTemplatePrefs,
      setShareTemplatePrefs,
      resetShareTemplatePrefs,
      visualTheme,
      setVisualTheme,
      colorMode,
      resolvedColorMode,
      setColorMode,
      cycleColorMode,
    }),
    [
      brandStoreName,
      colorMode,
      cycleColorMode,
      resetShareTemplatePrefs,
      resetUserThemeColors,
      resolvedColorMode,
      setColorMode,
      setShareTemplatePrefs,
      setUserThemeColors,
      setVisualTheme,
      shareTemplatePrefs,
      theme,
      userThemeColors,
      visualTheme,
    ],
  );
  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used within ThemeProvider');
  return value;
}

interface FeatureFlagsContextValue {
  featureFlags: Required<FeatureFlags>;
  setFeatureFlags: (flags: FeatureFlags) => void;
}

const FeatureFlagsContext = createContext<FeatureFlagsContextValue | null>(
  null,
);

export function FeatureFlagsProvider({ children }: { children: ReactNode }) {
  const [featureFlags, setFeatureFlagsState] =
    useState<Required<FeatureFlags>>(defaultFeatureFlags);
  const setFeatureFlags = useCallback((flags: FeatureFlags) => {
    setFeatureFlagsState({
      ...defaultFeatureFlags,
      ...flags,
    });
  }, []);
  const value = useMemo(
    () => ({ featureFlags, setFeatureFlags }),
    [featureFlags, setFeatureFlags],
  );
  return (
    <FeatureFlagsContext.Provider value={value}>
      {children}
    </FeatureFlagsContext.Provider>
  );
}

export function useFeatureFlags(): FeatureFlagsContextValue {
  const value = useContext(FeatureFlagsContext);
  if (!value) {
    throw new Error('useFeatureFlags must be used within FeatureFlagsProvider');
  }
  return value;
}

export interface SellerSessionUser {
  id: string;
  email: string | null;
  phone: string | null;
  displayName: string;
  organizationId?: string;
  role?: 'owner' | 'admin' | 'editor' | 'sales';
}

interface SellerSessionContextValue {
  seller: SellerSessionUser | null;
  sellerLoading: boolean;
  sellerChecked: boolean;
  ensureSellerSession: () => Promise<SellerSessionUser | null>;
  refreshSeller: () => Promise<SellerSessionUser | null>;
  setAuthenticatedSeller: (user: SellerSessionUser | null) => void;
  clearSeller: () => void;
}

const SellerSessionContext = createContext<SellerSessionContextValue | null>(
  null,
);

function readCachedSeller(): SellerSessionUser | null {
  try {
    const raw = readRoleItem(SELLER_PROFILE_STORAGE_NAME, {
      role: 'admin',
      area: 'session',
    });
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SellerSessionUser;
    return parsed && typeof parsed.id === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

let inFlightSellerRefresh: Promise<void> | null = null;

/** 在活跃商家会话接近半衰期（12 小时）时静默续期，防止 7 天 Cookie 到期丢失登录态。 */
function scheduleSellerSessionRenew(): void {
  if (typeof window === 'undefined' || inFlightSellerRefresh) return;
  const lastRefreshedRaw = readRoleItem(SELLER_SESSION_REFRESH_NAME, {
    role: 'admin',
  });
  if (!shouldRefreshSellerSession(lastRefreshedRaw)) return;
  inFlightSellerRefresh = adminApiGateway
    .refreshSession()
    .then(() => {
      writeRoleItem(SELLER_SESSION_REFRESH_NAME, String(Date.now()), {
        role: 'admin',
      });
    })
    .catch(() => undefined)
    .finally(() => {
      inFlightSellerRefresh = null;
    });
}

export function SellerSessionProvider({ children }: { children: ReactNode }) {
  const [seller, setSeller] = useState<SellerSessionUser | null>(readCachedSeller);
  // 空状态默认访客/用户身份，不主动加载商家会话
  const [sellerLoading, setSellerLoading] = useState<boolean>(false);
  const [sellerChecked, setSellerChecked] = useState<boolean>(false);

  const persistSellerCache = useCallback((user: SellerSessionUser | null) => {
    const options = { role: 'admin', area: 'session' } as const;
    if (user) {
      writeRoleItem(SELLER_PROFILE_STORAGE_NAME, JSON.stringify(user), options);
    } else {
      removeRoleItem(SELLER_PROFILE_STORAGE_NAME, options);
    }
  }, []);

  const setAuthenticatedSeller = useCallback(
    (user: SellerSessionUser | null) => {
      setSeller(user);
      setSellerLoading(false);
      setSellerChecked(true);
      persistSellerCache(user);
    },
    [persistSellerCache],
  );

  const clearSeller = useCallback(() => {
    setSeller(null);
    setSellerLoading(false);
    setSellerChecked(true);
    persistSellerCache(null);
    removeRoleItem(SELLER_SESSION_REFRESH_NAME, { role: 'admin' });
  }, [persistSellerCache]);

  const refreshSeller = useCallback(async (): Promise<SellerSessionUser | null> => {
    setSellerLoading(true);
    try {
      const user = await adminApiGateway.getMe<SellerSessionUser>();
      setSeller(user);
      setSellerChecked(true);
      persistSellerCache(user);
      scheduleSellerSessionRenew();
      return user;
    } catch (error) {
      // 仅当服务端明确返回未登录或无权限时清空商家会话，避免瞬态网络波动丢失状态。
      if (error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
        clearSeller();
        return null;
      }
      setSellerChecked(true);
      return readCachedSeller();
    } finally {
      setSellerLoading(false);
    }
  }, [clearSeller, persistSellerCache]);

  const ensureSellerSession = useCallback(async (): Promise<SellerSessionUser | null> => {
    if (sellerChecked) return seller;
    return refreshSeller();
  }, [refreshSeller, seller, sellerChecked]);

  // 仅当当前标签页已有商家会话缓存时在初始化阶段校验一次 /admin/auth/me；空状态默认用户端不主动探活
  useEffect(() => {
    if (readCachedSeller()) {
      void refreshSeller();
    }
  }, [refreshSeller]);

  useEffect(() => {
    const onUnauthorized = () => {
      clearSeller();
    };
    window.addEventListener(API_UNAUTHORIZED_EVENT, onUnauthorized);
    return () =>
      window.removeEventListener(API_UNAUTHORIZED_EVENT, onUnauthorized);
  }, [clearSeller]);

  const value = useMemo(
    () => ({
      seller,
      sellerLoading,
      sellerChecked,
      ensureSellerSession,
      refreshSeller,
      setAuthenticatedSeller,
      clearSeller,
    }),
    [
      clearSeller,
      ensureSellerSession,
      refreshSeller,
      seller,
      sellerChecked,
      sellerLoading,
      setAuthenticatedSeller,
    ],
  );

  return (
    <SellerSessionContext.Provider value={value}>
      {children}
    </SellerSessionContext.Provider>
  );
}

const NOOP_SELLER_SESSION: SellerSessionContextValue = {
  seller: null,
  sellerLoading: false,
  sellerChecked: true,
  ensureSellerSession: async () => null,
  refreshSeller: async () => null,
  setAuthenticatedSeller: () => undefined,
  clearSeller: () => undefined,
};

export function useSellerSession(): SellerSessionContextValue {
  const value = useContext(SellerSessionContext);
  return value ?? NOOP_SELLER_SESSION;
}

export const STORE_SETTINGS_CHANGED_EVENT = 'album-cloud:store-settings-changed';

export interface StoreBootstrapSettings {
  storeName?: string;
  defaultCurrency?: string;
  locale?: Locale;
  timeZone?: string;
  logoUrl?: string | null;
  sharePosterTemplate?: SharePosterTemplateId | null;
  storeQrTemplate?: StoreQrTemplateId | null;
  sharePosterSubtitle?: LocalizedTextValue | null;
  sharePosterFooterText?: LocalizedTextValue | null;
  socialLinks?: SocialLinkItem[];
  featureFlags?: FeatureFlags;
  legalEntityName?: string | null;
  legalContactEmail?: string | null;
  legalContactAddress?: string | null;
  infraProviderName?: string | null;
  storageProviderName?: string | null;
  infraProviderPolicyUrl?: string | null;
  icpFilingNumber?: string | null;
  policeFilingNumber?: string | null;
}

export interface EditableLegalComplianceSettings {
  legalEntityName: string | null;
  legalContactEmail: string | null;
  legalContactAddress: string | null;
  infraProviderName: string | null;
  infraProviderPolicyUrl: string | null;
  icpFilingNumber: string | null;
  policeFilingNumber: string | null;
}

export interface LegalComplianceSettings extends EditableLegalComplianceSettings {
  storageProviderName: string | null;
}

export function normalizeEditableLegalCompliance(
  source: Partial<EditableLegalComplianceSettings>,
): EditableLegalComplianceSettings {
  return {
    legalEntityName: source.legalEntityName?.trim() || null,
    legalContactEmail: source.legalContactEmail?.trim() || null,
    legalContactAddress: source.legalContactAddress?.trim() || null,
    infraProviderName: source.infraProviderName?.trim() || null,
    infraProviderPolicyUrl: source.infraProviderPolicyUrl?.trim() || null,
    icpFilingNumber: source.icpFilingNumber?.trim() || null,
    policeFilingNumber: source.policeFilingNumber?.trim() || null,
  };
}

interface PublicSettingsContextValue {
  storeName: string;
  storeLogoUrl: string | null;
  storeSocialLinks: SocialLinkItem[];
  sharePosterSubtitle: LocalizedTextValue | null;
  sharePosterFooterText: LocalizedTextValue | null;
  legalCompliance: LegalComplianceSettings;
  publicSettingsLoaded: boolean;
  defaultCurrency: string;
  settingsError: string | null;
  ensurePublicSettings: (options?: { force?: boolean }) => void;
  applyBootstrapBranding: (nextName: string, nextLogoUrl: string | null, nextCurrency?: string) => void;
  applyPosterCopy: (
    nextSubtitle: LocalizedTextValue | null,
    nextFooterText: LocalizedTextValue | null,
  ) => void;
  setPublicCatalogEmpty: (empty: boolean) => void;
}

const PublicSettingsContext = createContext<PublicSettingsContextValue | null>(
  null,
);

export function PublicSettingsProvider({ children }: { children: ReactNode }) {
  const { setLocale, setTimeZone } = useI18n();
  const { setBrandStoreName, setTheme } = useTheme();
  const { setFeatureFlags } = useFeatureFlags();
  // 首帧不从 sessionStorage 盲读旧店名/Logo，防止空状态或切换组织时闪现残留品牌信息
  const [storeName, setStoreName] = useState('');
  const [storeLogoUrl, setStoreLogoUrl] = useState<string | null>(null);
  const [storeSocialLinks, setStoreSocialLinks] = useState<SocialLinkItem[]>([]);
  const [sharePosterSubtitle, setSharePosterSubtitle] =
    useState<LocalizedTextValue | null>(null);
  const [sharePosterFooterText, setSharePosterFooterText] =
    useState<LocalizedTextValue | null>(null);
  const [legalCompliance, setLegalCompliance] = useState<LegalComplianceSettings>({
    legalEntityName: null,
    legalContactEmail: null,
    legalContactAddress: null,
    infraProviderName: null,
    storageProviderName: null,
    infraProviderPolicyUrl: null,
    icpFilingNumber: null,
    policeFilingNumber: null,
  });
  const [publicSettingsLoaded, setPublicSettingsLoaded] = useState(false);
  const [publicCatalogEmpty, setPublicCatalogEmpty] = useState(false);
  const [defaultCurrency, setDefaultCurrency] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const loadedOrAttemptedRef = useRef(false);
  const inFlightControllerRef = useRef<AbortController | null>(null);

  const applyBootstrapBranding = useCallback(
    (nextName: string, nextLogoUrl: string | null, nextCurrency?: string) => {
      setStoreName(nextName);
      setStoreLogoUrl(nextLogoUrl);
      setBrandStoreName(nextName);
      if (nextCurrency && /^[A-Z]{3}$/.test(nextCurrency)) {
        setDefaultCurrency(nextCurrency);
      }
    },
    [setBrandStoreName],
  );

  const applyPosterCopy = useCallback(
    (
      nextSubtitle: LocalizedTextValue | null,
      nextFooterText: LocalizedTextValue | null,
    ) => {
      const normalize = (
        val: LocalizedTextValue | null,
        maxLen: number,
      ): LocalizedTextValue | null => {
        if (val == null) return null;
        if (typeof val === 'string') {
          const trimmed = val.trim().slice(0, maxLen);
          return trimmed.length > 0 ? trimmed : null;
        }
        const map = normalizeLocalizedTextMap(val, maxLen);
        return Object.keys(map).length > 0 ? map : null;
      };
      setSharePosterSubtitle(normalize(nextSubtitle, 120));
      setSharePosterFooterText(normalize(nextFooterText, 240));
    },
    [],
  );

  // 商家修改店铺配置或切换组织后失效公开配置缓存
  useEffect(() => {
    const invalidate = () => {
      loadedOrAttemptedRef.current = false;
    };
    const invalidateAndClearCache = () => {
      loadedOrAttemptedRef.current = false;
      applyBootstrapBranding('', null);
      applyPosterCopy(null, null);
      setStoreSocialLinks([]);
    };
    window.addEventListener(STORE_SETTINGS_CHANGED_EVENT, invalidate);
    window.addEventListener('album-cloud:organization-changed', invalidateAndClearCache);
    return () => {
      window.removeEventListener(STORE_SETTINGS_CHANGED_EVENT, invalidate);
      window.removeEventListener('album-cloud:organization-changed', invalidateAndClearCache);
    };
  }, [applyBootstrapBranding, applyPosterCopy]);

  useEffect(() => {
    return () => {
      if (inFlightControllerRef.current) {
        inFlightControllerRef.current.abort();
        inFlightControllerRef.current = null;
        loadedOrAttemptedRef.current = false;
      }
    };
  }, []);

  const ensurePublicSettings = useCallback((options?: { force?: boolean }) => {
    if (options?.force) {
      publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
      loadedOrAttemptedRef.current = false;
    }
    if (loadedOrAttemptedRef.current) return;
    loadedOrAttemptedRef.current = true;
    inFlightControllerRef.current?.abort();
    const controller = new AbortController();
    inFlightControllerRef.current = controller;

    void publicApiGateway
      .getSettings<StoreBootstrapSettings>({
        signal: controller.signal,
      })
      .then((settings) => {
        if (controller.signal.aborted) return;
        inFlightControllerRef.current = null;
        const safeLogo = sanitizePublicUrl(settings.logoUrl) ?? null;
        const nextName = settings.storeName?.trim() || '';
        applyBootstrapBranding(nextName, safeLogo, settings.defaultCurrency);
        applyPosterCopy(
          settings.sharePosterSubtitle ?? null,
          settings.sharePosterFooterText ?? null,
        );
        setLocale(resolveEffectiveLocale(settings.locale), { persist: false });
        setTimeZone(settings.timeZone ?? 'UTC');
        setTheme({
          primaryColor: defaultTheme.primaryColor,
          accentColor: defaultTheme.accentColor,
          logoUrl: safeLogo,
        });
        setFeatureFlags({
          ...defaultFeatureFlags,
          ...(settings.featureFlags ?? {}),
        });
        setStoreSocialLinks(
          Array.isArray(settings.socialLinks) ? settings.socialLinks : [],
        );
        const normalizedCompliance = normalizeEditableLegalCompliance(settings);
        setLegalCompliance({
          ...normalizedCompliance,
          storageProviderName: settings.storageProviderName?.trim() || null,
          infraProviderPolicyUrl: sanitizePublicUrl(normalizedCompliance.infraProviderPolicyUrl) ?? null,
        });
        setSettingsError(null);
        setPublicSettingsLoaded(true);
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError')
        ) {
          // 仅当当前控制器仍是活跃请求时复位标记，防止旧 StrictMode 异步 catch 误伤新挂载状态
          if (inFlightControllerRef.current === controller) {
            inFlightControllerRef.current = null;
            loadedOrAttemptedRef.current = false;
          }
          return;
        }
        inFlightControllerRef.current = null;
        setSettingsError(
          reason instanceof Error
            ? reason.message
            : i18n.t('store.unavailable'),
        );
        setPublicSettingsLoaded(true);
      });
  }, [
    applyBootstrapBranding,
    applyPosterCopy,
    setFeatureFlags,
    setLocale,
    setTheme,
    setTimeZone,
  ]);

  const value = useMemo(
    () => ({
      storeName: publicCatalogEmpty ? '' : storeName,
      storeLogoUrl: publicCatalogEmpty ? null : storeLogoUrl,
      storeSocialLinks: publicCatalogEmpty ? [] : storeSocialLinks,
      sharePosterSubtitle: publicCatalogEmpty ? '' : sharePosterSubtitle,
      sharePosterFooterText: publicCatalogEmpty ? '' : sharePosterFooterText,
      legalCompliance,
      publicSettingsLoaded,
      defaultCurrency,
      settingsError,
      ensurePublicSettings,
      applyBootstrapBranding,
      applyPosterCopy,
      setPublicCatalogEmpty,
    }),
    [
      applyBootstrapBranding,
      applyPosterCopy,
      defaultCurrency,
      ensurePublicSettings,
      legalCompliance,
      publicCatalogEmpty,
      publicSettingsLoaded,
      settingsError,
      sharePosterFooterText,
      sharePosterSubtitle,
      storeLogoUrl,
      storeName,
      storeSocialLinks,
    ],
  );

  return (
    <PublicSettingsContext.Provider value={value}>
      {children}
    </PublicSettingsContext.Provider>
  );
}

export function usePublicSettings(): PublicSettingsContextValue {
  const value = useContext(PublicSettingsContext);
  if (!value) {
    throw new Error(
      'usePublicSettings must be used within PublicSettingsProvider',
    );
  }
  return value;
}

export function LanguageSwitcher() {
  const { locale, setLocale, t } = useI18n();
  return (
    <label className="ac-language-switcher">
      <span>{t('common.language')}</span>
      <Select
        aria-label={t('common.language')}
        className="w-28"
        value={locale}
        onChange={(event) => {
          const nextLocale = event.target.value as Locale;
          const url = new URL(window.location.href);
          if (url.searchParams.has('lang')) {
            url.searchParams.set('lang', nextLocale);
            window.history.replaceState(null, '', url);
          }
          setLocale(nextLocale);
        }}
      >
        <option value="zh-CN">{t('common.localeZh')}</option>
        <option value="en-US">{t('common.localeEn')}</option>
      </Select>
    </label>
  );
}

// 顶部状态栏两态语言切换图标按钮（中 / EN）
export function LanguageToggleLogo({ className = '' }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const nextLocale: Locale = isZh ? 'en-US' : 'zh-CN';
  return (
    <button
      aria-label={t('common.switchToEn')}
      className={`inline-flex h-[2.125rem] min-h-[2.125rem] min-w-[2.125rem] shrink-0 items-center justify-center gap-1 rounded-[var(--ac-btn-radius)] border [border-color:var(--ac-btn-border)] [background:var(--ac-btn-surface)] [box-shadow:var(--ac-btn-shadow)] px-2 text-xs font-medium text-foreground transition-colors ${className}`}
      data-locale-state={locale}
      data-slot="top-icon-button"
      title={t('common.langToggleTitle')}
      type="button"
      onClick={() => {
        const url = new URL(window.location.href);
        if (url.searchParams.has('lang')) {
          url.searchParams.set('lang', nextLocale);
          window.history.replaceState(null, '', url);
        }
        setLocale(nextLocale);
      }}
    >
      <Languages aria-hidden="true" className="size-3.5 text-muted-foreground" strokeWidth={2} />
      <span className="leading-none">{t('common.langToggleShort')}</span>
    </button>
  );
}

// 顶部状态栏三态深浅模式切换图标按钮（浅色 / 深色 / 跟随系统）
export function ColorModeToggleLogo({ className = '' }: { className?: string }) {
  const { t } = useI18n();
  const { colorMode, cycleColorMode } = useTheme();
  const label =
    colorMode === 'light'
      ? t('common.colorModeLight')
      : colorMode === 'dark'
        ? t('common.colorModeDark')
        : t('common.colorModeSystem');
  const Icon =
    colorMode === 'light' ? Sun : colorMode === 'dark' ? Moon : Monitor;
  return (
    <button
      aria-label={label}
      className={`inline-flex size-[2.125rem] min-h-[2.125rem] min-w-[2.125rem] shrink-0 items-center justify-center rounded-[var(--ac-btn-radius)] border [border-color:var(--ac-btn-border)] [background:var(--ac-btn-surface)] [box-shadow:var(--ac-btn-shadow)] p-0 text-foreground transition-colors ${className}`}
      data-color-mode-state={colorMode}
      data-slot="top-icon-button"
      title={label}
      type="button"
      onClick={cycleColorMode}
    >
      <Icon aria-hidden="true" className="size-4" strokeWidth={2} />
    </button>
  );
}
