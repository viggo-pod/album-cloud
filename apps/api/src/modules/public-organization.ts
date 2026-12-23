import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { albums, folders, organizations } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  albumFolderChainIsPublicSql,
  albumNotExpired,
  folderChainIsPublicSql,
} from './album-lifecycle.js';

export interface PublicOrganizationState {
  organizationId: string | null;
  hasPublicCatalog: boolean;
}

/**
 * 统一解析公开站点的目标组织与对外开店状态：
 * 1. 若存在已发布公开相册或公开文件夹（且祖先链均公开未删）的组织，优先定位该已开店组织（兼容多组织切换后的公开归属）；
 * 2. 若所有组织均没有任何已发布公开内容，则标记 hasPublicCatalog=false，避免空站点暴露测试/种子组织店名。
 */
export async function resolvePublicOrganizationState(
  database: Database,
): Promise<PublicOrganizationState> {
  const [firstOrganization] = await database
    .select({ id: organizations.id })
    .from(organizations)
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (!firstOrganization) {
    return { organizationId: null, hasPublicCatalog: false };
  }

  // 查询任一包含已发布公开相册或公开文件夹的组织（按组织创建时间稳定排序）
  const [activePublicAlbumOrg] = await database
    .select({ organizationId: albums.organizationId })
    .from(albums)
    .innerJoin(organizations, eq(albums.organizationId, organizations.id))
    .where(
      and(
        isNull(albums.deletedAt),
        eq(albums.status, 'published'),
        eq(albums.visibility, 'public'),
        albumNotExpired(),
        albumFolderChainIsPublicSql(),
      ),
    )
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (activePublicAlbumOrg) {
    return {
      organizationId: activePublicAlbumOrg.organizationId,
      hasPublicCatalog: true,
    };
  }

  const [activePublicFolderOrg] = await database
    .select({ organizationId: folders.organizationId })
    .from(folders)
    .innerJoin(organizations, eq(folders.organizationId, organizations.id))
    .where(
      and(
        isNull(folders.deletedAt),
        eq(folders.visibility, 'public'),
        folderChainIsPublicSql(folders.id),
      ),
    )
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (activePublicFolderOrg) {
    return {
      organizationId: activePublicFolderOrg.organizationId,
      hasPublicCatalog: true,
    };
  }

  return {
    organizationId: firstOrganization.id,
    hasPublicCatalog: false,
  };
}

/**
 * 解析公开接口默认关联的规范组织 ID。
 */
export async function canonicalPublicOrganizationId(
  database: Database,
): Promise<string | null> {
  const { organizationId } = await resolvePublicOrganizationState(database);
  return organizationId;
}
