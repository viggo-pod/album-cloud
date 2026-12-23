import { z } from 'zod';

// 支持的国内外社交平台常量（供前后端通过 @album-cloud/contracts 共享）
export const SOCIAL_PLATFORMS = [
  'WeChat',
  'WeCom',
  'Douyin',
  'Kuaishou',
  'Xiaohongshu',
  'QQ',
  'DingTalk',
  'Feishu',
  'WhatsApp',
  'TikTok',
  'Instagram',
  'Facebook',
  'X',
  'YouTube',
  'Discord',
  'Pinterest',
  'LINE',
  'Phone',
  'Email',
  'Website',
] as const satisfies readonly [string, ...string[]];

export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export interface SocialLinkItem {
  platform: SocialPlatform | string;
  handleOrUrl: string;
}

export type ResolvedSocialContactAction =
  | { mode: 'url'; url: string; copyValue?: undefined }
  | { mode: 'copy'; url: null; copyValue: string };

/** 校验社媒账号标识、电话/邮箱或安全 HTTP(S) 外链，拦截脚本伪协议与凭据注入。 */
export function isSafeSocialHandleOrUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:')
  ) {
    return false;
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }
  return /^[a-zA-Z0-9@._\-+/: ]{2,120}$/.test(trimmed);
}

// 16 平台 Handle -> DeepLink 构造器；无稳定公开深链的平台（微信/抖音等）回退为复制账号
const HANDLE_PATTERN = /^@?[A-Za-z0-9._-]{2,64}$/;
const SOCIAL_DEEP_LINK_BUILDERS: Partial<
  Record<string, (handle: string) => string>
> = {
  Instagram: (h) => `https://www.instagram.com/${h}`,
  TikTok: (h) => `https://www.tiktok.com/@${h}`,
  Facebook: (h) => `https://www.facebook.com/${h}`,
  X: (h) => `https://x.com/${h}`,
  YouTube: (h) => `https://www.youtube.com/@${h}`,
  Pinterest: (h) => `https://www.pinterest.com/${h}`,
  LINE: (h) => `https://line.me/ti/p/~${h}`,
};

/** 根据平台与账号标识构造 DeepLink；无法构造时返回 null。 */
export function buildSocialDeepLink(
  platform: string,
  handleOrUrl: string,
): string | null {
  const builder = SOCIAL_DEEP_LINK_BUILDERS[platform];
  const trimmed = handleOrUrl.trim();
  if (!builder || !HANDLE_PATTERN.test(trimmed)) return null;
  return builder(trimmed.replace(/^@/, ''));
}

/** 根据联系渠道类型将配置值解析为可安全跳转的协议 URL 或可复制账号标识。 */
export function resolveSocialContactAction(
  item: SocialLinkItem,
  whatsappPrefillText?: string,
): ResolvedSocialContactAction | null {
  const trimmed = item.handleOrUrl.trim();
  if (!isSafeSocialHandleOrUrl(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    if (item.platform === 'WhatsApp' && whatsappPrefillText) {
      try {
        const parsed = new URL(trimmed);
        if (!parsed.searchParams.has('text')) {
          parsed.searchParams.set('text', whatsappPrefillText);
        }
        return { mode: 'url', url: parsed.toString() };
      } catch {
        return { mode: 'url', url: trimmed };
      }
    }
    return { mode: 'url', url: trimmed };
  }
  if (item.platform === 'WhatsApp') {
    const digits = trimmed.replace(/[^0-9]/g, '');
    if (digits.length >= 6) {
      const query = whatsappPrefillText
        ? `?text=${encodeURIComponent(whatsappPrefillText)}`
        : '';
      return { mode: 'url', url: `https://wa.me/${digits}${query}` };
    }
  }
  if (item.platform === 'Phone') {
    const phone = trimmed.replace(/[^0-9+]/g, '');
    if (phone.length >= 3) {
      return { mode: 'url', url: `tel:${phone}` };
    }
  }
  if (item.platform === 'Email') {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return { mode: 'url', url: `mailto:${trimmed}` };
    }
  }
  const deepLink = buildSocialDeepLink(String(item.platform), trimmed);
  if (deepLink) return { mode: 'url', url: deepLink };
  return { mode: 'copy', url: null, copyValue: trimmed };
}

export const socialLinkItemSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  handleOrUrl: z.string().trim().min(1).max(200).refine(isSafeSocialHandleOrUrl),
});

export const socialLinksSchema = z.array(socialLinkItemSchema).max(24);
