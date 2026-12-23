import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, ThemeProvider } from '../design-system.js';
import {
  MobileTopBar,
  collapseBreadcrumbs,
  type TopBarBreadcrumbItem,
} from './mobile-top-bar.js';

function renderWithProviders(element: ReactNode, initialEntry = '/') {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [initialEntry] },
      createElement(
        I18nProvider,
        null,
        createElement(ThemeProvider, null, element),
      ),
    ),
  );
}

describe('collapseBreadcrumbs', () => {
  it('returns all crumbs unchanged when length is within maxVisible', () => {
    const crumbs: TopBarBreadcrumbItem[] = [
      { label: '根目录', to: '/' },
      { label: '2026春夏', to: '/folders/spring' },
      { label: 'Toys 03' },
    ];
    const entries = collapseBreadcrumbs(crumbs, 3);
    expect(entries).toHaveLength(3);
    expect(entries.every((entry) => entry.kind === 'crumb')).toBe(true);
    expect(entries[2]).toMatchObject({
      kind: 'crumb',
      crumb: { label: 'Toys 03' },
      isLast: true,
    });
  });

  it('collapses middle nodes for deep folder trees while preserving root and tail', () => {
    const deepCrumbs: TopBarBreadcrumbItem[] = [
      { label: '根目录', to: '/' },
      { label: 'L1', to: '/folders/l1' },
      { label: 'L2', to: '/folders/l2' },
      { label: 'L3', to: '/folders/l3' },
      { label: 'L4', to: '/folders/l4' },
      { label: 'Toys 03' },
    ];
    const entries = collapseBreadcrumbs(deepCrumbs, 3);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({ kind: 'crumb', crumb: { label: '根目录' } });
    expect(entries[1]).toMatchObject({
      kind: 'ellipsis',
      hiddenCount: 3,
    });
    expect(entries[2]).toMatchObject({ kind: 'crumb', crumb: { label: 'L4' } });
    expect(entries[3]).toMatchObject({
      kind: 'crumb',
      crumb: { label: 'Toys 03' },
      isLast: true,
    });
  });
});

describe('MobileTopBar (V2-S3-01)', () => {
  it('renders clickable store logo + store name on root view with only i18n and theme toggles on the right', () => {
    const html = renderWithProviders(
      createElement(MobileTopBar, {
        brand: {
          storeName: 'Atelier Cloud',
          logoUrl: null,
          rootTo: '/',
          ready: true,
        },
        breadcrumbs: [],
        showBack: false,
      }),
    );

    expect(html).toContain('data-testid="mobile-top-bar"');
    expect(html).toContain('data-testid="mobile-top-bar-brand"');
    expect(html).toContain('href="/"');
    expect(html).toContain('Atelier Cloud');
    expect(html).not.toContain('data-testid="mobile-shell-back"');
    expect(html).not.toContain('data-testid="mobile-shell-breadcrumb"');

    // Right actions: strictly LanguageToggleLogo + ColorModeToggleLogo
    expect(html).toContain('data-testid="mobile-top-bar-actions"');
    expect(html).toContain('data-locale-state=');
    expect(html).toContain('data-color-mode-state=');

    // Strict v2 constraints: zero search input, zero bulk-edit, zero logout
    expect(html).not.toContain('<input');
    expect(html).not.toContain('type="search"');
    expect(html).not.toContain('退出登录');
    expect(html).not.toContain('Log out');
    expect(html).not.toContain('批量编辑');
  });

  it('keeps store logo clickable to root alongside back arrow and clickable breadcrumbs on nested views', () => {
    const html = renderWithProviders(
      createElement(MobileTopBar, {
        brand: {
          storeName: 'Atelier Cloud',
          logoUrl: '/media/logo-1/thumbnail',
          rootTo: '/admin',
          ready: true,
        },
        breadcrumbs: [
          { label: '根目录', to: '/admin' },
          { label: '2026春夏', to: '/folders/spring' },
          { label: 'Toys 03' },
        ],
        showBack: true,
        onBack: vi.fn(),
        isPageHeading: true,
        selectionCount: 3,
      }),
      '/admin/albums/toys-03',
    );

    // Logo remains clickable back to admin root
    expect(html).toContain('data-testid="mobile-top-bar-brand"');
    expect(html).toContain('href="/admin"');
    // Back arrow & breadcrumb trail with `/` separators
    expect(html).toContain('data-testid="mobile-shell-back"');
    expect(html).toContain('data-testid="mobile-shell-breadcrumb"');
    expect(html).toContain('href="/folders/spring"');
    expect(html).toContain('>根目录<');
    expect(html).toContain('>2026春夏<');
    expect(html).toContain('<h1');
    expect(html).toContain('>Toys 03</h1>');
    // Batch selection indicator pill renders without displacing right actions
    expect(html).toContain('data-testid="mobile-top-bar-selection"');
    expect(html).toContain('data-locale-state=');
    expect(html).toContain('data-color-mode-state=');
  });

  it('renders ellipsis toggle for deep paths exceeding maxVisibleCrumbs', () => {
    const html = renderWithProviders(
      createElement(MobileTopBar, {
        brand: {
          storeName: 'Atelier Cloud',
          rootTo: '/',
          ready: true,
        },
        breadcrumbs: [
          { label: '根目录', to: '/' },
          { label: '2026', to: '/folders/2026' },
          { label: '春夏', to: '/folders/ss' },
          { label: '玩具', to: '/folders/toys' },
          { label: 'Toys 03' },
        ],
        showBack: true,
        onBack: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="mobile-top-bar-ellipsis"');
    expect(html).toContain('>根目录<');
    expect(html).toContain('>玩具<');
    expect(html).toContain('>Toys 03<');
    expect(html).not.toContain('>2026<');
    expect(html).not.toContain('>春夏<');
  });
});
