import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ensureBrowserPushSubscription,
  normalizePushSubscription,
  unsubscribeBrowserPush,
} from './web-push-client.js';

describe('web-push-client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes standard Base64 Safari keys to Base64URL and drops extra fields', () => {
    const normalized = normalizePushSubscription({
      endpoint: 'https://web.push.apple.com/token',
      expirationTime: null,
      keys: {
        auth: 'PltVPtq+4fW5/BaNmNcDDA==',
        p256dh:
          'BNg5sAtlycf+/8lJKUw5TJPK9hdlN5EsBAkBD1dnFGDENohQMPX/wElC5ll+FKNQSRKaziEbkXZqJyipou93ttM=',
      },
    });
    expect(normalized).toEqual({
      endpoint: 'https://web.push.apple.com/token',
      keys: {
        auth: 'PltVPtq-4fW5_BaNmNcDDA',
        p256dh:
          'BNg5sAtlycf-_8lJKUw5TJPK9hdlN5EsBAkBD1dnFGDENohQMPX_wElC5ll-FKNQSRKaziEbkXZqJyipou93ttM',
      },
    });
  });

  it('returns undefined promptly when pushManager.subscribe hangs past timeout', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn().mockResolvedValue({
          pushManager: {
            getSubscription: vi.fn().mockResolvedValue(null),
            subscribe: vi.fn(() => new Promise(() => {})),
          },
        }),
      },
    });

    const result = await ensureBrowserPushSubscription(
      'BJWbbRJDNhHRxlMxvKWU7FLFrj9YELqHCxRpQ-w9fGtaKCvUsopem0DFSJogbZK14yqyQ78KM9GxFhWignhPEtY',
      30,
    );
    expect(result).toBeUndefined();
  });

  it('resolves promptly when unsubscribe hangs past timeout', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn().mockResolvedValue({
          pushManager: {
            getSubscription: vi.fn().mockResolvedValue({
              unsubscribe: vi.fn(() => new Promise(() => {})),
            }),
          },
        }),
      },
    });

    await expect(unsubscribeBrowserPush(30)).resolves.toBeUndefined();
  });
});
