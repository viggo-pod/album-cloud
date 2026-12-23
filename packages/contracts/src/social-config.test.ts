import { describe, expect, it } from 'vitest';
import {
  isSafeSocialHandleOrUrl,
  resolveSocialContactAction,
  SOCIAL_PLATFORMS,
} from './social-config.js';

describe('social-config dynamic contact channels', () => {
  it('supports direct Phone, Email, and Website alongside social platforms', () => {
    expect(SOCIAL_PLATFORMS).toContain('Phone');
    expect(SOCIAL_PLATFORMS).toContain('Email');
    expect(SOCIAL_PLATFORMS).toContain('Website');
  });

  it('resolves tel, mailto, WhatsApp, HTTPS URLs, and copyable social handles', () => {
    expect(
      resolveSocialContactAction({ platform: 'Phone', handleOrUrl: '+61 400 123 456' }),
    ).toEqual({ mode: 'url', url: 'tel:+61400123456' });

    expect(
      resolveSocialContactAction({ platform: 'Email', handleOrUrl: 'sales@example.com' }),
    ).toEqual({ mode: 'url', url: 'mailto:sales@example.com' });

    expect(
      resolveSocialContactAction(
        { platform: 'WhatsApp', handleOrUrl: '+61 400 000 000' },
        'Product A',
      ),
    ).toEqual({
      mode: 'url',
      url: 'https://wa.me/61400000000?text=Product%20A',
    });

    expect(
      resolveSocialContactAction({
        platform: 'Website',
        handleOrUrl: 'https://store.example.com/contact',
      }),
    ).toEqual({
      mode: 'url',
      url: 'https://store.example.com/contact',
    });

    expect(
      resolveSocialContactAction({ platform: 'WeChat', handleOrUrl: 'store_wx_01' }),
    ).toEqual({
      mode: 'copy',
      url: null,
      copyValue: 'store_wx_01',
    });
  });

  it('excludes KakaoTalk and builds handle deep links', () => {
    expect(SOCIAL_PLATFORMS).not.toContain('KakaoTalk');
    expect(
      resolveSocialContactAction({ platform: 'Instagram', handleOrUrl: 'shop.ig' }),
    ).toEqual({ mode: 'url', url: 'https://www.instagram.com/shop.ig' });
    expect(
      resolveSocialContactAction({ platform: 'TikTok', handleOrUrl: '@shop' }),
    ).toEqual({ mode: 'url', url: 'https://www.tiktok.com/@shop' });
  });

  it('rejects javascript, data, and case-variant credential URLs, and handles uppercase HTTP(S)', () => {
    expect(isSafeSocialHandleOrUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeSocialHandleOrUrl('data:text/html,xss')).toBe(false);
    expect(isSafeSocialHandleOrUrl('HTTPS://user:pass@evil.com')).toBe(false);
    expect(isSafeSocialHandleOrUrl('HTTP://admin:secret@evil.com/path')).toBe(false);
    expect(
      resolveSocialContactAction({
        platform: 'Website',
        handleOrUrl: 'HTTPS://store.example.com/catalog',
      }),
    ).toEqual({
      mode: 'url',
      url: 'HTTPS://store.example.com/catalog',
    });
    expect(
      resolveSocialContactAction({
        platform: 'Website',
        handleOrUrl: 'javascript:alert(1)',
      }),
    ).toBeNull();
  });
});
