import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_ROUTES,
  VISITOR_FAVORITES_STORAGE_KEY,
  VISITOR_GRID_DENSITY_STORAGE_KEY,
  VISITOR_VIEW_HISTORY_STORAGE_KEY,
} from '@album-cloud/contracts';
import { TopBarHierarchyProvider } from '@/components/mobile-top-bar.js';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog.js';
import { PushPreferences } from '@/components/push-preferences.js';
import {
  FeatureFlagsProvider,
  I18nProvider,
  PublicSettingsProvider,
  ThemeProvider,
} from '@/design-system.js';
import {
  clearVisitorCachedOriginals,
  clearVisitorFavorites,
  clearVisitorViewHistory,
  isVisitorFavorite,
  isVisitorOriginalCached,
  readVisitorCachedOriginalIds,
  readVisitorFavorites,
  readVisitorGridDensity,
  readVisitorViewHistory,
  recordVisitorCachedOriginal,
  recordVisitorViewHistory,
  removeVisitorFavorite,
  removeVisitorViewHistoryItem,
  resolveInitialGridDensity,
  toggleVisitorFavorite,
  writeVisitorGridDensity,
} from '@/lib/visitor-cloud-storage.js';
import { VisitorMoreDrawer } from '../components/VisitorMoreDrawer.js';
import PublicAlbumCloudPage from './PublicAlbumCloudPage.js';
import PublicDirectoryPage from './PublicDirectoryPage.js';
import PublicFavoritesPage from './PublicFavoritesPage.js';
import PublicHistoryPage, { formatHistoryTimestamp } from './PublicHistoryPage.js';

function renderWithProviders(element: ReactNode, initialEntry = '/') {
  return renderToStaticMarkup(
    <I18nProvider>
      <ThemeProvider>
        <FeatureFlagsProvider>
          <PublicSettingsProvider>
            <MemoryRouter initialEntries={[initialEntry]}>
              <ConfirmDialogProvider>
                <TopBarHierarchyProvider>{element}</TopBarHierarchyProvider>
              </ConfirmDialogProvider>
            </MemoryRouter>
          </PublicSettingsProvider>
        </FeatureFlagsProvider>
      </ThemeProvider>
    </I18nProvider>,
  );
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    location: { search: '', pathname: '/', hash: '', origin: 'https://example.com' },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  };
  return store;
}

describe('visitor-cloud-storage helpers', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('persists and resolves small/medium grid density using canonical storage key', () => {
    const store = installMockLocalStorage();

    expect(readVisitorGridDensity()).toBeNull();
    expect(resolveInitialGridDensity('medium')).toBe('medium');
    expect(resolveInitialGridDensity('small')).toBe('small');

    writeVisitorGridDensity('medium');
    expect(store.get(VISITOR_GRID_DENSITY_STORAGE_KEY)).toBe('medium');
    expect(readVisitorGridDensity()).toBe('medium');
    expect(resolveInitialGridDensity('small')).toBe('medium');

    writeVisitorGridDensity('small');
    expect(readVisitorGridDensity()).toBe('small');
    expect(resolveInitialGridDensity('medium')).toBe('small');
  });

  it('toggles, deduplicates, removes, and clears local visitor favorites', () => {
    const store = installMockLocalStorage();
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';

    const add1 = toggleVisitorFavorite({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Spring Collection',
      thumbUrl: '/media/m1/thumbnail',
      mediaKind: 'image',
    });
    expect(add1.saved).toBe(true);
    expect(isVisitorFavorite(id1)).toBe(true);
    expect(store.get(VISITOR_FAVORITES_STORAGE_KEY)).toContain(id1);

    toggleVisitorFavorite({
      mediaId: id2,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Spring Collection',
      thumbUrl: '/media/m2/thumbnail',
      mediaKind: 'image',
    });
    expect(readVisitorFavorites().map((item) => item.mediaId)).toEqual([id2, id1]);

    const removeToggle = toggleVisitorFavorite({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Spring Collection',
      thumbUrl: '/media/m1/thumbnail',
      mediaKind: 'image',
    });
    expect(removeToggle.saved).toBe(false);
    expect(isVisitorFavorite(id1)).toBe(false);

    removeVisitorFavorite(id2);
    expect(readVisitorFavorites()).toEqual([]);

    toggleVisitorFavorite({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Spring Collection',
      thumbUrl: '/media/m1/thumbnail',
      mediaKind: 'image',
    });
    clearVisitorFavorites();
    expect(readVisitorFavorites()).toEqual([]);
  });

  it('records, checks, and clears browser cached originals in localStorage', () => {
    installMockLocalStorage();
    const id1 = '55555555-5555-4555-8555-555555555555';
    const id2 = '66666666-6666-4666-8666-666666666666';

    expect(readVisitorCachedOriginalIds().size).toBe(0);
    expect(isVisitorOriginalCached(id1)).toBe(false);

    recordVisitorCachedOriginal(id1);
    expect(isVisitorOriginalCached(id1)).toBe(true);
    expect(isVisitorOriginalCached(id2)).toBe(false);

    recordVisitorCachedOriginal(id2);
    expect(isVisitorOriginalCached(id1)).toBe(true);
    expect(isVisitorOriginalCached(id2)).toBe(true);

    clearVisitorCachedOriginals();
    expect(isVisitorOriginalCached(id1)).toBe(false);
    expect(readVisitorCachedOriginalIds().size).toBe(0);
  });

  it('records, deduplicates with refreshed timestamp, removes, and clears view history', () => {
    const store = installMockLocalStorage();
    const id1 = '33333333-3333-4333-8333-333333333333';
    const id2 = '44444444-4444-4444-8444-444444444444';

    recordVisitorViewHistory({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03 Dec',
      thumbUrl: '/media/h1/thumbnail',
      mediaKind: 'image',
      viewedAt: '2026-12-19T01:00:00.000Z',
    });
    recordVisitorViewHistory({
      mediaId: id2,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03 Dec',
      thumbUrl: '/media/h2/thumbnail',
      mediaKind: 'image',
      viewedAt: '2026-12-19T02:00:00.000Z',
    });
    // Re-viewing id1 moves it to the top with a newer timestamp
    recordVisitorViewHistory({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03 Dec',
      thumbUrl: '/media/h1/thumbnail',
      mediaKind: 'image',
      viewedAt: '2026-12-19T03:00:00.000Z',
    });

    const list = readVisitorViewHistory();
    expect(store.get(VISITOR_VIEW_HISTORY_STORAGE_KEY)).toContain(id1);
    expect(list.map((item) => item.mediaId)).toEqual([id1, id2]);
    expect(list[0]?.viewedAt).toBe('2026-12-19T03:00:00.000Z');

    removeVisitorViewHistoryItem(id1);
    expect(readVisitorViewHistory().map((item) => item.mediaId)).toEqual([id2]);

    clearVisitorViewHistory();
    expect(readVisitorViewHistory()).toEqual([]);
  });
});

