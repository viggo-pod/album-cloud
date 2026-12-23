import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { APP_ROUTES } from '@album-cloud/contracts';
import {
  CloudCreateActionMenu,
  CloudCreateNameDialog,
} from '@/components/cloud-create-modals.js';
import { TopBarHierarchyProvider } from '@/components/mobile-top-bar.js';
import {
  FeatureFlagsProvider,
  I18nProvider,
  PublicSettingsProvider,
  ThemeProvider,
} from '@/design-system.js';
import type { AdminFolderFlatDto } from '@/lib/admin-api-gateway.js';
import { formatFolderCounts, isRecentUpload } from '@/components/cloud-media-grid.js';
import { filterAllMediaItems } from './AdminAllPhotosPage.js';
import { computeAlbumAnalytics } from './AdminAlbumDetailPage.js';
import {
  ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY,
  AdminDirectoryPage,
  collectBlockedMoveTargets,
  readAdminDirectoryViewMode,
  writeAdminDirectoryViewMode,
} from './AdminDirectoryPage.js';

function renderWithProviders(initialEntry: string, element: ReactNode) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [initialEntry] },
      createElement(
        I18nProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(
            FeatureFlagsProvider,
            null,
            createElement(
              PublicSettingsProvider,
              null,
              createElement(TopBarHierarchyProvider, null, element),
            ),
          ),
        ),
      ),
    ),
  );
}

