import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

const { orgId, adminId } = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  adminId: '00000000-0000-4000-8000-000000000002',
}));

vi.mock('./auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth.js')>();
  return {
    ...actual,
    requirePermission: vi.fn().mockResolvedValue({
      id: adminId,
      organizationId: orgId,
      role: 'owner',
      displayName: 'Owner',
      email: 'owner@example.test',
    }),
    requireApprovedOperation: vi.fn().mockResolvedValue(true),
  };
});

import { buildApp } from '../app.js';
import {
  albumShareLinks,
  albums,
  apiIdempotencyRecords,
  auditLogs,
  organizations,
  shortLinks,
  taskQueueTasks,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { runAlbumExpirationTask } from './album-lifecycle.js';
import { registerAlbumRoutes } from './albums.js';
import {
  hasPrivateAlbumAccess,
  parseAccessSessionTokens,
  registerPrivateAlbumShareRoutes,
} from './private-album-shares.js';
import { registerShortLinkRoutes } from './short-links.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => promise,
    for: () => chain,
    set: () => chain,
    returning: () => promise,
    onConflictDoUpdate: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

describe('S15-16 private album share lifecycle & security hardening', () => {
  const albumIdA = '11111111-1111-4111-8111-111111111111';
  const albumIdB = '22222222-2222-4222-8222-222222222222';
  const shareIdA = '33333333-3333-4333-8333-333333333333';
  const shareIdB = '44444444-4444-4444-8444-444444444444';

  it('creates private share link without writing plaintext to short_links and rejects expired albums', async () => {
    const insertedTables: unknown[] = [];
    const insertedSharePayloads: Array<Record<string, unknown>> = [];
    let albumSelectCount = 0;

    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === albums) {
            albumSelectCount += 1;
            if (albumSelectCount === 1) {
              return createChain([
                { id: albumIdA, status: 'published', visibility: 'private' },
              ]);
            }
            return createChain([]);
          }
          return createChain([]);
        },
      })),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: (payload: Record<string, unknown>) => {
          insertedTables.push(table);
          if (table === albumShareLinks) {
            insertedSharePayloads.push(payload);
            return {
              returning: () =>
                Promise.resolve([
                  {
                    id: shareIdA,
                    expiresAt: payload.expiresAt,
                    createdAt: new Date(),
                  },
                ]),
            };
          }
          if (table === auditLogs) {
            return Promise.resolve([]);
          }
          return createChain([]);
        },
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(database),
      ),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerPrivateAlbumShareRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/albums/${albumIdA}/share-links`,
      headers: {
        origin: 'http://localhost:5173',
        'idempotency-key': 'idem-private-share-no-plaintext-cache-0001',
      },
      payload: { expiresAt },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json().data as { shortCode: string; url: string };
    expect(body.shortCode).toMatch(/^[0-9a-zA-Z]{6}$/);
    expect(body.url).toBe(`https://shop.example.com/to?code=${body.shortCode}`);
    expect(insertedTables).not.toContain(shortLinks);
    expect(insertedTables).not.toContain(apiIdempotencyRecords);
    expect(insertedSharePayloads[0]?.tokenHash).toBe(sha256(body.shortCode));

    const expiredRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/albums/${albumIdA}/share-links`,
      headers: { origin: 'http://localhost:5173' },
      payload: { expiresAt },
    });
    expect(expiredRes.statusCode).toBe(404);
    await app.close();
  });

  it('resolves private short codes directly via SHA-256 hash and blocks targetType=share on public short-links', async () => {
    const code = 'AbC123';
    let available = true;
    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === organizations) return createChain([{ id: orgId }]);
          if (table === shortLinks) return createChain([]);
          if (table === albumShareLinks) {
            return createChain(available ? [{ id: shareIdA }] : []);
          }
          return createChain([]);
        },
      })),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const createRejected = await app.inject({
      method: 'POST',
      url: '/api/v1/public/short-links',
      payload: { targetType: 'share', targetKey: code },
    });
    expect(createRejected.statusCode).toBe(400);

    const resolveOk = await app.inject({
      method: 'GET',
      url: `/api/v1/public/short-links/${code}`,
    });
    expect(resolveOk.statusCode).toBe(200);
    expect(resolveOk.json().data).toMatchObject({
      code,
      targetType: 'share',
      internalPath: `/shares/${code}`,
    });

    const redirectOk = await app.inject({
      method: 'GET',
      url: `/to?code=${code}`,
    });
    expect(redirectOk.statusCode).toBe(302);
    expect(redirectOk.headers.location).toBe(
      `https://shop.example.com/shares/${code}`,
    );

    available = false;
    const resolveMissing = await app.inject({
      method: 'GET',
      url: `/api/v1/public/short-links/${code}`,
    });
    expect(resolveMissing.statusCode).toBe(404);

    const redirectMissing = await app.inject({
      method: 'GET',
      url: `/to?code=${code}`,
    });
    expect(redirectMissing.statusCode).toBe(302);
    expect(redirectMissing.headers.location).toBe(
      'https://shop.example.com/unavailable',
    );
    await app.close();
  });

  it('revokes share links on expiration task, expiration extension, archived->draft, visibility_public, and guards password_later PATCH', async () => {
    const revokeAuditReasons: string[] = [];
    const expectedExpiry = new Date(Date.now() - 60_000);

    const expireDb = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: vi.fn().mockImplementation(() =>
            createChain([
              {
                id: albumIdA,
                organizationId: orgId,
                status: 'published',
                deletedAt: null,
                expiresAt: expectedExpiry,
              },
            ]),
          ),
          update: vi.fn().mockImplementation((table: unknown) => ({
            set: () => ({
              where: () => ({
                returning: () =>
                  Promise.resolve(
                    table === albums ? [{ id: albumIdA }] : [{ id: shareIdA }],
                  ),
              }),
            }),
          })),
          insert: vi.fn().mockImplementation((table: unknown) => ({
            values: (payload: { action?: string; summary?: { reason?: string } }) => {
              if (
                table === auditLogs &&
                payload.action === 'album_share.revoke_all' &&
                payload.summary?.reason
              ) {
                revokeAuditReasons.push(payload.summary.reason);
              }
              return createChain([]);
            },
          })),
        };
        return fn(tx);
      }),
    } as unknown as Database;

    await runAlbumExpirationTask({
      assertLease: async () => undefined,
      database: expireDb,
      task: {
        id: 't1',
        organizationId: orgId,
        kind: 'report',
        payload: {
          task: 'album-expiration',
          albumId: albumIdA,
          expiresAt: expectedExpiry.toISOString(),
        },
        status: 'running',
        attempts: 1,
        maxAttempts: 5,
        availableAt: new Date().toISOString(),
        leaseToken: 'lease-1',
        workerId: 'worker',
        leaseUntil: new Date(Date.now() + 30_000).toISOString(),
        idempotencyKey: 'idem-expire-1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
    expect(revokeAuditReasons).toContain('album_expired');

    // Now test PATCH password_later guard, expiration_extended, visibility_public, and archived -> draft
    let currentAlbumRow = {
      id: albumIdA,
      organizationId: orgId,
      status: 'published',
      visibility: 'private',
      expiresAt: new Date(Date.now() + 3_600_000),
    };
    const albumDb = {
      execute: vi.fn().mockResolvedValue([]),
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === albums) {
            // evaluateAndEnqueuePublicArrivals 仅查 { id: albums.id }，此处模拟已触发过公域通知
            if (projection && Object.keys(projection).length === 1 && 'id' in projection) {
              return createChain([]);
            }
            return createChain([currentAlbumRow]);
          }
          return createChain([]);
        },
      })),
      update: vi.fn().mockImplementation((table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === albums) {
              currentAlbumRow = { ...currentAlbumRow, ...patch };
              return createChain([currentAlbumRow]);
            }
            if (table === albumShareLinks) {
              return createChain([{ id: shareIdA }]);
            }
            if (table === taskQueueTasks) {
              return createChain([]);
            }
            return createChain([]);
          },
        }),
      })),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: (payload: { action?: string; summary?: { reason?: string } }) => {
          if (
            table === auditLogs &&
            payload.action === 'album_share.revoke_all' &&
            payload.summary?.reason
          ) {
            revokeAuditReasons.push(payload.summary.reason);
          }
          return createChain([]);
        },
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(albumDb),
      ),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerAlbumRoutes(app, albumDb, 'http://localhost:5173');

    const pwdLaterRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/albums/${albumIdA}`,
      headers: { origin: 'http://localhost:5173' },
      payload: { visibility: 'password_later' },
    });
    expect(pwdLaterRes.statusCode).toBe(400);
    expect(pwdLaterRes.json().error.code).toBe('VALIDATION_ERROR');

    const extendRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/albums/${albumIdA}`,
      headers: { origin: 'http://localhost:5173' },
      payload: {
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      },
    });
    expect(extendRes.statusCode).toBe(200);
    expect(revokeAuditReasons).toContain('expiration_extended');

    const publicRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/albums/${albumIdA}`,
      headers: { origin: 'http://localhost:5173' },
      payload: { visibility: 'public' },
    });
    expect(publicRes.statusCode).toBe(200);
    expect(revokeAuditReasons).toContain('visibility_public');

    currentAlbumRow.status = 'archived';
    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/albums/${albumIdA}/draft`,
      headers: { origin: 'http://localhost:5173' },
      payload: {},
    });
    expect(draftRes.statusCode).toBe(200);
    expect(revokeAuditReasons).toContain('album_draft');
    await app.close();
  });

  it('isolates multiple unlocked private albums inside album_share_access cookie without overwriting', async () => {
    const existingTokenA = 'A'.repeat(43);
    const futureExpiry = new Date(Date.now() + 5 * 86_400_000);
    let selectPhase = 0;

    const db = {
      select: vi.fn().mockImplementation(() => ({
        from: () => {
          selectPhase += 1;
          if (selectPhase === 1) {
            return createChain([
              {
                album_share_links: {
                  id: shareIdB,
                  organizationId: orgId,
                  albumId: albumIdB,
                  passwordHash: null,
                  expiresAt: futureExpiry,
                  revokedAt: null,
                  redeemedAt: null,
                },
                albums: {
                  id: albumIdB,
                  slug: 'privB1',
                  status: 'published',
                  visibility: 'private',
                  deletedAt: null,
                  expiresAt: null,
                },
              },
            ]);
          }
          return createChain([
            {
              albumId: albumIdA,
              accessSessionHash: sha256(existingTokenA),
              expiresAt: futureExpiry,
            },
          ]);
        },
      })),
      update: vi.fn().mockImplementation(() => ({
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      })),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: () =>
          table === auditLogs ? Promise.resolve([]) : createChain([]),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerPrivateAlbumShareRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database: db,
      publicBaseUrl: 'https://shop.example.com',
    });

    const redeemRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/share-link-access',
      headers: {
        origin: 'http://localhost:5173',
        cookie: `album_share_access=${existingTokenA}`,
      },
      payload: { token: 'B12345' },
    });
    expect(redeemRes.statusCode).toBe(200);
    const setCookieHeader = redeemRes.headers['set-cookie'];
    const rawSetCookie = Array.isArray(setCookieHeader)
      ? setCookieHeader[0] ?? ''
      : setCookieHeader ?? '';
    const match = /album_share_access=([^;]+)/.exec(rawSetCookie);
    expect(match?.[1]).toBeTruthy();
    const tokens = parseAccessSessionTokens(decodeURIComponent(match![1]!));
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toBe(existingTokenA);
    expect(tokens[1]).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Verify hasPrivateAlbumAccess parses both single and multi-token cookies cleanly
    const allowed = await hasPrivateAlbumAccess(
      {
        select: vi.fn().mockImplementation(() => ({
          from: () => createChain([{ id: shareIdA }]),
        })),
      } as unknown as Database,
      { cookies: { album_share_access: tokens.join('.') } } as never,
      albumIdA,
    );
    expect(allowed).toBe(true);
    await app.close();
  });
});
