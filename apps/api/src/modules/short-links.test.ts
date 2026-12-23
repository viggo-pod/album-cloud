import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import {
  albums,
  media,
  organizations,
  shortLinks,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { registerShortLinkRoutes } from './short-links.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(rows),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('short links, anti-indexing robots & private chat OG preview (v2)', () => {
  const orgId = '00000000-0000-4000-8000-000000000001';
  const albumId = '00000000-0000-4000-8000-000000000010';
  const coverId = '00000000-0000-4000-8000-000000000030';

  it('serves Disallow: / at /robots.txt and preserves ?entry=share on /to 302 for albums & folders', async () => {
    const database = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        if (fields && 'code' in fields && 'targetType' in fields) {
          return createChain([
            { code: 'AbC123x', targetType: 'album', targetKey: 'spring-lookbook' },
          ]);
        }
        return createChain([{ id: orgId }]);
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const robotsRes = await app.inject({ method: 'GET', url: '/robots.txt' });
    expect(robotsRes.statusCode).toBe(200);
    expect(robotsRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(robotsRes.body).toBe('User-agent: *\nDisallow: /\n');

    const redirectAlbum = await app.inject({
      method: 'GET',
      url: '/to?code=AbC123x&lang=zh-CN',
    });
    expect(redirectAlbum.statusCode).toBe(302);
    expect(redirectAlbum.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(redirectAlbum.headers.location).toBe(
      'https://shop.example.com/albums/spring-lookbook?entry=share&lang=zh-CN',
    );

    const databaseFolder = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        if (fields && 'code' in fields && 'targetType' in fields) {
          return createChain([
            { code: 'Fld123y', targetType: 'folder', targetKey: 'Fold01' },
          ]);
        }
        return createChain([{ id: orgId }]);
      }),
    } as unknown as Database;

    const appFolder = buildApp();
    await appFolder.register(cookie);
    registerShortLinkRoutes(appFolder, {
      database: databaseFolder,
      publicBaseUrl: 'https://shop.example.com',
    });
    const redirectFolder = await appFolder.inject({
      method: 'GET',
      url: '/to?code=Fld123y',
    });
    expect(redirectFolder.statusCode).toBe(302);
    expect(redirectFolder.headers.location).toBe(
      'https://shop.example.com/folders/Fold01?entry=share',
    );

    await app.close();
    await appFolder.close();
  });

  it('injects escaped OG preview HTML for public albums and hides private/draft records and retired /products/:slug', async () => {
    let publicAlbumFound = true;

    const database = {
      select: vi.fn().mockImplementation(() => {
        let currentTable: unknown;
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            currentTable = table;
            return chain;
          },
          innerJoin: () => chain,
          leftJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          limit: () => {
            if (currentTable === organizations) return Promise.resolve([{ id: orgId }]);
            if (currentTable === albums) {
              return Promise.resolve(
                publicAlbumFound
                  ? [
                      {
                        id: albumId,
                        organizationId: orgId,
                        slug: 'summer-drop',
                        title: 'Summer <Drop> & "Sun"',
                        description: 'Fresh linen pieces & accessories.',
                        coverMediaId: coverId,
                        status: 'published',
                        visibility: 'public',
                        deletedAt: null,
                        expiresAt: null,
                      },
                    ]
                  : [],
              );
            }
            if (currentTable === media) {
              return Promise.resolve([{ id: coverId }]);
            }
            if (currentTable === storeSettings) {
              return Promise.resolve([
                { key: 'storeName', value: 'Studio Harbor' },
                { key: 'locale', value: 'en-US' },
              ]);
            }
            if (currentTable === shortLinks) {
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
          then: (resolve: (rows: unknown[]) => unknown) => {
            if (currentTable === storeSettings) {
              return Promise.resolve([{ key: 'storeName', value: 'Studio Harbor' }]).then(resolve);
            }
            return Promise.resolve([]).then(resolve);
          },
        };
        return chain;
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const albumRes = await app.inject({
      method: 'GET',
      url: '/albums/summer-drop',
    });
    expect(albumRes.statusCode).toBe(200);
    expect(albumRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(albumRes.headers['content-type']).toContain('text/html');
    expect(albumRes.body).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(albumRes.body).toContain(
      '<meta property="og:title" content="Summer &lt;Drop&gt; &amp; &quot;Sun&quot;" />',
    );
    expect(albumRes.body).toContain(
      `<meta property="og:image" content="https://shop.example.com/media/${coverId}/thumbnail" />`,
    );
    expect(albumRes.body).not.toContain('<script');

    publicAlbumFound = false;
    const privateAlbumRes = await app.inject({
      method: 'GET',
      url: '/albums/secret-vip',
    });
    expect(privateAlbumRes.statusCode).toBe(404);
    expect(privateAlbumRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(privateAlbumRes.body).not.toContain('secret-vip');
    expect(privateAlbumRes.body).not.toContain(coverId);

    const retiredProductRes = await app.inject({
      method: 'GET',
      url: '/products/legacy-sku',
    });
    expect(retiredProductRes.statusCode).toBe(404);

    await app.close();
  });

  it('rejects retired product/order target types on public short link creation', async () => {
    const database = {
      select: vi.fn().mockImplementation(() => createChain([])),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const productRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/short-links',
      payload: {
        targetType: 'product',
        targetKey: 'private-only-sku',
      },
    });
    expect(productRes.statusCode).toBe(400);

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/short-links',
      payload: {
        targetType: 'order',
        targetKey: '00000000-0000-4000-8000-000000000099',
      },
    });
    expect(orderRes.statusCode).toBe(400);

    await app.close();
  });
});
