import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { API_MANIFEST, apiPaths } from '@album-cloud/contracts';

import { buildApp } from './app.js';
import { hasGatewayManifestEntry, registerApiGateway } from './gateway.js';

describe('API Gateway', () => {
  it('mounts health probes with standard gateway security headers', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: apiPaths.health.live });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    await app.close();
  });

  it('keeps API_MANIFEST unique and 1-to-1 synchronized with actual mounted Fastify routes', async () => {
    const seenIds = new Set<string>();
    const manifestPairs = new Set<string>();

    for (const item of API_MANIFEST) {
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      const pair = `${item.method} ${item.path}`;
      expect(manifestPairs.has(pair)).toBe(false);
      manifestPairs.add(pair);
      expect(hasGatewayManifestEntry(item.method, item.path)).toBe(true);
    }

    const mountedPairs = new Set<string>();
    const app = Fastify({ logger: false });
    app.addHook('onRoute', (routeOptions) => {
      const methods = Array.isArray(routeOptions.method)
        ? routeOptions.method
        : [routeOptions.method];
      for (const method of methods) {
        const upper = String(method).toUpperCase();
        if (upper === 'HEAD') continue;
        mountedPairs.add(`${upper} ${routeOptions.url}`);
      }
    });
    registerApiGateway(app, {
      appOrigin: 'http://localhost:5173',
      database: {} as never,
      mediaRoot: '/tmp/v2-gateway-manifest-sync',
      maxUploadBytes: 1024 * 1024,
    });
    await app.ready();

    const missingInManifest = Array.from(mountedPairs).filter(
      (pair) => !manifestPairs.has(pair),
    );
    const ghostInManifest = Array.from(manifestPairs).filter(
      (pair) => !mountedPairs.has(pair),
    );
    expect(missingInManifest).toEqual([]);
    expect(ghostInManifest).toEqual([]);
    expect(API_MANIFEST.length).toBe(mountedPairs.size);
    await app.close();
  });

  it('returns 404 for all removed v1 legacy e-commerce, social, and image-search endpoints', async () => {
    const app = buildApp({
      appOrigin: 'http://localhost:5173',
      database: {} as never,
      mediaRoot: '/tmp/v2-gateway-test-media',
      maxUploadBytes: 1024 * 1024,
    });
    const removedRoutes: Array<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string }> = [
      { method: 'GET', url: '/api/v1/public/products' },
      { method: 'POST', url: '/api/v1/public/products/image-search' },
      { method: 'GET', url: '/api/v1/public/categories' },
      { method: 'POST', url: '/api/v1/public/orders' },
      { method: 'POST', url: '/api/v1/public/leads' },
      { method: 'POST', url: '/api/v1/public/comments' },
      { method: 'PUT', url: '/api/v1/public/reactions/album/00000000-0000-4000-8000-000000000001' },
      { method: 'GET', url: '/api/v1/social/me' },
      { method: 'GET', url: '/api/v1/admin/products' },
      { method: 'GET', url: '/api/v1/admin/orders' },
      { method: 'GET', url: '/api/v1/admin/coupons' },
      { method: 'GET', url: '/api/v1/admin/leads' },
      { method: 'GET', url: '/api/v1/admin/comments' },
      { method: 'GET', url: '/api/v1/admin/pricing-groups' },
      { method: 'POST', url: '/api/v1/admin/catalog-imports/preview' },
      { method: 'POST', url: '/api/v1/admin/media/similar' },
      { method: 'GET', url: '/api/v1/admin/media/folders' },
      { method: 'POST', url: '/api/v1/webhooks/stripe' },
      { method: 'POST', url: '/api/v1/admin/auth/logout' },
      { method: 'POST', url: '/api/v1/admin/auth/change-password' },
    ];
    for (const route of removedRoutes) {
      const res = await app.inject(route);
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(404);
    }
    await app.close();
  });
});
