import { describe, expect, it } from 'vitest';

import {
  buildSafeOnboardingSyncPayload,
  detectSocialPlatform,
  isExecutableEnterKey,
  isValidPriceBatchAdjustment,
  normalizeSocialHandleInput,
  resolveOnboardingSubmitState,
  SELLER_SESSION_REFRESH_INTERVAL_MS,
  shouldRefreshSellerSession,
  validateSocialHandleCandidate,
} from './input-helpers.js';

describe('input-helpers (A7 validation & IME guards)', () => {
  it('blocks Enter submission while IME composition is active (including Safari keyCode 229)', () => {
    expect(isExecutableEnterKey({ key: 'Enter' })).toBe(true);
    expect(isExecutableEnterKey({ key: 'Enter', isComposing: true })).toBe(false);
    expect(
      isExecutableEnterKey({ key: 'Enter', nativeEvent: { isComposing: true } }),
    ).toBe(false);
    expect(isExecutableEnterKey({ key: 'Enter', keyCode: 229 })).toBe(false);
    expect(isExecutableEnterKey({ key: 'Escape' })).toBe(false);
  });

  it('normalizes phone spacing and enforces contract validation on social handles', () => {
    expect(normalizeSocialHandleInput('  +61 400 123 456  ')).toBe('+61400123456');
    expect(validateSocialHandleCandidate('+61 400 123 456')).toEqual({
      valid: true,
      value: '+61400123456',
    });
    expect(validateSocialHandleCandidate('https://x.com/store')).toEqual({
      valid: true,
      value: 'https://x.com/store',
    });
    expect(validateSocialHandleCandidate('   ')).toEqual({
      valid: false,
      reason: 'empty',
    });
    expect(validateSocialHandleCandidate('javascript:alert(1)')).toEqual({
      valid: false,
      reason: 'invalid',
    });
    expect(validateSocialHandleCandidate('a')).toEqual({
      valid: false,
      reason: 'invalid',
    });
  });

  it('rejects invalid explicit onboarding contact and preserves displayName when dismissing', () => {
    expect(
      resolveOnboardingSubmitState({
        displayName: 'Alice',
        contact: 'javascript:bad',
      }),
    ).toEqual({ ok: false, reason: 'invalid_contact' });

    expect(
      resolveOnboardingSubmitState({
        displayName: 'Alice',
        contact: '+61 400 123 456',
      }),
    ).toEqual({
      ok: true,
      displayName: 'Alice',
      contact: '+61400123456',
    });

    // 关闭抽屉兜底同步时，非法可选联系方式不得拖累昵称保存
    expect(
      buildSafeOnboardingSyncPayload({
        displayName: 'Alice',
        contact: 'a',
      }),
    ).toEqual({ displayName: 'Alice' });
  });

  it('auto-detects social platform from contact format', () => {
    expect(detectSocialPlatform('a@b.com')).toBe('Email');
    expect(detectSocialPlatform('+61 400 123 456')).toBe('WhatsApp');
    expect(detectSocialPlatform('https://shop.example.com')).toBe('Website');
    expect(detectSocialPlatform('wx_shop01')).toBe('WeChat');
    expect(
      buildSafeOnboardingSyncPayload({ displayName: 'A', contact: 'a@b.com' })
        .socialLinks?.[0]?.platform,
    ).toBe('Email');
  });

  it('validates batch price adjustment modes (integer minor units vs decimal percent)', () => {
    expect(isValidPriceBatchAdjustment('percent', '12.5')).toBe(true);
    expect(isValidPriceBatchAdjustment('percent', '-100')).toBe(true);
    expect(isValidPriceBatchAdjustment('percent', '-101')).toBe(false);
    expect(isValidPriceBatchAdjustment('amount', '500')).toBe(true);
    expect(isValidPriceBatchAdjustment('amount', '10.5')).toBe(false);
    expect(isValidPriceBatchAdjustment('amount', '   ')).toBe(false);
  });

  it('throttles background seller session refresh to 12h windows', () => {
    const now = 1_700_000_000_000;
    expect(shouldRefreshSellerSession(null, now)).toBe(true);
    expect(shouldRefreshSellerSession('bad', now)).toBe(true);
    expect(shouldRefreshSellerSession(String(now - 60_000), now)).toBe(false);
    expect(
      shouldRefreshSellerSession(
        String(now - SELLER_SESSION_REFRESH_INTERVAL_MS),
        now,
      ),
    ).toBe(true);
  });
});
