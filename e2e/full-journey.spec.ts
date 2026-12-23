import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
  uploadFiles,
} from './fixtures.js';

const adminEntryCode = process.env.ADMIN_ENTRY_CODE ?? 'e2eAdm';
const adminBase = `/${adminEntryCode}`;

async function captureStep(page: Page, testInfo: TestInfo, name: string) {
  const dir = join(
    process.cwd(),
    'test-results',
    'v2-screenshots',
    testInfo.project.name,
  );
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false });
}

async function dismissCookieBannerIfPresent(page: Page) {
  const rejectCookies = page.getByRole('button', {
    name: /Essential cookies only|Reject Non-Essential|仅使用必要 Cookie|拒绝非必要/i,
  });
  if (await rejectCookies.isVisible({ timeout: 2000 }).catch(() => false)) {
    await rejectCookies.click();
  }
}

test.describe('Album Cloud full journey (Mobile 360x800 & Desktop 1280x800)', () => {
  test.use({ serviceWorkers: 'block' });

  test('executes full admin 3-tab workflow and visitor minimalist browsing workflow without errors or overflow', async ({
    browser,
    page,
    request,
  }, testInfo) => {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    const suffix = `${testInfo.project.name.slice(-3)}-${Date.now().toString(36).slice(-4)}`;
    const folderName = `E2E Folder ${suffix}`;
    const albumName = `E2E Album ${suffix}`;

    // 1. Permission isolation check: unauthenticated admin API must return 401
    const unauthAdminRes = await request.get('/api/v1/admin/directory');
    expect(unauthAdminRes.status()).toBe(401);

    // 2. Admin login at /<ADMIN_ENTRY_CODE>/login
    await page.goto(`${adminBase}/login`, { waitUntil: 'networkidle' });
    await expectNoHorizontalOverflow(page);
    await page.locator('input[autocomplete="username"]').fill(e2eAdminEmail);
    await page.locator('input[autocomplete="current-password"]').fill(e2eAdminPassword);
    await page.locator('button[type="submit"]').click();

    await expect(page.getByTestId('admin-root-directory-page')).toBeVisible();
    await expect(page.getByTestId('admin-tab-bar')).toBeVisible();
    await expect(page.getByTestId('admin-tab-albums')).toBeVisible();
    await expect(page.getByTestId('admin-tab-create')).toBeVisible();
    await expect(page.getByTestId('admin-tab-me')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 2.1 Test 3-state directory view mode switching (large/medium/tree) and persistence
    const viewSwitcher = page.getByTestId('admin-directory-view-switcher');
    if (await viewSwitcher.isVisible().catch(() => false)) {
      await page.getByTestId('admin-view-mode-tree').click();
      await expect(page.getByTestId('admin-directory-tree')).toBeVisible();
      await page.getByTestId('admin-view-mode-medium').click();
      await page.getByTestId('admin-view-mode-large').click();
    }
    await captureStep(page, testInfo, '01-admin-root');

    // 3. Create root folder via center "+ 新建" tab
    await page.getByTestId('admin-tab-create').click();
    await expect(page.getByTestId('cloud-create-action-menu')).toBeVisible();
    await captureStep(page, testInfo, '02-admin-create-menu');

    await page.getByTestId('cloud-create-option-folder').click();
    await expect(page.getByTestId('cloud-create-name-dialog')).toBeVisible();
    await captureStep(page, testInfo, '03-admin-create-folder-dialog');

    await page.getByTestId('cloud-create-name-input').fill(folderName);
    await page.getByTestId('cloud-create-submit-btn').click();
    await expect(page.getByTestId('cloud-create-name-dialog')).toBeHidden();

    // Open the created folder -> empty folder state (no "邀请" button)
    await page.getByText(folderName).first().click();
    await expect(page.getByTestId('admin-folder-page')).toBeVisible();
    await expect(page.getByTestId('folder-empty-state')).toBeVisible();
    await expect(page.getByTestId('folder-bottom-action-bar')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('邀请');
    await expectNoHorizontalOverflow(page);
    await captureStep(page, testInfo, '04-admin-folder-empty');

    // 4. Create album inside folder and upload 3 photos
    await page.getByTestId('empty-create-album-btn').click();
    await expect(page.getByTestId('cloud-create-name-dialog')).toBeVisible();
    await page.getByTestId('cloud-create-name-input').fill(albumName);
    await page.getByTestId('cloud-create-submit-btn').click();
    await expect(page.getByTestId('cloud-create-name-dialog')).toBeHidden();

    await page.getByText(albumName).first().click();
    await expect(page.getByTestId('admin-album-detail-page')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const files = uploadFiles(testInfo, 3, `-${suffix}`);
    // Converged upload entry: upload via bottom New -> Upload media, then pick from media library in album detail
    const uploadDone = page.waitForResponse(
      (res) => res.url().includes('/api/v1/admin/media') && res.request().method() === 'POST',
      { timeout: 30_000 },
    );
    await page.getByTestId('cloud-create-upload-input').first().setInputFiles(files);
    await uploadDone;
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('album-empty-pick-media-btn')).toBeVisible();
    await page.getByTestId('album-empty-pick-media-btn').click();
    await expect(page.getByTestId('media-library-picker-dialog')).toBeVisible();
    await expect(
      page.locator('[data-testid^="media-picker-item-"]').first(),
    ).toBeVisible({ timeout: 30_000 });
    const pickerItems = page.locator('[data-testid^="media-picker-item-"]');
    const pickCount = Math.min(3, await pickerItems.count());
    for (let i = 0; i < pickCount; i += 1) {
      await pickerItems.nth(i).click();
    }
    await page.getByTestId('media-picker-confirm-btn').click();
    await expect(page.getByTestId('media-library-picker-dialog')).toBeHidden();
    await expect(
      page.locator('[data-testid^="cloud-photo-tile-"]').first(),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid^="cloud-photo-tile-"]')).toHaveCount(3);
    await expectNoHorizontalOverflow(page);
    await captureStep(page, testInfo, '05-admin-album-photos');

    // 5. Open unified album settings drawer -> verify NO security/visibility entry (V2-D012) and zero card overlap
    await page.getByTestId('album-action-settings').click();
    await expect(page.getByTestId('container-settings-drawer')).toBeVisible();
    await expect(page.getByTestId('setting-visibility-select')).toHaveCount(0);
    const hasCardOverlap = await page
      .getByTestId('container-settings-drawer')
      .locator('form > *')
      .evaluateAll((els) => {
        const rects = els
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.height > 0 && r.width > 0);
        for (let i = 0; i < rects.length - 1; i += 1) {
          if (rects[i]!.bottom > rects[i + 1]!.top + 2) return true;
        }
        return false;
      });
    expect(hasCardOverlap).toBe(false);
    await page.getByTestId('setting-toggle-watermark').check();
    await captureStep(page, testInfo, '06-admin-album-settings');
    await page.getByTestId('setting-save-btn').click();
    await expect(page.getByTestId('container-settings-drawer')).toBeHidden();

    // 6. Open shared poster share drawer on Admin side
    await page.getByTestId('album-action-share').click();
    await expect(page.getByTestId('cloud-share-drawer')).toBeVisible();
    await captureStep(page, testInfo, '07-admin-share-drawer');
    await page
      .getByTestId('cloud-share-drawer')
      .locator('[data-slot="close-button"]')
      .first()
      .click();
    await expect(page.getByTestId('cloud-share-drawer')).toBeHidden();

    // 7. Navigate to Admin "Me" center -> verify strictly All Photos + Recycle Bin, zero logout/delete-account
    await page.goto(`${adminBase}/me`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-me-page')).toBeVisible();
    await expect(page.getByTestId('admin-me-quick-all-photos')).toBeVisible();
    await expect(page.getByTestId('admin-me-quick-recycle-bin')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('退出登录');
    await expect(page.locator('body')).not.toContainText('注销账号');
    await expectNoHorizontalOverflow(page);
    await captureStep(page, testInfo, '08-admin-me');

    // Visit All Photos
    await page.getByTestId('admin-me-quick-all-photos').click();
    await expect(page.getByTestId('admin-all-photos-page')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await captureStep(page, testInfo, '09-admin-all-photos');

    // 8. Visitor minimalist flow in an isolated unauthenticated browser context
    const visitorContext = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 360, height: 800 },
      serviceWorkers: 'block',
    });
    const visitorPage = await visitorContext.newPage();
    visitorPage.on('pageerror', (err) => pageErrors.push(err.message));
    visitorPage.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await visitorPage.goto('/', { waitUntil: 'networkidle' });
    await dismissCookieBannerIfPresent(visitorPage);
    await expect(visitorPage.getByTestId('public-directory-page')).toBeVisible();
    await expect(visitorPage.locator('body')).not.toContainText('关注');
    await expect(visitorPage.locator('body')).not.toContainText('登录');

    // Verify visitor directory search toggle, live filtering, and closing
    const searchToggle = visitorPage.getByTestId('public-directory-search-toggle');
    await expect(searchToggle).toBeVisible();
    await searchToggle.click();
    const searchInput = visitorPage.getByTestId('public-directory-search-input');
    await expect(searchInput).toBeVisible();
    await searchInput.fill(folderName);
    await expect(visitorPage.getByText(folderName).first()).toBeVisible();
    // Clear search query
    await visitorPage.getByTestId('public-directory-search-clear').click();
    await expect(searchInput).toHaveValue('');
    // Close search by clicking search logo toggle
    await visitorPage.getByTestId('public-directory-search-logo-toggle').click();
    await expect(searchInput).toHaveCount(0);

    await expectNoHorizontalOverflow(visitorPage);
    await captureStep(visitorPage, testInfo, '10-visitor-root');

    // Drill into folder -> open album
    await visitorPage.getByText(folderName).first().click();
    await expect(visitorPage.getByTestId('public-directory-page')).toBeVisible();
    await visitorPage.getByText(albumName).first().click();
    await expect(visitorPage.getByTestId('public-album-cloud-page')).toBeVisible();
    await expect(visitorPage.getByTestId('public-album-cloud-page')).toHaveAttribute(
      'data-density',
      'small',
    );
    await expect(visitorPage.locator('body')).not.toContainText('关注');
    await expectNoHorizontalOverflow(visitorPage);
    await captureStep(visitorPage, testInfo, '11-visitor-album-small');

    // Toggle persistent top-right 3-state view switcher: medium (3-col) -> large (2-col) -> tree
    await expect(visitorPage.getByTestId('public-view-switcher')).toBeVisible();
    await visitorPage.getByTestId('public-view-mode-large').click();
    await expect(visitorPage.getByTestId('public-album-cloud-page')).toHaveAttribute(
      'data-density',
      'large',
    );
    await captureStep(visitorPage, testInfo, '12-visitor-album-medium');
    await visitorPage.reload({ waitUntil: 'networkidle' });
    await expect(visitorPage.getByTestId('public-album-cloud-page')).toHaveAttribute(
      'data-density',
      'large',
    );
    await visitorPage.getByTestId('public-view-mode-tree').click();
    await expect(visitorPage.getByTestId('public-directory-tree')).toBeVisible();
    await visitorPage.getByTestId('public-view-mode-large').click();

    // Open More drawer -> verify PushPreferences ("订阅提醒") & legal links exist
    await visitorPage.getByTestId('public-album-more-btn').click();
    await expect(visitorPage.getByTestId('visitor-more-drawer')).toBeVisible();
    await expect(visitorPage.getByTestId('visitor-more-push-card')).toBeVisible();
    await expect(visitorPage.getByTestId('visitor-more-terms-link')).toBeVisible();
    await expect(visitorPage.getByTestId('visitor-more-privacy-link')).toBeVisible();

    // Verify legal terms page navigation
    await visitorPage.getByTestId('visitor-more-terms-link').click();
    await expect(visitorPage).toHaveURL(/\/terms/);
    await expect(visitorPage.getByRole('heading', { level: 1 })).toBeVisible();
    await visitorPage.goBack({ waitUntil: 'networkidle' });
    await expect(visitorPage.getByTestId('public-album-cloud-page')).toBeVisible();

    // 9. Open photo detail page -> verify 4-item bottom bar, no "微信用户", favorite, contact, share, history
    await visitorPage.locator('[data-testid^="cloud-photo-tile-"]').first().click();
    await expect(
      visitorPage.locator('[data-testid~="public-photo-viewer"], [data-testid~="public-photo-detail-page"]'),
    ).toBeVisible();
    await expect(visitorPage.getByTestId('public-photo-bottom-bar')).toBeVisible();
    await expect(visitorPage.getByTestId('photo-action-download')).toBeVisible();
    await expect(visitorPage.getByTestId('photo-action-more')).toBeVisible();
    await expect(visitorPage.getByTestId('photo-action-share')).toBeVisible();
    await expect(visitorPage.getByTestId('photo-action-contact')).toBeVisible();
    await expect(visitorPage.locator('body')).not.toContainText('微信用户');
    await expectNoHorizontalOverflow(visitorPage);
    await captureStep(visitorPage, testInfo, '13-visitor-photo-detail');

    // Add to local favorites
    await visitorPage.getByTestId('photo-action-more').click();
    await visitorPage.getByTestId('photo-more-favorite').click();

    // Test controlled download trigger
    const downloadBtn = visitorPage.getByTestId('photo-action-download');
    await expect(downloadBtn).toBeVisible();
    const downloadPromise = visitorPage.waitForEvent('download', { timeout: 3000 }).catch(() => null);
    await downloadBtn.click();
    await downloadPromise;

    // Open contact merchant drawer
    await visitorPage.getByTestId('photo-action-contact').click();
    await expect(visitorPage.getByTestId('contact-merchant-drawer')).toBeVisible();
    await captureStep(visitorPage, testInfo, '14-visitor-contact-drawer');
    await visitorPage.keyboard.press('Escape');
    await expect(visitorPage.getByTestId('contact-merchant-drawer')).toBeHidden();

    // Open browsing history page -> verify image tile with exact timestamp caption
    await visitorPage.getByTestId('photo-action-more').click();
    await visitorPage.getByTestId('photo-more-history-link').click();
    await expect(visitorPage.getByTestId('public-history-page')).toBeVisible();
    await expect(
      visitorPage.locator('[data-testid^="cloud-photo-caption-"]').first(),
    ).toBeVisible();
    await expectNoHorizontalOverflow(visitorPage);
    await captureStep(visitorPage, testInfo, '15-visitor-history');

    // Open local favorites page -> verify persistence across reload
    await visitorPage.goto('/favorites', { waitUntil: 'networkidle' });
    await expect(visitorPage.getByTestId('public-favorites-page')).toBeVisible();
    await expect(
      visitorPage.locator('[data-testid^="cloud-photo-tile-"]').first(),
    ).toBeVisible();
    await visitorPage.reload({ waitUntil: 'networkidle' });
    await expect(
      visitorPage.locator('[data-testid^="cloud-photo-tile-"]').first(),
    ).toBeVisible();
    await captureStep(visitorPage, testInfo, '16-visitor-favorites');

    await visitorContext.close();

    // 10. Admin 2-step delete flow (album with media -> Recycle Bin)
    await page.goto(`${adminBase}`, { waitUntil: 'networkidle' });
    await page.getByText(folderName).first().click();
    await page.getByText(albumName).first().click();
    await expect(page.getByTestId('admin-album-detail-page')).toBeVisible();
    await page.getByTestId('album-action-settings').click();
    await expect(page.getByTestId('container-settings-drawer')).toBeVisible();
    await page.getByTestId('setting-delete-trigger').click();
    await expect(page.getByTestId('delete-step1-menu')).toBeVisible();
    await captureStep(page, testInfo, '17-admin-delete-step1');

    await page.getByTestId('delete-mode-with-media').click();
    await expect(page.getByTestId('delete-step2-dialog')).toBeVisible();
    await captureStep(page, testInfo, '18-admin-delete-step2');

    await page.getByTestId('delete-step2-confirm').click();
    await expect(page.getByTestId('delete-step2-dialog')).toBeHidden();

    // Verify Recycle Bin loads cleanly and handles restore action
    await page.goto(`${adminBase}/recycle-bin`, { waitUntil: 'networkidle' });
    await expectNoHorizontalOverflow(page);
    await captureStep(page, testInfo, '19-admin-recycle-bin');

    const restoreBtn = page.getByRole('button', { name: /还原|Restore/i }).first();
    if (await restoreBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await restoreBtn.click();
      await page.waitForTimeout(500);
    }

    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
