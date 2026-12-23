import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  FeatureFlagsProvider,
  I18nProvider,
  PublicSettingsProvider,
  ThemeProvider,
} from '@/design-system.js';
import { CloudBatchBar } from './cloud-batch-bar.js';
import { CloudDirectoryTree } from './cloud-directory-tree.js';
import {
  CloudContainerGrid,
  CloudPhotoGrid,
  formatFolderCounts,
  formatFolderSubtitle,
} from './cloud-media-grid.js';
import { CloudShareDrawer } from './cloud-share-drawer.js';
import { CloudViewModeSwitcher } from './cloud-view-mode-switcher.js';
import { filterCompliantSocialLinks } from './contact-merchant-drawer.js';

function renderWithAppProviders(element: ReactNode) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(
        I18nProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(
            FeatureFlagsProvider,
            null,
            createElement(PublicSettingsProvider, null, element),
          ),
        ),
      ),
    ),
  );
}

describe('V2-S3-02 shared cloud UI primitives', () => {
  it('renders CloudBatchBar anchored at bottom and disables actions when 0 items selected', () => {
    const html = renderWithAppProviders(
      createElement(CloudBatchBar, {
        selectedCount: 0,
        totalCount: 5,
        actions: [
          { id: 'move', label: '移动到', onClick: vi.fn() },
          { id: 'delete', label: '删除', variant: 'destructive', onClick: vi.fn() },
        ],
        onToggleSelectAll: vi.fn(),
        onDone: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="cloud-batch-bar"');
    expect(html).toContain('data-testid="cloud-batch-action-move"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('data-testid="cloud-batch-done"');
  });

  it('renders CloudContainerGrid (2-col) and CloudPhotoGrid (2/3-col) with date grouping & history captions', () => {
    const containerHtml = renderWithAppProviders(
      createElement(CloudContainerGrid, {
        items: [
          {
            id: 'f-1',
            kind: 'folder',
            title: '2026春夏',
            subtitle: '2个文件夹 · 3个相册',
            to: '/folders/spring',
            pinned: true,
          },
          {
            id: 'a-1',
            kind: 'album',
            title: 'Toys 03',
            subtitle: '12张照片',
            coverUrl: '/media/m-1/thumbnail',
            to: '/albums/toys-03',
            isPrivate: true,
          },
        ],
      }),
    );
    expect(containerHtml).toContain('data-testid="cloud-container-grid"');
    expect(containerHtml).toContain('href="/folders/spring"');
    expect(containerHtml).toContain('href="/albums/toys-03"');
    expect(containerHtml).toContain('2026春夏');
    expect(containerHtml).toContain('Toys 03');

    const photoHtml = renderWithAppProviders(
      createElement(CloudPhotoGrid, {
        columns: 3,
        groups: [
          {
            dateLabel: '2026-12-18',
            items: [
              {
                id: 'p-1',
                thumbUrl: '/media/p-1/thumbnail',
                mediaKind: 'image',
                caption: '2026-12-18 07:45',
              },
              {
                id: 'v-1',
                thumbUrl: '/media/v-1/thumbnail',
                mediaKind: 'video',
                durationLabel: '0:15',
              },
            ],
          },
        ],
        batchMode: true,
        selectedIds: new Set(['p-1']),
      }),
    );
    expect(photoHtml).toContain('data-columns="3"');

    const masonryHtml = renderWithAppProviders(
      createElement(CloudPhotoGrid, {
        columns: 2,
        layout: 'masonry',
        flush: true,
        groups: [
          {
            dateLabel: '2026-12-20',
            items: [
              { id: 'm1', thumbUrl: '/m1.jpg', alt: 'Tall', width: 1000, height: 2000 },
              { id: 'm2', thumbUrl: '/m2.jpg', alt: 'Wide', width: 2000, height: 1000 },
              { id: 'm3', thumbUrl: '/m3.jpg', alt: 'Square', width: 1000, height: 1000 },
            ],
          },
        ],
      }),
    );
    expect(masonryHtml).toContain('data-layout="masonry"');
    expect(masonryHtml).toContain('data-testid="cloud-masonry-col-0"');
    expect(masonryHtml).toContain('data-testid="cloud-masonry-col-1"');
    expect(masonryHtml).toContain('aspect-ratio:0.5');
    expect(photoHtml).toContain('2026-12-18');
    expect(photoHtml).toContain('data-testid="cloud-photo-caption-p-1"');
    expect(photoHtml).toContain('2026-12-18 07:45');
    expect(photoHtml).toContain('0:15');
    expect(photoHtml).toContain('data-testid="cloud-photo-check-p-1"');
  });

  it('renders CloudShareDrawer with top preview card + bottom action sheet and zero WeChat/VIP bloat', () => {
    const html = renderWithAppProviders(
      createElement(CloudShareDrawer, {
        target: {
          title: 'Toys 03',
          targetType: 'album',
          targetKey: 'toys-03',
          shortCode: 'Ab12Cd',
          coverUrl: '/media/c-1/thumbnail',
        },
        onClose: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="cloud-share-drawer"');
    expect(html).toContain('data-testid="cloud-share-preview-card"');
    expect(html).toContain('data-testid="cloud-share-sheet"');
    expect(html).toContain('data-slot="close-button"');
    const previewCardHtml = html.split('data-testid="cloud-share-sheet"')[0] ?? '';
    expect(previewCardHtml).not.toContain('data-slot="close-button"');
    expect(html).toContain('data-testid="cloud-share-copy-link"');
    expect(html).toContain('data-testid="cloud-share-download-poster"');
    expect(html).toContain('data-testid="cloud-share-view-qr"');
    expect(html).toContain('data-testid="cloud-share-cancel"');

    // Strict v2 prohibitions: no WeChat mini-program card, no VIP upsell
    expect(html).not.toContain('小程序');
    expect(html).not.toContain('升级为会员');
    expect(html).not.toContain('防折叠');
  });

  it('filters ContactMerchantDrawer channels strictly to compliant SOCIAL_PLATFORMS', () => {
    const filtered = filterCompliantSocialLinks([
      { platform: 'WeChat', handleOrUrl: 'studio_wx' },
      { platform: 'WhatsApp', handleOrUrl: '+15551234567' },
      { platform: 'Email', handleOrUrl: 'hello@example.com' },
      { platform: 'UnsupportedChannel', handleOrUrl: '@blocked' },
      { platform: 'Website', handleOrUrl: 'javascript:alert(1)' },
    ]);

    expect(filtered.map((item) => item.platform)).toEqual([
      'WeChat',
      'WhatsApp',
      'Email',
    ]);
  });

  it('renders CloudViewModeSwitcher with data-slot buttons to prevent global button shadow pollution', () => {
    const html = renderWithAppProviders(
      createElement(CloudViewModeSwitcher, {
        ariaLabel: 'Switch view mode',
        containerTestId: 'shared-switcher',
        options: [
          { value: 'medium', label: 'Medium', testId: 'mode-medium' },
          { value: 'large', label: 'Large', testId: 'mode-large' },
          { value: 'tree', label: 'Tree', testId: 'mode-tree' },
        ],
        value: 'medium',
        onChange: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="shared-switcher"');
    expect(html.match(/data-slot="cloud-view-mode-btn"/g)?.length).toBe(3);
    expect(html).toContain('data-testid="mode-medium"');
    expect(html).toContain('aria-pressed="true"');
  });

  it('renders CloudDirectoryTree with left-side expand/collapse controls for branch folders', () => {
    const html = renderWithAppProviders(
      createElement(CloudDirectoryTree, {
        testId: 'shared-tree',
        foldersHeading: 'Folders',
        albumsHeading: 'Albums',
        emptyTitle: 'Empty',
        newBadgeLabel: 'New',
        rootNode: {
          label: 'Root',
          isCurrent: true,
          metaLabel: '3 albums',
          testId: 'tree-root',
          onSelect: vi.fn(),
        },
        folders: [
          {
            id: 'parent',
            parentId: null,
            name: 'Parent',
            depth: 1,
            testId: 'tree-parent',
          },
          {
            id: 'child',
            parentId: 'parent',
            name: 'Child',
            depth: 2,
            testId: 'tree-child',
          },
        ],
        albums: [
          {
            id: 'a1',
            title: 'Album One',
            metaLabel: '4 photos',
            testId: 'tree-album-a1',
          },
        ],
        onSelectFolder: vi.fn(),
        onSelectAlbum: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="shared-tree"');
    expect(html).toContain('data-testid="cloud-tree-expand-all-btn"');
    expect(html).toContain('data-testid="cloud-tree-toggle-parent"');
    expect(html).not.toContain('data-testid="cloud-tree-toggle-child"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-slot="cloud-tree-row"');
    expect(html).toContain('data-testid="tree-album-a1"');
    expect(html).toContain('3 albums');
  });

  it('keeps rendering visibleFolders in CloudDirectoryTree when foldersLoading is background refreshing', () => {
    const html = renderWithAppProviders(
      createElement(CloudDirectoryTree, {
        testId: 'refreshing-tree',
        foldersHeading: 'Folders',
        albumsHeading: 'Albums',
        emptyTitle: 'Empty',
        newBadgeLabel: 'New',
        foldersLoading: true,
        rootNode: {
          label: 'Root',
          isCurrent: true,
          metaLabel: '3 albums',
          testId: 'tree-root',
          onSelect: vi.fn(),
        },
        folders: [
          {
            id: 'f1',
            parentId: null,
            name: 'Spring Collection',
            depth: 1,
            testId: 'tree-folder-f1',
          },
        ],
        albums: [],
        onSelectFolder: vi.fn(),
        onSelectAlbum: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="refreshing-tree"');
    expect(html).toContain('data-testid="tree-folder-f1"');
    expect(html).toContain('Spring Collection');
  });

  it('formats folder subtitle and compact tree counts consistently with singular/plural', () => {
    const enDict: Record<string, string> = {
      'cloud.folderLabel': 'Folder',
      'cloud.folderSummary': 'Folder · {details}',
      'cloud.folderSubfoldersOne': '{count} subfolder',
      'cloud.folderSubfoldersMany': '{count} subfolders',
      'cloud.folderAlbumsOne': '{count} album',
      'cloud.folderAlbumsMany': '{count} albums',
    };
    const tEn = (key: string, params?: Record<string, string | number>) => {
      let msg = enDict[key] ?? key;
      for (const [k, v] of Object.entries(params ?? {})) {
        msg = msg.replace(`{${k}}`, String(v));
      }
      return msg;
    };

    expect(formatFolderSubtitle({ subfolderCount: 0, albumCount: 0 }, tEn)).toBe('Folder');
    expect(formatFolderSubtitle({ subfolderCount: 0, albumCount: 1 }, tEn)).toBe('Folder · 1 album');
    expect(formatFolderSubtitle({ subfolderCount: 2, albumCount: 0 }, tEn)).toBe('Folder · 2 subfolders');
    expect(formatFolderSubtitle({ subfolderCount: 2, albumCount: 3 }, tEn)).toBe(
      'Folder · 2 subfolders · 3 albums',
    );
    expect(formatFolderCounts({ subfolderCount: 0, albumCount: 0 }, tEn)).toBe('');
    expect(formatFolderCounts({ subfolderCount: 0, albumCount: 1 }, tEn)).toBe('1 album');
  });

  it('renders CloudViewModeSwitcher in iconOnly mode without visible text', () => {
    const html = renderWithAppProviders(
      createElement(CloudViewModeSwitcher, {
        ariaLabel: 'Switch view mode',
        containerTestId: 'icon-only-switcher',
        iconOnly: true,
        options: [
          { value: 'medium', label: 'Medium', testId: 'mode-medium' },
          { value: 'large', label: 'Large', testId: 'mode-large' },
          { value: 'tree', label: 'Tree', testId: 'mode-tree' },
        ],
        value: 'medium',
        onChange: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="icon-only-switcher"');
    expect(html).not.toContain('<span>Medium</span>');
    expect(html).toContain('title="Medium"');
  });

  it('renders CloudPhotoGrid in flush mode with micro-gap and borderless styles', () => {
    const html = renderWithAppProviders(
      createElement(CloudPhotoGrid, {
        columns: 3,
        flush: true,
        items: [
          {
            id: 'photo-1',
            thumbUrl: '/media/p1/thumb',
            alt: 'Photo 1',
          },
        ],
      }),
    );

    expect(html).toContain('photoGridFlush');
    expect(html).toContain('photoTileFlush');
    expect(html).toContain('data-testid="cloud-photo-tile-photo-1"');
  });
});
