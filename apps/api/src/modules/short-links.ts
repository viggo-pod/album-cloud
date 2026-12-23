import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  SHORT_CODE_REGEX,
  appPaths,
  generateShortCode,
  withShareEntry,
} from '@album-cloud/contracts';

import {
  albumShareLinks,
  albums,
  folders,
  media,
  shortLinks,
  storeSettings,
} from '../db/schema.js';
import { normalizeApiLocale, resolveRequestLocale, sendLocalizedError } from '../i18n/index.js';
import type { Database } from '../infra/database.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import {
  albumFolderChainIsPublicSql,
  albumFolderChainNotHiddenOrDeletedSql,
  albumNotExpired,
  folderChainIsPublicSql,
  folderChainNotHiddenOrDeletedSql,
} from './album-lifecycle.js';
import { mediaUrl } from './media.js';
import { canonicalPublicOrganizationId } from './public-organization.js';

export type ShortLinkTargetType = 'album' | 'folder' | 'share';

export interface ShortLinkRecord {
  code: string;
  targetType: ShortLinkTargetType;
  targetKey: string;
}

const shortLinkCreateSchema = z.object({
  targetType: z.enum(['album', 'folder']),
  targetKey: z.string().trim().min(1).max(255),
});

export function resolveShortLinkInternalPath(
  targetType: ShortLinkTargetType,
  targetKey: string,
): string {
  switch (targetType) {
    case 'album':
      return appPaths.album(targetKey);
    case 'folder':
      return appPaths.folder(targetKey);
    case 'share':
      return appPaths.share(targetKey);
  }
}

/**
 * 签发或复用统一对外短码（持久化于 short_links 表，不暴露内部目标类型前缀）。
 */
export async function resolveOrCreateShortLink(
  database: Database,
  targetType: ShortLinkTargetType,
  targetKey: string,
): Promise<ShortLinkRecord> {
  if (targetType === 'share') {
    throw new Error('Private share tokens must not be stored in short_links');
  }
  const [existing] = await database
    .select({
      code: shortLinks.code,
      targetType: shortLinks.targetType,
      targetKey: shortLinks.targetKey,
    })
    .from(shortLinks)
    .where(
      and(
        eq(shortLinks.targetType, targetType),
        eq(shortLinks.targetKey, targetKey),
      ),
    )
    .limit(1);

  if (existing) {
    return {
      code: existing.code,
      targetType: existing.targetType as ShortLinkTargetType,
      targetKey: existing.targetKey,
    };
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateShortCode(7);
    try {
      await database.insert(shortLinks).values({
        code,
        targetType,
        targetKey,
      });
      return { code, targetType, targetKey };
    } catch {
      const [retry] = await database
        .select({ code: shortLinks.code })
        .from(shortLinks)
        .where(
          and(
            eq(shortLinks.targetType, targetType),
            eq(shortLinks.targetKey, targetKey),
          ),
        )
        .limit(1);
      if (retry) {
        return { code: retry.code, targetType, targetKey };
      }
    }
  }

  throw new Error('Failed to allocate unique short link code');
}

export async function lookupShortLinkByCode(
  database: Database,
  code: string,
): Promise<ShortLinkRecord | null> {
  if (!SHORT_CODE_REGEX.test(code)) return null;
  const [row] = await database
    .select({
      code: shortLinks.code,
      targetType: shortLinks.targetType,
      targetKey: shortLinks.targetKey,
    })
    .from(shortLinks)
    .where(eq(shortLinks.code, code))
    .limit(1);
  if (!row) return null;
  return {
    code: row.code,
    targetType: row.targetType as ShortLinkTargetType,
    targetKey: row.targetKey,
  };
}

/**
 * 校验短链目标资源当前是否处于可公开访问/有效分享状态。
 */
