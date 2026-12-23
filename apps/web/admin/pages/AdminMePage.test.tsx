import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { FeatureFlagsProvider, I18nProvider, PublicSettingsProvider, ThemeProvider } from '@/design-system.js';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog.js';
import {
  AdminMePage,
  computeStoragePercent,
  formatShortMerchantId,
  normalizeWatermarkDraft,
} from './AdminMePage.js';
import {
  AdminAllPhotosPage,
  mapAllMediaToCloudPhotos,
} from './AdminAllPhotosPage.js';
import { AdminRecycleBinPage } from './AdminRecycleBinPage.js';

describe('AdminMePage & subpages (V2-S4-03)', () => {
  it('computes storage percentage safely with clamping', () => {
    expect(computeStoragePercent(0, 1000)).toBe(0);
    expect(computeStoragePercent(250, 1000)).toBe(25);
    expect(computeStoragePercent(1500, 1000)).toBe(100);
    expect(computeStoragePercent(100, 0)).toBe(0);
    expect(computeStoragePercent(-50, 1000)).toBe(0);
  });

  it('formats short merchant IDs consistently', () => {
    expect(
      formatShortMerchantId('12345678-90ab-cdef-1234-567890abcdef'),
    ).toBe('12345678');
    expect(formatShortMerchantId('')).toBe('—');
    expect(formatShortMerchantId(null)).toBe('—');
  });

  it('normalizes watermark config draft bounds and position fallback', () => {
    expect(
      normalizeWatermarkDraft({
        text: '  Studio  ',
        position: 'center',
        opacity: 2,
        fontSize: 120,
      }),
    ).toEqual({
      text: 'Studio',
      position: 'center',
      opacity: 1,
      fontSize: 96,
    });

    expect(
      normalizeWatermarkDraft({
        text: '',
        position: 'invalid-pos' as never,
        opacity: 0.01,
        fontSize: 4,
      }),
    ).toEqual({
      text: '',
      position: 'bottom-right',
      opacity: 0.05,
      fontSize: 10,
    });
  });

  it('maps only ready media items into CloudPhotoGrid tiles', () => {
    const mapped = mapAllMediaToCloudPhotos([
      {
        id: 'm1',
        originalName: 'photo.jpg',
        kind: 'image',
        mimeType: 'image/jpeg',
        byteSize: 1024,
        processingStatus: 'ready',
        createdAt: '2026-12-19T00:00:00Z',
        urls: { thumbnail: '/media/m1/thumbnail' },
      },
      {
        id: 'm2',
        originalName: 'clip.mp4',
        kind: 'video',
        mimeType: 'video/mp4',
        byteSize: 2048,
        processingStatus: 'ready',
        createdAt: '2026-12-19T00:00:00Z',
      },
      {
        id: 'm3',
        originalName: 'pending.jpg',
        kind: 'image',
        mimeType: 'image/jpeg',
        byteSize: 512,
        processingStatus: 'processing',
        createdAt: '2026-12-19T00:00:00Z',
      },
    ]);

    expect(mapped).toHaveLength(2);
    expect(mapped[0]).toMatchObject({
      id: 'm1',
      thumbUrl: '/media/m1/thumbnail',
      mediaKind: 'image',
    });
    expect(mapped[1]).toMatchObject({
      id: 'm2',
      mediaKind: 'video',
    });
  });

  it('renders AdminMePage, AdminAllPhotosPage, and AdminRecycleBinPage cleanly without forbidden controls', () => {
    const meHtml = renderToStaticMarkup(
      <MemoryRouter>
        <I18nProvider><ThemeProvider><FeatureFlagsProvider><PublicSettingsProvider>
          <AdminMePage />
        </PublicSettingsProvider></FeatureFlagsProvider></ThemeProvider></I18nProvider>
      </MemoryRouter>,
    );
    expect(meHtml.length).toBeGreaterThan(0);
    expect(meHtml).not.toContain('VIP');
    expect(meHtml).not.toContain('退出登录');
    expect(meHtml).not.toContain('修改密码');
    expect(meHtml).not.toContain('注销账号');

    const photosHtml = renderToStaticMarkup(
      <MemoryRouter>
        <I18nProvider><ThemeProvider><FeatureFlagsProvider><PublicSettingsProvider>
          <ConfirmDialogProvider>
            <AdminAllPhotosPage />
          </ConfirmDialogProvider>
        </PublicSettingsProvider></FeatureFlagsProvider></ThemeProvider></I18nProvider>
      </MemoryRouter>,
    );
    expect(photosHtml).toContain('data-testid="admin-all-photos-page"');
    expect(photosHtml).toContain('data-testid="admin-all-photos-bottom-bar"');

    const recycleHtml = renderToStaticMarkup(
      <MemoryRouter>
        <I18nProvider><ThemeProvider><FeatureFlagsProvider><PublicSettingsProvider>
          <ConfirmDialogProvider>
            <AdminRecycleBinPage />
          </ConfirmDialogProvider>
        </PublicSettingsProvider></FeatureFlagsProvider></ThemeProvider></I18nProvider>
      </MemoryRouter>,
    );
    expect(recycleHtml.length).toBeGreaterThan(0);
  });
});
