import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../..');

function collectFiles(dir: string, exts: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.has(entry.slice(entry.lastIndexOf('.')))) {
      results.push(full);
    }
  }
  return results;
}

describe('V2-S6-01 compliance, dead-route & design-system contrast audit', () => {
  it('contains zero banned overseas IM strings across apps and contracts', () => {
    const roots = [
      join(REPO_ROOT, 'apps/web'),
      join(REPO_ROOT, 'apps/api/src'),
      join(REPO_ROOT, 'packages/contracts/src'),
    ];
    const exts = new Set(['.ts', '.tsx', '.css', '.html']);
    const banned = /\btelegram\b|t\.me\//i;
    const hits: string[] = [];

    for (const root of roots) {
      for (const file of collectFiles(root, exts)) {
        if (file.endsWith('compliance-audit.test.ts')) continue;
        const content = readFileSync(file, 'utf8');
        if (banned.test(content)) {
          hits.push(file.replace(`${REPO_ROOT}/`, ''));
        }
      }
    }

    expect(hits).toEqual([]);
  });

  it('mounts zero deprecated v1 ecommerce routes in admin and public App routers', () => {
    const adminApp = readFileSync(join(REPO_ROOT, 'apps/web/admin/App.tsx'), 'utf8');
    const publicApp = readFileSync(join(REPO_ROOT, 'apps/web/public/App.tsx'), 'utf8');

    const deadAdminTokens = [
      'AdminFeedPage',
      'AdminProductsPage',
      'AdminProductEditorPage',
      'AdminPricingPage',
      'AdminAlbumsPage',
      'AdminCommentsPage',
      'AdminLeadsPage',
      'AdminOrdersPage',
      'AdminAnalyticsPage',
      'AdminSettingsPage',
    ];
    for (const token of deadAdminTokens) {
      expect(adminApp).not.toContain(token);
    }

    const deadPublicTokens = [
      'StoreHomePage',
      'ProductDetailPage',
      'OrderPaymentPage',
      'PrivateShareAccessPage',
      'UserSettingsPage',
      'APP_ROUTES.feed',
      'APP_ROUTES.productPattern',
      'APP_ROUTES.orderPayPattern',
      'APP_ROUTES.sharePattern',
    ];
    for (const token of deadPublicTokens) {
      expect(publicApp).not.toContain(token);
    }
  });

  it('preserves v1 design-system contrast tokens and curved-screen insets without mini-program CSS', () => {
    const designCss = readFileSync(
      join(REPO_ROOT, 'apps/web/src/design-system.css'),
      'utf8',
    );
    const closeButton = readFileSync(
      join(REPO_ROOT, 'apps/web/src/components/ui/close-button.tsx'),
      'utf8',
    );

    expect(designCss).toContain('--ac-edge-inset');
    expect(designCss).toContain('--ac-dark-pill-bg');
    expect(designCss).toContain('--ac-dark-pill-fg');
    expect(designCss).toContain('--ac-btn-border');
    expect(designCss).not.toMatch(/\bweui[-_]|wx-capsule/i);

    expect(closeButton).toContain('--ac-dark-pill-bg');
    expect(closeButton).toContain('--ac-dark-pill-fg');
    expect(closeButton).toContain('--ac-btn-border');
  });
});
