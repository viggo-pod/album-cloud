import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import {
  albumShareLinks,
  recycleBinItems,
  schema,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { StorageAdapter } from '../infra/storage.js';
import { registerAlbumRoutes } from './albums.js';
import {
  buildFolderBreadcrumbs,
  buildFolderTreeIndex,
  collectSubtreeFolderIds,
  computeFolderDepth,
  computeSubtreeHeight,
  isDescendantOrSelf,
  registerFolderRoutes,
  type FolderTreeNode,
} from './folders.js';

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../db/migrations', import.meta.url),
);
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');

describe('v2 folder tree pure graph algorithms', () => {
  const sampleNodes: FolderTreeNode[] = [
    { id: 'f1', parentId: null, slug: 'Root01', name: '2026春夏' },
    { id: 'f2', parentId: 'f1', slug: 'Sub002', name: 'Toys' },
    { id: 'f3', parentId: 'f2', slug: 'Leaf03', name: 'Plush' },
    { id: 'f4', parentId: 'f1', slug: 'Sub004', name: 'Bags' },
    { id: 'f5', parentId: null, slug: 'Root05', name: 'Archive' },
  ];

  it('computes depths, subtree heights, breadcrumbs, descendants, and cycle checks accurately', () => {
    const tree = buildFolderTreeIndex(sampleNodes);

    expect(computeFolderDepth(tree.parentById, 'f1')).toBe(1);
    expect(computeFolderDepth(tree.parentById, 'f2')).toBe(2);
    expect(computeFolderDepth(tree.parentById, 'f3')).toBe(3);
    expect(computeFolderDepth(tree.parentById, 'f5')).toBe(1);

    expect(computeSubtreeHeight(tree.childrenById, 'f1')).toBe(3);
    expect(computeSubtreeHeight(tree.childrenById, 'f2')).toBe(2);
    expect(computeSubtreeHeight(tree.childrenById, 'f3')).toBe(1);
    expect(computeSubtreeHeight(tree.childrenById, 'f5')).toBe(1);

    expect(isDescendantOrSelf(tree.parentById, 'f1', 'f1')).toBe(true);
    expect(isDescendantOrSelf(tree.parentById, 'f3', 'f1')).toBe(true);
    expect(isDescendantOrSelf(tree.parentById, 'f1', 'f3')).toBe(false);
    expect(isDescendantOrSelf(tree.parentById, 'f5', 'f1')).toBe(false);
    expect(isDescendantOrSelf(tree.parentById, null, 'f1')).toBe(false);

    expect(buildFolderBreadcrumbs(tree.nodeById, null)).toEqual([]);
    expect(buildFolderBreadcrumbs(tree.nodeById, 'f3')).toEqual([
      { id: 'f1', slug: 'Root01', name: '2026春夏' },
      { id: 'f2', slug: 'Sub002', name: 'Toys' },
      { id: 'f3', slug: 'Leaf03', name: 'Plush' },
    ]);

    expect(new Set(collectSubtreeFolderIds(tree.childrenById, 'f1'))).toEqual(
      new Set(['f1', 'f2', 'f3', 'f4']),
    );
  });

  it('terminates safely even if given corrupted cyclic parent references', () => {
    const cyclic = buildFolderTreeIndex([
      { id: 'a', parentId: 'b', slug: 'Cyc001', name: 'A' },
      { id: 'b', parentId: 'a', slug: 'Cyc002', name: 'B' },
    ]);
    expect(computeFolderDepth(cyclic.parentById, 'a')).toBe(2);
    expect(computeSubtreeHeight(cyclic.childrenById, 'a')).toBe(2);
    expect(isDescendantOrSelf(cyclic.parentById, 'b', 'a')).toBe(true);
    expect(buildFolderBreadcrumbs(cyclic.nodeById, 'a')).toHaveLength(2);
    expect(new Set(collectSubtreeFolderIds(cyclic.childrenById, 'a'))).toEqual(
      new Set(['a', 'b']),
    );
  });
});

