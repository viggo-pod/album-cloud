import { expect, test } from '@playwright/test';

test('exposes the PWA manifest and serves the cached shell offline', async ({
  page,
  context,
}, testInfo) => {
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/manifest.webmanifest',
  );

  const manifest = await page.evaluate(async () => {
    const response = await fetch('/manifest.webmanifest');
    return (await response.json()) as {
      display: string;
      start_url: string;
      icons: Array<{ src: string }>;
    };
  });
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  expect(manifest.icons.some((icon) => icon.src === '/icons/icon.svg')).toBe(
    true,
  );

  await page.waitForFunction(async () => {
    if (!('serviceWorker' in navigator)) return false;
    await navigator.serviceWorker.ready;
    return true;
  });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  const cacheBoundary = await page.evaluate(async () => {
    const apiResponse = await fetch('/api/v1/public/settings');
    const mediaResponse = await fetch('/media/not-cached.webp');
    const uploadResponse = await fetch('/api/v1/admin/media', {
      method: 'POST',
      body: 'not-an-upload',
    });
    const cacheKeys: string[] = [];
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName);
      for (const request of await cache.keys()) {
        cacheKeys.push(new URL(request.url).pathname);
      }
    }
    return {
      apiStatus: apiResponse.status,
      mediaStatus: mediaResponse.status,
      uploadStatus: uploadResponse.status,
      cacheKeys,
    };
  });
  expect(cacheBoundary.apiStatus).toBe(200);
  expect(cacheBoundary.mediaStatus).toBe(404);
  expect(cacheBoundary.uploadStatus).toBe(401);
  expect(cacheBoundary.cacheKeys.some((key) => key.startsWith('/api/'))).toBe(
    false,
  );
  expect(cacheBoundary.cacheKeys.some((key) => key.startsWith('/media/'))).toBe(
    false,
  );

  const cachedShell = await page.evaluate(async () => {
    const response = await caches.match('/index.html');
    return response?.ok === true;
  });
  expect(cachedShell).toBe(true);
  if (testInfo.project.name === 'webkit-mobile') return;

  await context.setOffline(true);
  try {
    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await expect(page.getByRole('button', { name: 'Install app' })).toHaveCount(0);
  await context.setOffline(true);
  await expect(
    page.getByText('Offline mode: cached pages remain available.'),
  ).toBeVisible();
  await context.setOffline(false);
  await expect(
    page.getByText('Offline mode: cached pages remain available.'),
  ).toBeHidden();

  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.defineProperties(event, {
      prompt: {
        value: async () => {
          window.localStorage.setItem('__pwaPromptCalled', 'true');
        },
      },
      userChoice: {
        value: Promise.resolve({ outcome: 'accepted' }),
      },
    });
    window.dispatchEvent(event);
  });
  const installButton = page.getByRole('button', { name: 'Install app' });
  await expect(installButton).toBeVisible();
  await installButton.click();
  await expect(installButton).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('__pwaPromptCalled'))).toBe(
    'true',
  );
});
