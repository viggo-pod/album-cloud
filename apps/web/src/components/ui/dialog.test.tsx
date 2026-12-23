import { describe, expect, it } from 'vitest';
import { calculateKeyboardOffset } from './dialog.js';

describe('dialog mobile keyboard adaptation', () => {
  it('returns 0 when window or visualViewport is missing', () => {
    expect(calculateKeyboardOffset(undefined)).toBe(0);
    expect(
      calculateKeyboardOffset({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: null,
      }),
    ).toBe(0);
  });

  it('returns 0 on desktop viewports (>= 768px) regardless of viewport height changes', () => {
    expect(
      calculateKeyboardOffset({
        innerWidth: 1024,
        innerHeight: 800,
        visualViewport: { height: 400 },
      }),
    ).toBe(0);
    expect(
      calculateKeyboardOffset({
        innerWidth: 768,
        innerHeight: 1024,
        visualViewport: { height: 600 },
      }),
    ).toBe(0);
  });

  it('returns 0 on mobile when height diff is within 100px threshold (normal browser bar)', () => {
    expect(
      calculateKeyboardOffset({
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { height: 800 }, // diff = 44px
      }),
    ).toBe(0);
  });

  it('calculates keyboard offset (keyboardHeight / 2) when virtual keyboard pops up on mobile', () => {
    // 手机端：全屏 844px，软键盘占 420px，剩余 424px
    // 向上偏移量等于键盘高度的一半：(844 - 424) / 2 = 210px
    const offset = calculateKeyboardOffset({
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: { height: 424 },
    });
    expect(offset).toBe(210);

    // 更小屏幕：iPhone SE 667px，键盘占 300px，剩余 367px -> offset = 150px
    const smallScreenOffset = calculateKeyboardOffset({
      innerWidth: 375,
      innerHeight: 667,
      visualViewport: { height: 367 },
    });
    expect(smallScreenOffset).toBe(150);
  });
});