describe('v2 folder & directory route guards', () => {
  it('enforces authentication and CSRF origin checks before database access', async () => {
    const app = buildApp({
      appOrigin: 'http://localhost:5173',
      database: {} as Database,
      publicBaseUrl: 'http://localhost:5173',
    });

    const unauthDir = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/directory',
    });
    expect(unauthDir.statusCode).toBe(401);

    const csrfFolderCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/folders',
      headers: { origin: 'https://evil.example.test' },
      payload: { name: 'Bad Origin' },
    });
    expect(csrfFolderCreate.statusCode).toBe(403);

    const csrfBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/directory/batch',
      headers: { origin: 'https://evil.example.test' },
      payload: { action: 'delete', items: [] },
    });
    expect(csrfBatch.statusCode).toBe(403);

    await app.close();
  });
});

describe('v2 folder & directory live PostgreSQL integration', () => {
  const liveTestDbUrl = process.env.V2_FOLDER_TEST_DATABASE_URL;
  const runLivePg = liveTestDbUrl ? it : it.skip;

  runLivePg(
    'supports 8-level tree CRUD, cycle/depth guards, breadcrumbs, batch move/delete, share revocation, and R2 edge cleanup',
    async () => {
      const client = postgres(liveTestDbUrl!, { max: 1 });
      const db = drizzle(client, { schema }) as unknown as Database;
      const deleteObj = vi.fn().mockResolvedValue(undefined);
      const deletePrefix = vi.fn().mockResolvedValue(undefined);
      const storage = {
        exists: vi.fn().mockResolvedValue(false),
        copyObject: vi.fn().mockResolvedValue(undefined),
        delete: deleteObj,
        deletePrefix,
      } as unknown as StorageAdapter;

      const app = buildApp();
      await app.register(cookie);
      registerFolderRoutes(app, db, 'http://localhost:5173', {
        storage,
        r2PublicWorkerOrigin: 'https://media.example.test',
        publicBaseUrl: 'https://album.example.test',
      });
      registerAlbumRoutes(app, db, 'http://localhost:5173', {
        storage,
        r2PublicWorkerOrigin: 'https://media.example.test',
        publicBaseUrl: 'https://album.example.test',
      });

      try {
        // 运行全套 0000..0019 迁移
        const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')) as {
          entries: Array<{ idx: number; tag: string }>;
        };
        for (const entry of journal.entries) {
          const content = readFileSync(
            join(MIGRATIONS_DIR, `${entry.tag}.sql`),
            'utf8',
          );
          const statements = content
            .split('--> statement-breakpoint')
            .map((part) => part.trim())
            .filter(Boolean);
          await client.begin(async (tx) => {
            for (const stmt of statements) {
              await tx.unsafe(stmt);
            }
          });
        }

        // 创建组织、Owner 管理员、有效会话 Cookie 及已发布测试媒资
        const [org] = await client<Array<{ id: string }>>`
          INSERT INTO "organizations" ("name") VALUES ('v2-folder-test-org') RETURNING id
        `;
        const orgId = org!.id;

        const adminUserId = '00000000-0000-4000-8000-000000000099';
        const sessionToken = randomBytes(24).toString('base64url');
        const tokenHash = createHash('sha256').update(sessionToken).digest('hex');
        await client`
          INSERT INTO "sessions" ("admin_user_id", "organization_id", "token_hash", "expires_at")
          VALUES (${adminUserId}, ${orgId}, ${tokenHash}, now() + interval '1 day')
        `;

        const [mediaRow] = await client<Array<{ id: string }>>`
          INSERT INTO "media" (
            "organization_id", "storage_key", "original_name", "mime_type",
            "byte_size", "width", "height", "sha256", "processing_status", "publication_status"
          ) VALUES (
            ${orgId}, 'media/11111111-1111-4111-8111-111111111111/original.jpg',
            'cover.jpg', 'image/jpeg', 2048, 800, 800, 'sha-folder-test-1', 'ready', 'published'
          ) RETURNING id
        `;
        const coverMediaId = mediaRow!.id;

        const authHeaders = {
          origin: 'http://localhost:5173',
          cookie: `album_session=${sessionToken}`,
        };

        // 1. 连续创建 8 级嵌套文件夹（第 8 级成功，第 9 级被拦截）
        const chainIds: string[] = [];
        for (let level = 1; level <= 8; level += 1) {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: {
              parentId: level === 1 ? null : chainIds[level - 2],
              name: `Level-${level}`,
              visibility: 'public',
            },
          });
          expect(res.statusCode).toBe(201);
          expect(res.json().data.depth).toBe(level);
          chainIds.push(res.json().data.id);
        }

        const level9Res = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/folders',
          headers: authHeaders,
          payload: {
            parentId: chainIds[7],
            name: 'Level-9-Forbidden',
          },
        });
        expect(level9Res.statusCode).toBe(400);
        expect(level9Res.json().error.code).toBe('FOLDER_MAX_DEPTH_EXCEEDED');

        // 2. 防循环移动：自身与子孙目录均返回 FOLDER_CYCLE_DETECTED
        const selfCycleRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/folders/${chainIds[0]}`,
          headers: authHeaders,
          payload: { parentId: chainIds[0] },
        });
        expect(selfCycleRes.statusCode).toBe(400);
        expect(selfCycleRes.json().error.code).toBe('FOLDER_CYCLE_DETECTED');

        const descendantCycleRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/folders/${chainIds[1]}`,
          headers: authHeaders,
          payload: { parentId: chainIds[4] },
        });
        expect(descendantCycleRes.statusCode).toBe(400);
        expect(descendantCycleRes.json().error.code).toBe('FOLDER_CYCLE_DETECTED');

        // 3. 子树高度越界校验：高度 3 的子树不可移入深度 6（6+3=9>8），可移入深度 5（5+3=8）
        const treeRootA = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { name: 'Subtree-A', visibility: 'public', isPinned: true },
          })
        ).json().data.id as string;
        const treeChildB = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { parentId: treeRootA, name: 'Subtree-B', visibility: 'public' },
          })
        ).json().data.id as string;
        const treeLeafC = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { parentId: treeChildB, name: 'Subtree-C', visibility: 'public' },
          })
        ).json().data.id as string;

        const overflowMove = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/folders/${treeRootA}`,
          headers: authHeaders,
          payload: { parentId: chainIds[5] }, // depth 6 + height 3 = 9
        });
        expect(overflowMove.statusCode).toBe(400);
        expect(overflowMove.json().error.code).toBe('FOLDER_MAX_DEPTH_EXCEEDED');

        // 4. 在文件夹下创建公开相册并验证目录面包屑、隐式封面、置顶排序与详情子孙计数
        const albumInLeafRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: authHeaders,
          payload: {
            folderId: treeLeafC,
            title: 'Leaf Album',
            visibility: 'public',
            coverMediaId,
            isPinned: true,
          },
        });
        expect(albumInLeafRes.statusCode).toBe(201);
        const leafAlbumId = albumInLeafRes.json().data.id as string;
        await client`
          UPDATE "albums" SET "status" = 'published' WHERE id = ${leafAlbumId}
        `;

        const dirLeafRes = await app.inject({
          method: 'GET',
          url: `/api/v1/admin/directory?parentId=${treeLeafC}`,
          headers: authHeaders,
        });
        expect(dirLeafRes.statusCode).toBe(200);
        const dirLeaf = dirLeafRes.json().data;
        expect(dirLeaf.depth).toBe(3);
        expect(dirLeaf.breadcrumbs.map((b: { name: string }) => b.name)).toEqual([
          'Subtree-A',
          'Subtree-B',
          'Subtree-C',
        ]);
        expect(dirLeaf.albums).toHaveLength(1);
        expect(dirLeaf.albums[0].id).toBe(leafAlbumId);
        expect(dirLeaf.albums[0].cover.id).toBe(coverMediaId);
        expect(dirLeaf.rootAlbumCount).toBe(0);

        const folderDetailRes = await app.inject({
          method: 'GET',
          url: `/api/v1/admin/folders/${treeRootA}`,
          headers: authHeaders,
        });
        expect(folderDetailRes.statusCode).toBe(200);
        expect(folderDetailRes.json().data).toMatchObject({
          descendantFolderCount: 2,
          descendantAlbumCount: 1,
          subfolderCount: 1,
          albumCount: 0,
        });

        // 5. 批量移动（部分失败容错）：合法相册成功移至根目录，成环文件夹记入 failed
        const rootAlbumRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: authHeaders,
          payload: { folderId: treeRootA, title: 'Batch Move Album' },
        });
        const movableAlbumId = rootAlbumRes.json().data.id as string;

        const partialBatchMove = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/directory/batch',
          headers: authHeaders,
          payload: {
            action: 'move',
            targetFolderId: treeChildB,
            items: [
              { kind: 'folder', id: treeRootA }, // cycle!
              { kind: 'album', id: movableAlbumId }, // valid!
            ],
          },
        });
        expect(partialBatchMove.statusCode).toBe(200);
        expect(partialBatchMove.json().data).toMatchObject({
          succeededCount: 1,
          failedCount: 1,
          succeeded: [{ kind: 'album', id: movableAlbumId }],
          failed: [
            { kind: 'folder', id: treeRootA, code: 'FOLDER_CYCLE_DETECTED' },
          ],
        });

        // 6. 父子同时选中批量移动到深度 7（分离后各为高度 1，7+1=8 应成功）
        const jointMove = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/directory/batch',
          headers: authHeaders,
          payload: {
            action: 'move',
            targetFolderId: chainIds[6], // depth 7
            items: [
              { kind: 'folder', id: treeChildB },
              { kind: 'folder', id: treeLeafC },
            ],
          },
        });
        expect(jointMove.statusCode).toBe(200);
        expect(jointMove.json().data.succeededCount).toBe(2);
        expect(jointMove.json().data.failedCount).toBe(0);

        // 7. 将公开文件夹移至 hidden 父夹下，验证 R2 公开前缀立即被撤销清理
        const hiddenRootId = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { name: 'Hidden Vault', visibility: 'hidden' },
          })
        ).json().data.id as string;

        deletePrefix.mockClear();
        const moveIntoHidden = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/folders/${treeLeafC}`,
          headers: authHeaders,
          payload: { parentId: hiddenRootId },
        });
        expect(moveIntoHidden.statusCode).toBe(200);
        expect(deletePrefix).toHaveBeenCalledWith(
          'public/media/11111111-1111-4111-8111-111111111111',
        );

        // 8. 软删除文件夹（含活跃私密分享链）应级联将子文件夹与下属相册入回收站并吊销分享链
        await client`
          INSERT INTO "album_share_links" (
            "organization_id", "target_type", "target_id", "folder_id", "token_hash", "expires_at"
          ) VALUES (
            ${orgId}, 'folder', ${hiddenRootId}, ${hiddenRootId}, 'folder-share-hash-1', now() + interval '7 days'
          )
        `;

        const deleteRes = await app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/folders/${hiddenRootId}`,
          headers: authHeaders,
        });
        expect(deleteRes.statusCode).toBe(200);
        expect(deleteRes.json().data).toMatchObject({
          ok: true,
          deletedFolderCount: 2, // hiddenRootId + treeLeafC
          deletedAlbumCount: 1, // leafAlbumId
        });

        const revokedLinks = await db
          .select({ revokedAt: albumShareLinks.revokedAt })
          .from(albumShareLinks)
          .where(eq(albumShareLinks.folderId, hiddenRootId));
        expect(revokedLinks[0]?.revokedAt).toBeInstanceOf(Date);

        const recycleRows = await db
          .select({
            resourceType: recycleBinItems.resourceType,
            resourceId: recycleBinItems.resourceId,
          })
          .from(recycleBinItems)
          .where(eq(recycleBinItems.organizationId, orgId));
        expect(
          recycleRows.map((r) => `${r.resourceType}:${r.resourceId}`).sort(),
        ).toEqual(
          [
            `folder:${hiddenRootId}`,
            `folder:${treeLeafC}`,
            `album:${leafAlbumId}`,
          ].sort(),
        );

        // 9. 向已软删文件夹下新建相册应被拒绝（400）
        const createUnderDeletedRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: authHeaders,
          payload: { folderId: hiddenRootId, title: 'Should Fail' },
        });
        expect(createUnderDeletedRes.statusCode).toBe(400);

        // 10. 安全审计回归：将含私密相册的文件夹移入 hidden 目录必须级联吊销相册与子夹私链，并阻断已兑换 Cookie 访问
        const pubParentForPriv = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { name: 'Priv Host Parent', visibility: 'public' },
          })
        ).json().data.id as string;
        const hiddenVault2 = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/folders',
            headers: authHeaders,
            payload: { name: 'Hidden Vault 2', visibility: 'hidden' },
          })
        ).json().data.id as string;
        const privAlbumRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: authHeaders,
          payload: {
            folderId: pubParentForPriv,
            title: 'Private Inside Folder',
            visibility: 'private',
          },
        });
        const privAlbumId = privAlbumRes.json().data.id as string;
        const privAlbumSlug = privAlbumRes.json().data.slug as string;
        const redeemedSessionToken = randomBytes(32).toString('base64url');
        const redeemedSessionHash = createHash('sha256')
          .update(redeemedSessionToken)
          .digest('hex');
        await client`
          UPDATE "albums" SET "status" = 'published' WHERE id = ${privAlbumId}
        `;
        await client`
          INSERT INTO "album_share_links" (
            "organization_id", "target_type", "target_id", "album_id",
            "token_hash", "access_session_hash", "redeemed_at", "expires_at"
          ) VALUES (
            ${orgId}, 'album', ${privAlbumId}, ${privAlbumId},
            'priv-album-token-hash-1', ${redeemedSessionHash}, now(), now() + interval '7 days'
          )
        `;

        // 移入 hiddenVault2 前持有效私密 Cookie 可访问；移入后分享链被吊销且公域接口直接返回 404
        const beforeMovePriv = await app.inject({
          method: 'GET',
          url: `/api/v1/public/albums/${privAlbumSlug}`,
          headers: { cookie: `album_share_access=${redeemedSessionToken}` },
        });
        expect(beforeMovePriv.statusCode).toBe(200);

        const moveHostToHidden = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/folders/${pubParentForPriv}`,
          headers: authHeaders,
          payload: { parentId: hiddenVault2 },
        });
        expect(moveHostToHidden.statusCode).toBe(200);

        const privLinkAfterMove = await db
          .select({ revokedAt: albumShareLinks.revokedAt })
          .from(albumShareLinks)
          .where(eq(albumShareLinks.albumId, privAlbumId));
        expect(privLinkAfterMove[0]?.revokedAt).toBeInstanceOf(Date);

        const afterMovePriv = await app.inject({
          method: 'GET',
          url: `/api/v1/public/albums/${privAlbumSlug}`,
          headers: { cookie: `album_share_access=${redeemedSessionToken}` },
        });
        expect(afterMovePriv.statusCode).toBe(404);

        // 11. 首次公域曝光回归：hidden 目录内已发布公开相册经 batch move 移回根目录后，自动触发订阅提醒并回填 public_first_published_at
        const hiddenStagingAlbumRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/albums',
          headers: authHeaders,
          payload: {
            folderId: hiddenVault2,
            title: 'Staged In Hidden',
            visibility: 'public',
          },
        });
        const stagedAlbumId = hiddenStagingAlbumRes.json().data.id as string;
        await client`
          UPDATE "albums" SET "status" = 'published', "public_first_published_at" = NULL WHERE id = ${stagedAlbumId}
        `;
        const moveOutToRoot = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/directory/batch',
          headers: authHeaders,
          payload: {
            action: 'move',
            targetFolderId: null,
            items: [{ kind: 'album', id: stagedAlbumId }],
          },
        });
        expect(moveOutToRoot.statusCode).toBe(200);
        const [claimedRow] = await client<Array<{ public_first_published_at: Date | string | null }>>`
          SELECT public_first_published_at FROM "albums" WHERE id = ${stagedAlbumId}
        `;
        expect(claimedRow?.public_first_published_at).toBeTruthy();
        expect(
          Number.isFinite(
            new Date(String(claimedRow?.public_first_published_at)).getTime(),
          ),
        ).toBe(true);
      } finally {
        await app.close();
        await client.end();
      }
    },
  );
});
