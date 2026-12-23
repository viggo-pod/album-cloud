import { describe, expect, it } from 'vitest';

import {
  API_MANIFEST,
  apiPaths,
  albumVisibilitySchema,
  apiErrorSchema,
  appPaths,
  arrivalNotifyModeSchema,
  featureFlagsSchema,
  localeSchema,
  newArrivalConfigSchema,
  themeSettingsSchema,
} from './index.js';

describe('shared v2 cloud album schemas', () => {
  it('supports v2 album visibility including hidden', () => {
    expect(albumVisibilitySchema.parse('public')).toBe('public');
    expect(albumVisibilitySchema.parse('private')).toBe('private');
    expect(albumVisibilitySchema.parse('hidden')).toBe('hidden');
    expect(albumVisibilitySchema.safeParse('password_later').success).toBe(
      false,
    );
  });

  it('keeps locale, v2 feature flags, and theme inputs bounded', () => {
    expect(localeSchema.parse('zh-CN')).toBe('zh-CN');
    expect(featureFlagsSchema.parse({ downloads: true })).toEqual({
      downloads: true,
    });
    expect(
      featureFlagsSchema.safeParse({ comments: true, stripePayment: true })
        .success,
    ).toBe(false);
    expect(
      themeSettingsSchema.parse({
        primaryColor: '#1f2937',
        accentColor: '#0f766e',
      }),
    ).toEqual({ primaryColor: '#1f2937', accentColor: '#0f766e' });
    expect(() => themeSettingsSchema.parse({ primaryColor: 'red' })).toThrow();
    expect(arrivalNotifyModeSchema.parse('silent')).toBe('silent');
    expect(newArrivalConfigSchema.parse({})).toEqual({
      enabled: true,
      windowSeconds: 600,
      dailyCapPerVisitor: 3,
    });
    expect(() =>
      newArrivalConfigSchema.parse({ windowSeconds: 60 }),
    ).toThrow();
    expect(() =>
      newArrivalConfigSchema.parse({ windowSeconds: 1_801 }),
    ).toThrow();
  });
});

describe('apiErrorSchema', () => {
  it('accepts the shared API error format', () => {
    expect(
      apiErrorSchema.parse({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          requestId: 'request-1',
        },
      }),
    ).toBeDefined();
  });
});

describe('API_MANIFEST and v2 route hygiene', () => {
  it('excludes all legacy v1 e-commerce, social, and image-search endpoints from API_MANIFEST', () => {
    const forbiddenPathPatterns = [
      '/products',
      '/orders',
      '/coupons',
      '/leads',
      '/comments',
      '/reactions',
      '/interests',
      '/favorites',
      '/pricing',
      '/price-changes',
      '/catalog-imports',
      '/catalog-sync-jobs',
      '/social/',
      '/webhooks/stripe',
      '/media/similar',
      '/media/folders',
      '/media/tags',
      '/media/auto-link',
      '/admin/auth/logout',
      '/admin/auth/change-password',
    ];
    for (const ep of API_MANIFEST) {
      for (const pattern of forbiddenPathPatterns) {
        expect(ep.path).not.toContain(pattern);
      }
    }
    expect(API_MANIFEST.some((ep) => ep.id === 'admin.albums.draft')).toBe(
      true,
    );
    expect(API_MANIFEST.some((ep) => ep.id === 'public.push.put')).toBe(true);
    expect(apiPaths.admin.albumAction('a-1', 'draft')).toBe(
      '/api/v1/admin/albums/a-1/draft',
    );
    expect(appPaths.folder('Fold01')).toBe('/folders/Fold01');
    expect(appPaths.photo('Alb01', 'media-1')).toBe(
      '/albums/Alb01/photo/media-1',
    );
    expect(appPaths.history()).toBe('/history');
  });
});