describe('Public cloud visitor pages (V2-S5-01 / V2-S5-02 / V2-S5-03)', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('renders minimalist visitor root directory without login/register/follow controls', () => {
    const html = renderWithProviders(
      <Routes>
        <Route element={<PublicDirectoryPage />} path={APP_ROUTES.home} />
      </Routes>,
      APP_ROUTES.home,
    );

    expect(html).toContain('data-testid="public-directory-page"');
    expect(html).toContain('data-testid="public-directory-more-btn"');
    expect(html).not.toContain('关注');
    expect(html).not.toContain('登录');
    expect(html).not.toContain('注册');
  });

  it('renders subfolder drill-down route cleanly', () => {
    const html = renderWithProviders(
      <Routes>
        <Route element={<PublicDirectoryPage />} path={APP_ROUTES.folderPattern} />
      </Routes>,
      '/folders/Ab12Cd',
    );

    expect(html).toContain('data-testid="public-directory-page"');
    expect(html).toContain('data-testid="public-directory-more-btn"');
  });

  it('renders public album photo list page with small default density and zero follow button', () => {
    const html = renderWithProviders(
      <Routes>
        <Route element={<PublicAlbumCloudPage />} path={APP_ROUTES.albumPattern} />
      </Routes>,
      '/albums/Xy98Zw',
    );

    expect(html).toContain('data-testid="public-album-cloud-page"');
    expect(html).toContain('data-density="small"');
    expect(html).toContain('data-testid="public-album-more-btn"');
    expect(html).not.toContain('关注');
    expect(html).not.toContain('邀请');
  });

  it('renders local favorites page with saved items and edit action without login', () => {
    installMockLocalStorage();
    const id1 = '55555555-5555-4555-8555-555555555555';
    toggleVisitorFavorite({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Winter Lookbook',
      thumbUrl: '/media/fav1/thumbnail',
      mediaKind: 'image',
    });

    const html = renderWithProviders(
      <Routes>
        <Route element={<PublicFavoritesPage />} path={APP_ROUTES.favorites} />
      </Routes>,
      APP_ROUTES.favorites,
    );

    expect(html).toContain('data-testid="public-favorites-page"');
    expect(html).toContain(`data-testid="cloud-photo-tile-${id1}"`);
    expect(html).toContain('data-testid="public-favorites-edit-btn"');
    expect(html).toContain('data-testid="public-favorites-end-notice"');
    expect(html).not.toContain('登录');
  });

  it('renders image-level browsing history page with exact timestamp caption per image', () => {
    installMockLocalStorage();
    const id1 = '66666666-6666-4666-8666-666666666666';
    const viewedAt = '2026-12-19T08:35:00.000Z';
    recordVisitorViewHistory({
      mediaId: id1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03 Dec',
      thumbUrl: '/media/hist1/thumbnail',
      mediaKind: 'image',
      viewedAt,
    });

    const formatted = formatHistoryTimestamp(viewedAt, 'zh-CN', 'UTC');
    expect(formatted).toContain('2026');
    expect(formatted).toContain('08:35');

    const html = renderWithProviders(
      <Routes>
        <Route element={<PublicHistoryPage />} path={APP_ROUTES.history} />
      </Routes>,
      APP_ROUTES.history,
    );

    expect(html).toContain('data-testid="public-history-page"');
    expect(html).toContain(`data-testid="cloud-photo-tile-${id1}"`);
    expect(html).toContain(`data-testid="cloud-photo-caption-${id1}"`);
    expect(html).toContain('data-testid="public-history-edit-btn"');
    expect(html).toContain('data-testid="public-history-end-notice"');
  });

  it('renders non-blocking PushPreferences subscription alert toggle cleanly', () => {
    const html = renderWithProviders(<PushPreferences />);

    expect(html).toContain('id="push-alerts-switch"');
  });

  it('renders VisitorMoreDrawer container safely when closed', () => {
    const html = renderWithProviders(
      <VisitorMoreDrawer open={false} showContactMerchant onOpenChange={() => undefined} />,
    );

    expect(html).toBe('');
  });
});
