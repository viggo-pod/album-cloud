import { describe, expect, it } from 'vitest';

import {
  VISUAL_THEMES,
  contrastRatio,
  defaultFeatureFlags,
  defaultTheme,
  defaultVisualTheme,
  deriveCustomThemeTokens,
  nextColorMode,
  normalizeEditableLegalCompliance,
  pickContrastForeground,
  sanitizeColorMode,
  sanitizeHexColor,
  sanitizePublicUrl,
  sanitizeVisualTheme,
} from './design-system.js';

describe('design system configuration', () => {
  it('accepts only six-digit hex colors at the theme boundary', () => {
    expect(sanitizeHexColor('#56779b')).toBe('#56779b');
    expect(sanitizeHexColor('red')).toBeUndefined();
    expect(sanitizeHexColor('#fff')).toBeUndefined();
  });

  it('keeps safe defaults for every supported feature', () => {
    expect(defaultFeatureFlags).toEqual({
      downloads: true,
    });
    expect(defaultTheme.primaryColor).toBe('#2563eb');
    expect(defaultTheme.accentColor).toBe('#0ea5e9');
  });

  it('accepts only HTTP(S) public URLs', () => {
    expect(sanitizePublicUrl('https://example.com/privacy')).toBe(
      'https://example.com/privacy',
    );
    expect(sanitizePublicUrl('/media/abc-123/medium')).toBe(
      '/media/abc-123/medium',
    );
    expect(sanitizePublicUrl('//evil.com/x.png')).toBeUndefined();
    expect(sanitizePublicUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizePublicUrl('data:text/html,test')).toBeUndefined();
  });

  it('keeps single atelier-gallery visual theme with valid sanitization', () => {
    expect(VISUAL_THEMES.map((item) => item.id)).toEqual([
      'atelier-gallery',
    ]);
    expect(defaultVisualTheme).toBe('atelier-gallery');
    expect(sanitizeVisualTheme('atelier-gallery')).toBe('atelier-gallery');
    expect(sanitizeVisualTheme('swiss-looksheet')).toBeUndefined();
    expect(sanitizeVisualTheme('unknown-theme')).toBeUndefined();
  });

  it('sanitizes and cycles light, dark, and system color modes', () => {
    expect(sanitizeColorMode('light')).toBe('light');
    expect(sanitizeColorMode('dark')).toBe('dark');
    expect(sanitizeColorMode('system')).toBe('system');
    expect(sanitizeColorMode('other')).toBeUndefined();
    expect(nextColorMode('light')).toBe('dark');
    expect(nextColorMode('dark')).toBe('system');
    expect(nextColorMode('system')).toBe('light');
  });

  it('derives accessible primary, link, and accent tokens in light and dark modes', () => {
    expect(pickContrastForeground('#112233')).toBe('#f8fafd');
    expect(pickContrastForeground('#e8f1fa')).toBe('#111720');

    const light = deriveCustomThemeTokens(
      { primaryColor: '#1f5e4b', accentColor: '#2d8a6e' },
      'light',
    );
    expect(light['--primary']).toBe('#1f5e4b');
    expect(light['--ac-color-primary']).toBe('#1f5e4b');
    expect(light['--ac-color-accent']).toBe('#2d8a6e');
    expect(contrastRatio(light['--primary'], light['--primary-foreground'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light['--ac-link-color'], '#f8fafd')).toBeGreaterThanOrEqual(4.5);

    const dark = deriveCustomThemeTokens(
      { primaryColor: '#122233', accentColor: '#224466' },
      'dark',
    );
    expect(contrastRatio(dark['--primary'], '#18202c')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark['--primary'], dark['--primary-foreground'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark['--ac-link-color'], '#111720')).toBeGreaterThanOrEqual(4.5);
  });

  it('normalizes editable legal compliance fields by trimming blanks to null', () => {
    expect(
      normalizeEditableLegalCompliance({
        legalEntityName: '  Acme Store  ',
        icpFilingNumber: '   ',
        policeFilingNumber: null,
      }),
    ).toEqual({
      legalEntityName: 'Acme Store',
      legalContactEmail: null,
      legalContactAddress: null,
      infraProviderName: null,
      infraProviderPolicyUrl: null,
      icpFilingNumber: null,
      policeFilingNumber: null,
    });
  });
});
