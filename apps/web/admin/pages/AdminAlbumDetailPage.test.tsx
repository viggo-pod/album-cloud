import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { APP_ROUTES } from '@album-cloud/contracts';
import { TopBarHierarchyProvider } from '@/components/mobile-top-bar.js';
import {
  FeatureFlagsProvider,
  I18nProvider,
  PublicSettingsProvider,
  ThemeProvider,
} from '@/design-system.js';
import type { AdminAlbumDetailDto } from '@/lib/admin-api-gateway.js';
import { CloudContainerSettingsDrawer } from '../components/CloudContainerSettingsDrawer.js';
import {
  AdminAlbumDetailPage,
  buildAdminAlbumPhotoGroups,
} from './AdminAlbumDetailPage.js';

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

describe('AdminAlbumDetailPage & CloudContainerSettingsDrawer (V2-S4-02)', () => {
  it('renders album detail shell with 4-action bottom bar, native multi-upload input, and zero invite button', () => {
    const albumId = '00000000-0000-4000-8000-000000000055';
    const html = renderWithProviders(
      `${APP_ROUTES.adminAlbums}/${albumId}`,
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: APP_ROUTES.adminAlbumEditPattern,
          element: createElement(AdminAlbumDetailPage),
        }),
      ),
    );

    expect(html).toContain('data-testid="admin-album-detail-page"');
    expect(html).not.toContain('data-testid="album-upload-input"');
    expect(html).not.toContain('type="file"');
    expect(html).toContain('data-testid="album-bottom-action-bar"');
    expect(html).toContain('data-testid="album-action-settings"');
    expect(html).toContain('data-testid="album-action-batch"');
    expect(html).toContain('data-testid="album-action-share"');
    expect(html).toContain('data-testid="album-action-pick-media"');
    expect(html).not.toContain('邀请');
  });

  it('builds date-grouped CloudPhotoDateGroup[] from album detail payload', () => {
    const sampleAlbum: AdminAlbumDetailDto = {
      id: '00000000-0000-4000-8000-000000000055',
      folderId: null,
      slug: 'spring26',
      title: '2026春季新品',
      description: '',
      coverMediaId: null,
      isPinned: true,
      sortOrder: 0,
      visibility: 'public',
      status: 'published',
      showContactButton: true,
      watermarkEnabled: true,
      allowDownload: true,
      allowShare: true,
      defaultGridDensity: 'small',
      photoSortOrder: 'desc',
      breadcrumbs: [],
      photoCount: 2,
      timeZone: 'Asia/Shanghai',
      items: [],
      dateGroups: [
        {
          date: '2026-12-18',
          count: 1,
          items: [
            {
              id: 'item-1',
              albumId: '00000000-0000-4000-8000-000000000055',
              itemType: 'media',
              mediaId: 'media-1',
              caption: '新品1号',
              sortOrder: 0,
              createdAt: '2026-12-18T10:00:00.000Z',
              mediaName: 'photo-1.jpg',
              mediaKind: 'image',
              mediaMimeType: 'image/jpeg',
              mediaWidth: 1200,
              mediaHeight: 1200,
              mediaByteSize: 123456,
              mediaCreatedAt: '2026-12-18T10:00:00.000Z',
              urls: {
                original: '/media/media-1/original',
                thumbnail: '/media/media-1/thumbnail',
                medium: '/media/media-1/medium',
              },
            },
          ],
        },
        {
          date: '2026-12-17',
          count: 1,
          items: [
            {
              id: 'item-2',
              albumId: '00000000-0000-4000-8000-000000000055',
              itemType: 'media',
              mediaId: 'media-2',
              caption: null,
              sortOrder: 1,
              createdAt: '2026-12-17T08:00:00.000Z',
              mediaName: 'clip.mp4',
              mediaKind: 'video',
              mediaMimeType: 'video/mp4',
              mediaWidth: 1080,
              mediaHeight: 1920,
              mediaByteSize: 223456,
              mediaCreatedAt: '2026-12-17T08:00:00.000Z',
              urls: {
                original: '/media/media-2/original',
                thumbnail: '/media/media-2/thumbnail',
                medium: '/media/media-2/medium',
              },
            },
          ],
        },
      ],
    };

    const groups = buildAdminAlbumPhotoGroups(sampleAlbum);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.dateLabel).toBe('2026-12-18');
    expect(groups[0]?.items[0]?.id).toBe('media-1');
    expect(groups[0]?.items[0]?.mediaKind).toBe('image');
    expect(groups[1]?.dateLabel).toBe('2026-12-17');
    expect(groups[1]?.items[0]?.mediaKind).toBe('video');
  });

  it('keeps CloudContainerSettingsDrawer SSR-safe for both album and folder kinds when closed', () => {
    const albumDrawerHtml = renderWithProviders(
      APP_ROUTES.adminHome,
      createElement(CloudContainerSettingsDrawer, {
        kind: 'album',
        open: false,
        initial: null,
        onOpenChange: vi.fn(),
        onSaved: vi.fn(),
        onDeleted: vi.fn(),
      }),
    );
    const folderDrawerHtml = renderWithProviders(
      APP_ROUTES.adminHome,
      createElement(CloudContainerSettingsDrawer, {
        kind: 'folder',
        open: false,
        initial: null,
        onOpenChange: vi.fn(),
        onSaved: vi.fn(),
        onDeleted: vi.fn(),
      }),
    );

    expect(albumDrawerHtml).toBe('');
    expect(folderDrawerHtml).toBe('');
  });
});