export async function isShortLinkTargetAvailable(
  database: Database,
  targetType: ShortLinkTargetType,
  targetKey: string,
): Promise<boolean> {
  const organizationId = await canonicalPublicOrganizationId(database);
  switch (targetType) {
    case 'album': {
      const [album] = await database
        .select({ id: albums.id })
        .from(albums)
        .where(
          and(
            eq(albums.slug, targetKey),
            organizationId ? eq(albums.organizationId, organizationId) : undefined,
            eq(albums.status, 'published'),
            eq(albums.visibility, 'public'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            albumFolderChainIsPublicSql(),
          ),
        )
        .limit(1);
      return Boolean(album);
    }
    case 'folder': {
      const [folder] = await database
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.slug, targetKey),
            organizationId ? eq(folders.organizationId, organizationId) : undefined,
            eq(folders.visibility, 'public'),
            isNull(folders.deletedAt),
            folderChainIsPublicSql(folders.id),
          ),
        )
        .limit(1);
      return Boolean(folder);
    }
    case 'share': {
      const tokenHash = createHash('sha256').update(targetKey).digest('hex');
      const now = new Date();
      const [albumLink] = await database
        .select({ id: albumShareLinks.id })
        .from(albumShareLinks)
        .innerJoin(albums, eq(albumShareLinks.albumId, albums.id))
        .where(
          and(
            eq(albumShareLinks.tokenHash, tokenHash),
            isNull(albumShareLinks.revokedAt),
            isNull(albumShareLinks.redeemedAt),
            gt(albumShareLinks.expiresAt, now),
            eq(albums.status, 'published'),
            eq(albums.visibility, 'private'),
            albumNotExpired(),
            isNull(albums.deletedAt),
            albumFolderChainNotHiddenOrDeletedSql(),
          ),
        )
        .limit(1);
      if (albumLink) return true;
      const [folderLink] = await database
        .select({ id: albumShareLinks.id })
        .from(albumShareLinks)
        .innerJoin(folders, eq(albumShareLinks.folderId, folders.id))
        .where(
          and(
            eq(albumShareLinks.tokenHash, tokenHash),
            isNull(albumShareLinks.revokedAt),
            isNull(albumShareLinks.redeemedAt),
            gt(albumShareLinks.expiresAt, now),
            eq(folders.visibility, 'private'),
            isNull(folders.deletedAt),
            folderChainNotHiddenOrDeletedSql(folders.id),
          ),
        )
        .limit(1);
      return Boolean(folderLink);
    }
  }
}

/**
 * 统一解析公开短码：非私密目标查 short_links 表；私密分享短码按 SHA-256 直查 album_share_links.token_hash（零明文落库）。
 */
