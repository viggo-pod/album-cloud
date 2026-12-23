import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

const { orgId, adminId } = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  adminId: '00000000-0000-4000-8000-000000000002',
}));
const albumId = '11111111-1111-4111-8111-111111111111';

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

vi.mock('./settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./settings.js')>();
  return {
    ...actual,
    isFeatureEnabled: vi.fn().mockResolvedValue(true),
  };
});

import { buildApp } from '../app.js';
import {
  albumItems,
  albums,
  auditLogs,
  folders,
  media,
  recycleBinItems,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { StorageAdapter } from '../infra/storage.js';
import { registerAlbumRoutes } from './albums.js';
import { registerStorageLifecycleRoutes } from './storage-lifecycle.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: () => chain,
    for: () => promise,
    set: () => chain,
    returning: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('v2 album, folder, and media lifecycle closure routes', () => {
  it('forces restored album, folder, and media items from recycle bin into expected status', async () => {
    const futurePurgeAt = new Date(Date.now() + 86_400_000);
    const recycleIds = {
      album: '33333333-3333-4333-8333-333333333331',
      folder: '33333333-3333-4333-8333-333333333332',
      media: '33333333-3333-4333-8333-333333333333',
    };
    const resourceIds = {
      album: '44444444-4444-4444-8444-444444444441',
      folder: '44444444-4444-4444-8444-444444444442',
      media: '44444444-4444-4444-8444-444444444443',
    };

    for (const resourceType of ['album', 'folder', 'media'] as const) {
      const updatePayloads: Array<{ table: unknown; values: unknown }> = [];
      const recycleRow = {
        id: recycleIds[resourceType],
        organizationId: orgId,
        resourceType,
        resourceId: resourceIds[resourceType],
        status: 'trashed',
        purgeAt: futurePurgeAt,
        originalState: {
          status: 'published',
          processingStatus: 'ready',
        },
      };

      const database = {
        transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
          let selectCall = 0;
          const tx = {
            execute: vi.fn().mockResolvedValue([]),
            select: vi.fn().mockImplementation(() => {
              selectCall += 1;
              if (selectCall === 1) {
                return createChain([recycleRow]);
              }
              if (resourceType === 'folder') {
                if (selectCall === 2) {
                  return createChain([
                    {
                      id: resourceIds.folder,
                      parentId: '99999999-9999-4999-8999-999999999999',
                      slug: 'Fol001',
                    },
                  ]);
                }
                // selectCall === 3 (parentRow deleted/missing -> null), selectCall === 4 (no slug conflict)
                return createChain([]);
              }
              if (resourceType === 'media') {
                return createChain([
                  {
                    id: resourceIds.media,
                    storageKey: 'org/media/asset/original.png',
                    kind: 'image',
                  },
                ]);
              }
              return createChain([]);
            }),
            update: vi.fn().mockImplementation((table: unknown) => ({
              set: (values: unknown) => {
                updatePayloads.push({ table, values });
                if (table === albums) {
                  return createChain([
                    { id: resourceIds.album, organizationId: orgId },
                  ]);
                }
                if (table === folders) {
                  return createChain([{ id: resourceIds.folder }]);
                }
                return createChain([]);
              },
            })),
            insert: vi.fn().mockImplementation(() => ({
              values: vi.fn().mockResolvedValue([]),
            })),
          };
          return fn(tx);
        }),
      } as unknown as Database;

      const storage = {
        exists: vi.fn().mockResolvedValue(true),
      } as unknown as StorageAdapter;

      const app = buildApp();
      await app.register(cookie);
      registerStorageLifecycleRoutes(app, {
        appOrigin: 'http://localhost:5173',
        database,
        mediaRoot: '/tmp/test-media',
        storage,
      });

      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/storage/recycle-bin/${recycleIds[resourceType]}/restore`,
        headers: { origin: 'http://localhost:5173' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({
        id: resourceIds[resourceType],
        resourceType,
        status: resourceType === 'folder' ? 'hidden' : 'archived',
      });

      const targetTable =
        resourceType === 'album'
          ? albums
          : resourceType === 'folder'
            ? folders
            : media;
      const resourceUpdate = updatePayloads.find(
        (entry) => entry.table === targetTable,
      );
      expect(resourceUpdate?.values).toMatchObject(
        resourceType === 'media'
          ? { publicationStatus: 'archived', deletedAt: null }
          : resourceType === 'folder'
            ? { deletedAt: null, parentId: null, visibility: 'hidden' }
            : { status: 'archived', deletedAt: null },
      );
      const binUpdate = updatePayloads.find(
        (entry) => entry.table === recycleBinItems,
      );
      expect(binUpdate?.values).toMatchObject({ status: 'restored' });

      await app.close();
    }
  });

  it('cleans R2 public prefix when archiving an album via registerAlbumRoutes', async () => {
    const mediaId = '33333333-3333-4333-8333-333333333333';
    const deletePrefix = vi.fn().mockResolvedValue(undefined);
    const deleteObj = vi.fn().mockResolvedValue(undefined);
    const auditWrites: unknown[] = [];

    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === albums) {
            if (projection && 'coverMediaId' in projection && !('itemMediaId' in projection)) {
              return createChain([{ coverMediaId: mediaId }]);
            }
            if (projection && 'status' in projection) {
              return createChain([
                {
                  status: 'published',
                  visibility: 'public',
                  expiresAt: null,
                },
              ]);
            }
            return createChain([]);
          }
          if (table === albumItems) {
            return createChain([{ mediaId }]);
          }
          if (table === media) {
            return createChain([
              {
                id: mediaId,
                organizationId: orgId,
                kind: 'image',
                storageKey: `media/${mediaId}/original.jpg`,
                publicationStatus: 'published',
                processingStatus: 'ready',
                deletedAt: null,
              },
            ]);
          }
          if (table === folders || table === storeSettings) {
            return createChain([]);
          }
          return createChain([]);
        },
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: vi.fn().mockImplementation(() => createChain([])),
          update: vi.fn().mockImplementation((table: unknown) => ({
            set: () => ({
              where: () => ({
                returning: () =>
                  Promise.resolve(
                    table === albums
                      ? [
                          {
                            id: albumId,
                            organizationId: orgId,
                            status: 'archived',
                            visibility: 'public',
                            expiresAt: null,
                          },
                        ]
                      : [],
                  ),
              }),
            }),
          })),
          insert: vi.fn().mockImplementation((table: unknown) => ({
            values: vi.fn().mockImplementation(async (val: unknown) => {
              if (table === auditLogs) auditWrites.push(val);
              return [];
            }),
          })),
        };
        return fn(tx);
      }),
    } as unknown as Database;

    const storage = {
      exists: vi.fn().mockResolvedValue(false),
      copyObject: vi.fn().mockResolvedValue(undefined),
      delete: deleteObj,
      deletePrefix,
    } as unknown as StorageAdapter;

    const app = buildApp();
    await app.register(cookie);
    registerAlbumRoutes(app, database, 'http://localhost:5173', {
      storage,
      r2PublicWorkerOrigin: 'https://media.example.test',
      publicBaseUrl: 'https://album.example.test',
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/albums/${albumId}/archive`,
      headers: { origin: 'http://localhost:5173' },
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(deleteObj).toHaveBeenCalledWith(`public/media/${mediaId}/thumbnail.webp`);
    expect(deleteObj).toHaveBeenCalledWith(`public/media/${mediaId}/medium.webp`);
    expect(deletePrefix).toHaveBeenCalledWith(`public/media/${mediaId}`);
    expect(auditWrites).toHaveLength(1);

    await app.close();
  });
});
