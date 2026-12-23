import { expect, test } from '@playwright/test';

test('supports language switching, keyboard focus and narrow public layout', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'chromium-mobile',
    'The representative narrow public design-system path runs once on mobile Chromium',
  );

  await page.goto('/?lang=en-US');
  const langToggle = page.getByRole('button', { name: 'Switch to Chinese' });
  await expect(langToggle).toBeVisible();
  await langToggle.click();
  await expect(page.getByRole('heading', { name: '相册动态' })).toBeVisible();

  await page.goto('/settings?lang=zh-CN');
  const languageSelect = page.locator('.ac-language-switcher select');
  await expect(languageSelect).toBeAttached();
  await page.locator('.ac-language-switcher [data-slot="select-trigger"]').click();
  await page.getByRole('listbox').getByRole('option', { name: 'English' }).click();
  await expect(page.getByText('Language & Region')).toBeVisible();

  await page.keyboard.press('Tab');
  await expect(page.locator(':focus-visible')).toHaveCount(1);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(overflow).toBe(true);
});

test('keeps image viewer focus inside the dialog and restores the opener', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'chromium-mobile',
    'The modal accessibility path runs once on mobile Chromium',
  );

  await page.goto('/albums/e2e-public-album');
  const opener = page.getByRole('button', { name: /Open image/ }).first();
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Image viewer' });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole('button', { name: 'Close image viewer' });
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    )
    .toBe('Close image viewer');

  const focusables = dialog.locator(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
  );
  await focusables.last().focus();
  await page.keyboard.press('Tab');
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    )
    .toBe('Close image viewer');

  await close.click();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    )
    .toMatch(/Open image/);
});