export async function resolvePublicShortCode(
  database: Database,
  code: string,
): Promise<ShortLinkRecord | null> {
  if (!SHORT_CODE_REGEX.test(code)) return null;
  const record = await lookupShortLinkByCode(database, code);
  if (
    record &&
    record.targetType !== 'share' &&
    (await isShortLinkTargetAvailable(
      database,
      record.targetType,
      record.targetKey,
    ))
  ) {
    return record;
  }
  if (await isShortLinkTargetAvailable(database, 'share', code)) {
    return {
      code,
      targetType: 'share',
      targetKey: code,
    };
  }
  return null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function summarizeOgDescription(raw: string | null | undefined): string {
  const collapsed = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > 160 ? `${collapsed.slice(0, 157)}...` : collapsed;
}

function buildAbsoluteAssetUrl(baseUrl: string, pathOrUrl: string | null | undefined): string | null {
  const value = pathOrUrl?.trim();
  if (!value) return null;
  if (value.startsWith('/')) return `${baseUrl}${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  return null;
}

async function loadStoreBrandPreview(
  database: Database,
  organizationId: string,
): Promise<{ storeName: string; logoPath: string | null }> {
  const rows = await database
    .select({ key: storeSettings.key, value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.organizationId, organizationId));
  let storeName = 'Album Cloud';
  let logoPath: string | null = null;
  for (const row of rows) {
    if (row.key === 'storeName' && typeof row.value === 'string' && row.value.trim()) {
      storeName = row.value.trim();
    } else if (row.key === 'logoUrl' && typeof row.value === 'string' && row.value.trim()) {
      logoPath = row.value.trim();
    }
  }
  return { storeName, logoPath };
}

function renderUnavailablePreviewHtml(locale: string): string {
  const lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const title = locale === 'zh-CN' ? '内容不可用' : 'Content Unavailable';
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="UTF-8" />
<meta name="robots" content="noindex, nofollow" />
<title>${title}</title>
</head>
<body><p>${title}</p></body>
</html>`;
}

function renderShareOgPreviewHtml(input: {
  locale: string;
  title: string;
  description: string;
  imageUrl: string | null;
  pageUrl: string;
  siteName: string;
}): string {
  const lang = input.locale === 'zh-CN' ? 'zh-CN' : 'en';
  const safeTitle = escapeHtml(input.title);
  const safeDescription = escapeHtml(input.description);
  const safePageUrl = escapeHtml(input.pageUrl);
  const safeSiteName = escapeHtml(input.siteName);
  const imageMeta = input.imageUrl
    ? `<meta property="og:image" content="${escapeHtml(input.imageUrl)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${escapeHtml(input.imageUrl)}" />`
    : `<meta name="twitter:card" content="summary" />`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="UTF-8" />
<meta name="robots" content="noindex, nofollow" />
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${safeSiteName}" />
<meta property="og:title" content="${safeTitle}" />
<meta property="og:description" content="${safeDescription}" />
<meta property="og:url" content="${safePageUrl}" />
${imageMeta}
<meta name="twitter:title" content="${safeTitle}" />
<meta name="twitter:description" content="${safeDescription}" />
</head>
<body><h1>${safeTitle}</h1><p>${safeDescription}</p></body>
</html>`;
}

export function registerShortLinkRoutes(
  app: FastifyInstance,
  options: {
    database: Database;
    publicBaseUrl: string;
  },
): void {
  const baseUrl = options.publicBaseUrl.replace(/\/$/, '');

  app.post('/api/v1/public/short-links', async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'short-link-create', 20, 60_000)) {
      return;
    }
    const parsed = shortLinkCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.shortLinks.invalidTarget',
        requestId: request.id,
      });
      return;
    }
    const available = await isShortLinkTargetAvailable(
      options.database,
      parsed.data.targetType,
      parsed.data.targetKey,
    );
    if (!available) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.shortLinks.notFound',
        requestId: request.id,
      });
      return;
    }
    const record = await resolveOrCreateShortLink(
      options.database,
      parsed.data.targetType,
      parsed.data.targetKey,
    );
    const shortPath = appPaths.shortLink(record.code);
    reply.code(201).send({
      data: {
        ...record,
        shortPath,
        url: `${baseUrl}${shortPath}`,
      },
    });
  });

  app.get('/api/v1/public/short-links/:code', async (request, reply) => {
    const code = (request.params as { code?: string }).code ?? '';
    const record = await resolvePublicShortCode(options.database, code);
    if (!record) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.shortLinks.notFound',
        requestId: request.id,
      });
      return;
    }
    reply.send({
      data: {
        ...record,
        internalPath: resolveShortLinkInternalPath(
          record.targetType,
          record.targetKey,
        ),
      },
    });
  });

  // 纯私域站全站拒绝搜索引擎抓录
  app.get('/robots.txt', async (_request, reply) => {
    reply
      .header('cache-control', 'public, max-age=3600')
      .header('x-robots-tag', 'noindex, nofollow')
      .type('text/plain; charset=utf-8')
      .send('User-agent: *\nDisallow: /\n');
  });

  // 私域聊天预览爬虫轻量动态 OG HTML（仅公开已发布未过期相册；私密/草稿/过期返回通用 404 零泄露）
  app.get('/albums/:slug', async (request, reply) => {
    const slug = (request.params as { slug?: string }).slug ?? '';
    const locale = resolveRequestLocale(request, 'zh-CN');
    const organizationId = await canonicalPublicOrganizationId(options.database);
    const [album] = await options.database
      .select({
        id: albums.id,
        organizationId: albums.organizationId,
        slug: albums.slug,
        title: albums.title,
        description: albums.description,
        coverMediaId: albums.coverMediaId,
      })
      .from(albums)
      .where(
        and(
          eq(albums.slug, slug),
          organizationId ? eq(albums.organizationId, organizationId) : undefined,
          eq(albums.status, 'published'),
          eq(albums.visibility, 'public'),
          albumNotExpired(),
          isNull(albums.deletedAt),
          albumFolderChainIsPublicSql(),
        ),
      )
      .limit(1);

    reply.header('x-robots-tag', 'noindex, nofollow');
    if (!album) {
      reply
        .code(404)
        .header('cache-control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(renderUnavailablePreviewHtml(locale));
      return;
    }

    let coverId: string | null = null;
    if (album.coverMediaId) {
      const [cover] = await options.database
        .select({ id: media.id })
        .from(media)
        .where(
          and(
            eq(media.id, album.coverMediaId),
            eq(media.organizationId, album.organizationId),
            eq(media.processingStatus, 'ready'),
            eq(media.publicationStatus, 'published'),
            isNull(media.deletedAt),
          ),
        )
        .limit(1);
      if (cover) coverId = cover.id;
    }

    const brand = await loadStoreBrandPreview(options.database, album.organizationId);
    const title = album.title;
    const description = summarizeOgDescription(
      album.description || brand.storeName,
    );
    const imageUrl = buildAbsoluteAssetUrl(
      baseUrl,
      coverId ? mediaUrl(coverId, 'thumbnail') : brand.logoPath,
    );
    const html = renderShareOgPreviewHtml({
      locale,
      title,
      description,
      imageUrl,
      pageUrl: `${baseUrl}${appPaths.album(album.slug)}`,
      siteName: brand.storeName,
    });
    reply
      .header('cache-control', 'public, max-age=60')
      .type('text/html; charset=utf-8')
      .send(html);
  });

  // 直接访问固定短链服务端入口时，映射并 302 跳转至内部规范语义页面（保留 ?entry=share 沉浸式标记与可选 lang）
  app.get('/to', async (request, reply) => {
    const query = request.query as { code?: string; lang?: string };
    const code = query.code ?? '';
    const lang = normalizeApiLocale(query.lang);
    const record = await resolvePublicShortCode(options.database, code);
    reply.header('x-robots-tag', 'noindex, nofollow');
    if (!record) {
      reply.redirect(`${baseUrl}/unavailable`, 302);
      return;
    }
    const internalPath = resolveShortLinkInternalPath(
      record.targetType,
      record.targetKey,
    );
    const immersivePath =
      record.targetType === 'album' || record.targetType === 'folder'
        ? withShareEntry(internalPath)
        : internalPath;
    const targetUrl = new URL(`${baseUrl}${immersivePath}`);
    if (lang) {
      targetUrl.searchParams.set('lang', lang);
    }
    reply.redirect(targetUrl.toString(), 302);
  });
}
