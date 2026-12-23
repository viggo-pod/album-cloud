import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';

const apps: ReturnType<typeof buildApp>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('health routes', () => {
  it('reports that the process is alive', async () => {
    const app = buildApp();
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/health/live' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('reports unavailable when a dependency is not ready', async () => {
    const app = buildApp({ isReady: async () => false });
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });
  });

  it('reports unavailable when a dependency check fails', async () => {
    const app = buildApp({
      isReady: async () => {
        throw new Error('Database unavailable');
      },
    });
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });
  });

  it('aligns Fastify POST bodyLimit with maxUploadBytes and defaults to 128 MiB', async () => {
    const defaultApp = buildApp();
    apps.push(defaultApp);
    expect(defaultApp.initialConfig.bodyLimit).toBe(128 * 1024 * 1024);

    const configuredApp = buildApp({ maxUploadBytes: 3 * 1024 * 1024 });
    apps.push(configuredApp);
    configuredApp.post('/__probe-body-limit', async (request) => ({
      length: JSON.stringify(request.body).length,
    }));

    const accepted = await configuredApp.inject({
      method: 'POST',
      url: '/__probe-body-limit',
      payload: { data: 'a'.repeat(2 * 1024 * 1024 + 512) },
    });
    expect(accepted.statusCode).toBe(200);

    const rejected = await configuredApp.inject({
      method: 'POST',
      url: '/__probe-body-limit',
      payload: { data: 'a'.repeat(3 * 1024 * 1024 + 512) },
    });
    expect(rejected.statusCode).toBe(413);
  });
});