describe('AdminDirectoryPage & V2-S4-01 create flow', () => {
  it('renders root directory shell without invite button', () => {
    const html = renderWithProviders(
      APP_ROUTES.adminHome,
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: APP_ROUTES.adminHome,
          element: createElement(AdminDirectoryPage),
        }),
      ),
    );

    expect(html).toContain('data-testid="admin-root-directory-page"');
    expect(html).not.toContain('邀请');
  });

  it('renders nested folder page with 4-action bottom bar and zero invite button', () => {
    const folderId = '00000000-0000-4000-8000-000000000002';
    const html = renderWithProviders(
      `${APP_ROUTES.adminFolders}/${folderId}`,
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: APP_ROUTES.adminFolderDetailPattern,
          element: createElement(AdminDirectoryPage),
        }),
      ),
    );

    expect(html).toContain('data-testid="admin-folder-page"');
    expect(html).toContain('data-testid="folder-bottom-action-bar"');
    expect(html).toContain('data-testid="folder-action-settings"');
    expect(html).toContain('data-testid="folder-action-batch"');
    expect(html).toContain('data-testid="folder-action-home"');
    expect(html).toContain('data-testid="folder-action-share"');
    expect(html).toContain('data-testid="folder-action-new"');
    expect(html).not.toContain('邀请');
  });

  it('collectBlockedMoveTargets blocks selected folders and all nested descendants to prevent cycles', () => {
    const folders: AdminFolderFlatDto[] = [
      {
        id: 'f1',
        parentId: null,
        slug: 'f1',
        name: '2026春夏',
        isPinned: false,
        sortOrder: 0,
        visibility: 'public',
        depth: 1,
        subfolderCount: 1,
      },
      {
        id: 'f2',
        parentId: 'f1',
        slug: 'f2',
        name: '玩具',
        isPinned: false,
        sortOrder: 0,
        visibility: 'public',
        depth: 2,
        subfolderCount: 1,
      },
      {
        id: 'f3',
        parentId: 'f2',
        slug: 'f3',
        name: '盲盒',
        isPinned: false,
        sortOrder: 0,
        visibility: 'public',
        depth: 3,
        subfolderCount: 0,
      },
      {
        id: 'f4',
        parentId: null,
        slug: 'f4',
        name: '其他分类',
        isPinned: false,
        sortOrder: 1,
        visibility: 'public',
        depth: 1,
        subfolderCount: 0,
      },
    ];

    const blocked = collectBlockedMoveTargets(folders, new Set(['f1']));
    expect(blocked.has('f1')).toBe(true);
    expect(blocked.has('f2')).toBe(true);
    expect(blocked.has('f3')).toBe(true);
    expect(blocked.has('f4')).toBe(false);
  });

  it('keeps lightweight create menu and naming dialog SSR-safe when closed', () => {
    const menuHtml = renderWithProviders(
      APP_ROUTES.adminHome,
      createElement(CloudCreateActionMenu, {
        open: false,
        onOpenChange: vi.fn(),
        onSelect: vi.fn(),
      }),
    );
    const dialogHtml = renderWithProviders(
      APP_ROUTES.adminHome,
      createElement(CloudCreateNameDialog, {
        kind: null,
        onClose: vi.fn(),
      }),
    );

    expect(menuHtml).toContain('data-testid="cloud-create-upload-input"');
    expect(menuHtml).not.toContain('data-testid="cloud-create-action-menu"');
    expect(dialogHtml).toBe('');
  });

  it('renders bottom-left 3-state view switcher on folder view with zero top buttons and zero invite', () => {
    const folderId = '00000000-0000-4000-8000-000000000009';
    const html = renderWithProviders(
      `${APP_ROUTES.adminFolders}/${folderId}`,
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: APP_ROUTES.adminFolderDetailPattern,
          element: createElement(AdminDirectoryPage),
        }),
      ),
    );
    expect(html).toContain('data-testid="admin-directory-view-switcher"');
    expect(html).toContain('data-testid="admin-view-mode-large"');
    expect(html).toContain('data-testid="admin-view-mode-medium"');
    expect(html).toContain('data-testid="admin-view-mode-tree"');
    expect(html).not.toContain('邀请');
  });

  it('persists and reads admin directory 3-state view mode safely', () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };
    try {
      expect(readAdminDirectoryViewMode()).toBe('large');
      writeAdminDirectoryViewMode('tree');
      expect(store.get(ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY)).toBe('tree');
      expect(readAdminDirectoryViewMode()).toBe('tree');
      writeAdminDirectoryViewMode('medium');
      expect(readAdminDirectoryViewMode()).toBe('medium');
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('renders directory tree view without falling back when tree mode is active', () => {
    const store = new Map<string, string>([[ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY, 'tree']]);
    const prevWindow = globalThis.window;
    (globalThis as { window?: unknown }).window = {
      location: { search: '', pathname: APP_ROUTES.adminHome },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };
    try {
      const html = renderWithProviders(
        APP_ROUTES.adminHome,
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: APP_ROUTES.adminHome,
            element: createElement(AdminDirectoryPage),
          }),
        ),
      );
      expect(html).toContain('data-testid="admin-view-mode-tree"');
      expect(html).toContain('aria-pressed="true"');
      expect(html).toContain('data-testid="admin-root-directory-page"');
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('detects recent uploads within 72h for the New badge', () => {
    const now = Date.parse('2026-12-19T12:00:00.000Z');
    expect(isRecentUpload('2026-12-19T00:00:00.000Z', now)).toBe(true);
    expect(isRecentUpload('2026-12-15T00:00:00.000Z', now)).toBe(false);
    expect(isRecentUpload(null, now)).toBe(false);
  });

  it('filters all-photos media by all, unassigned, and video tabs', () => {
    const sample = [
      { id: '1', originalName: 'a.jpg', kind: 'image' as const, mimeType: 'image/jpeg', byteSize: 100, processingStatus: 'ready', albumCount: 0, createdAt: '2026-12-19T00:00:00Z' },
      { id: '2', originalName: 'b.jpg', kind: 'image' as const, mimeType: 'image/jpeg', byteSize: 200, processingStatus: 'ready', albumCount: 2, createdAt: '2026-12-19T00:00:00Z' },
      { id: '3', originalName: 'c.mp4', kind: 'video' as const, mimeType: 'video/mp4', byteSize: 500, processingStatus: 'ready', albumCount: 0, createdAt: '2026-12-19T00:00:00Z' },
    ];
    expect(filterAllMediaItems(sample, 'all')).toHaveLength(3);
    expect(filterAllMediaItems(sample, 'unassigned').map((x) => x.id)).toEqual(['1', '3']);
    expect(filterAllMediaItems(sample, 'video').map((x) => x.id)).toEqual(['3']);
  });

  it('computes anonymous album analytics (images, videos, bytes, 7d recent)', () => {
    const now = Date.parse('2026-12-19T12:00:00.000Z');
    const stats = computeAlbumAnalytics(
      {
        items: [
          { mediaKind: 'image', mediaByteSize: 1024, createdAt: '2026-12-18T12:00:00.000Z' },
          { mediaKind: 'video', mediaByteSize: 4096, createdAt: '2026-12-01T12:00:00.000Z' },
        ],
      } as Parameters<typeof computeAlbumAnalytics>[0],
      now,
    );
    expect(stats).toEqual({
      imageCount: 1,
      videoCount: 1,
      totalBytes: 5120,
      recent7dCount: 1,
    });
  });

  it('formats root directory album count meta label correctly', () => {
    const tEn = (key: string, params?: Record<string, unknown>) => {
      if (key === 'cloud.folderAlbumsOne') return `${params?.count} album`;
      if (key === 'cloud.folderAlbumsMany') return `${params?.count} albums`;
      return key;
    };
    expect(formatFolderCounts({ albumCount: 0 }, tEn)).toBe('');
    expect(formatFolderCounts({ albumCount: 1 }, tEn)).toBe('1 album');
    expect(formatFolderCounts({ albumCount: 5 }, tEn)).toBe('5 albums');
  });
});
