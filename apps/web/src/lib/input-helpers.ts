import {
  isSafeSocialHandleOrUrl,
  SOCIAL_PLATFORMS,
  type SocialPlatform,
} from '@album-cloud/contracts';

export interface EnterKeyEventLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}

/** 判断回车按键是否为可执行的提交键（屏蔽输入法组词态并兼容 Safari keyCode 229）。 */
export function isExecutableEnterKey(event: EnterKeyEventLike): boolean {
  if (event.key !== 'Enter') return false;
  if (
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.keyCode === 229
  ) {
    return false;
  }
  return true;
}

/** 规范化社媒或电话联系方式：仅当纯号码文本含分隔空格时折叠空白，保留普通账号或 URL 原貌。 */
export function normalizeSocialHandleInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[\d\s+-]+$/.test(trimmed) && /\d/.test(trimmed)) {
    return trimmed.replace(/\s+/g, '');
  }
  return trimmed;
}

export type SocialHandleValidationResult =
  | { valid: true; value: string }
  | { valid: false; reason: 'empty' | 'invalid' };

/** 依据共享契约规则校验社媒账号或安全 HTTP(S) 外链。 */
export function validateSocialHandleCandidate(
  raw: string,
): SocialHandleValidationResult {
  const normalized = normalizeSocialHandleInput(raw);
  if (!normalized) {
    return { valid: false, reason: 'empty' };
  }
  if (!isSafeSocialHandleOrUrl(normalized)) {
    return { valid: false, reason: 'invalid' };
  }
  return { valid: true, value: normalized };
}

const HOST_PLATFORM_HINTS: Array<[RegExp, SocialPlatform]> = [
  [/(^|\.)wa\.me$|(^|\.)whatsapp\.com$/, 'WhatsApp'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$/, 'Facebook'],
  [/(^|\.)x\.com$|(^|\.)twitter\.com$/, 'X'],
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
  [/(^|\.)discord\.(gg|com)$/, 'Discord'],
  [/(^|\.)pinterest\.com$/, 'Pinterest'],
  [/(^|\.)line\.me$/, 'LINE'],
  [/(^|\.)douyin\.com$/, 'Douyin'],
  [/(^|\.)kuaishou\.com$/, 'Kuaishou'],
  [/(^|\.)xiaohongshu\.com$|(^|\.)xhslink\.com$/, 'Xiaohongshu'],
];

/** 按输入格式自动识别社媒平台：邮箱/链接域名/纯号码（WhatsApp）；其余账号回退为 WeChat（仅复制）。 */
export function detectSocialPlatform(value: string): SocialPlatform {
  const trimmed = value.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return 'Email';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const host = new URL(trimmed).hostname.toLowerCase();
      const hit = HOST_PLATFORM_HINTS.find(([pattern]) => pattern.test(host));
      return hit ? hit[1] : 'Website';
    } catch {
      return 'Website';
    }
  }
  if (/^\+?[\d\s-]{6,}$/.test(trimmed)) return 'WhatsApp';
  return 'WeChat';
}

/** 校验平台名是否在共享契约白名单中。 */
export function isKnownSocialPlatform(value: string): value is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(value);
}

export type OnboardingSubmitResult =
  | { ok: true; displayName: string; contact?: string }
  | { ok: false; reason: 'invalid_contact' };

/** 校验引导抽屉显式保存入参，阻断非法联系方式导致整单静默失败。 */
export function resolveOnboardingSubmitState(input: {
  displayName: string;
  contact: string;
}): OnboardingSubmitResult {
  const displayName = input.displayName.trim();
  const trimmedContact = input.contact.trim();
  if (!trimmedContact) {
    return { ok: true, displayName };
  }
  const checked = validateSocialHandleCandidate(trimmedContact);
  if (!checked.valid) {
    return { ok: false, reason: 'invalid_contact' };
  }
  return { ok: true, displayName, contact: checked.value };
}

/** 构造抽屉关闭时的安全同步载荷：若可选联系方式非法则自动忽略，确保昵称仍能成功落库。 */
export function buildSafeOnboardingSyncPayload(input: {
  displayName: string;
  contact?: string;
  platform?: SocialPlatform;
}): {
  displayName: string;
  socialLinks?: Array<{ platform: SocialPlatform; handleOrUrl: string }>;
} {
  const displayName = input.displayName.trim();
  if (!input.contact?.trim()) {
    return { displayName };
  }
  const checked = validateSocialHandleCandidate(input.contact);
  if (!checked.valid) {
    return { displayName };
  }
  return {
    displayName,
    socialLinks: [
      {
        platform: input.platform ?? detectSocialPlatform(checked.value),
        handleOrUrl: checked.value,
      },
    ],
  };
}

/** 校验商品批量调价数值（百分比支持小数，固定金额模式下限制为最小货币单位整数）。 */
export function isValidPriceBatchAdjustment(
  mode: 'percent' | 'amount',
  rawValue: string,
): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed) return false;
  const numericValue = Number(trimmed);
  if (!Number.isFinite(numericValue)) return false;
  if (mode === 'percent') {
    return numericValue >= -100 && numericValue <= 1_000;
  }
  return Number.isInteger(numericValue) && Math.abs(numericValue) <= 1_000_000_000;
}

// 商家会话续期时间戳键名（经 role-storage 拼接为 ac:admin:session-refreshed-at）
export const SELLER_SESSION_REFRESH_NAME = 'session-refreshed-at';
export const SELLER_SESSION_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** 判断是否需要对活跃商家会话发起节流续期（距上次签发或续期超过 12 小时）。 */
export function shouldRefreshSellerSession(
  lastRefreshedAtRaw: string | null | undefined,
  now = Date.now(),
  intervalMs = SELLER_SESSION_REFRESH_INTERVAL_MS,
): boolean {
  if (!lastRefreshedAtRaw) return true;
  const parsed = Number(lastRefreshedAtRaw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > now + 60_000) {
    return true;
  }
  return now - parsed >= intervalMs;
}
