// 全系统统一 API 网关清单与路径构造器（前后端唯一权威来源）

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ApiAuthScope = 'public' | 'admin';

export interface ApiEndpointSpec {
  id: string;
  domain: string;
  method: ApiMethod;
  path: string;
  auth: ApiAuthScope;
  summary: string;
}

/** 为基础 API 路径拼接规范化的查询参数，跳过空值。 */
export function withApiQuery(
  path: string,
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  if (!params) return path;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

// 统一 API 清单（Album Cloud 后端网关已移除全部 v1 废弃电商与社交路由，前后端共享校准）
export const API_MANIFEST: readonly ApiEndpointSpec[] = [
  // 系统健康检查与媒体/短链网关入口
  { id: 'health.live', domain: 'health', method: 'GET', path: '/health/live', auth: 'public', summary: 'Liveness probe' },
  { id: 'health.ready', domain: 'health', method: 'GET', path: '/health/ready', auth: 'public', summary: 'Readiness probe' },
  { id: 'media.variant.get', domain: 'media', method: 'GET', path: '/media/:id/:variant', auth: 'public', summary: 'Serve public media image or variant' },
  { id: 'public.robots.txt', domain: 'public', method: 'GET', path: '/robots.txt', auth: 'public', summary: 'Serve disallow-all robots.txt for private-domain anti-indexing' },
  { id: 'public.albums.ogPreview', domain: 'public', method: 'GET', path: '/albums/:slug', auth: 'public', summary: 'Serve escaped OpenGraph preview HTML for public albums' },
  { id: 'shortLink.redirect', domain: 'public', method: 'GET', path: '/to', auth: 'public', summary: 'Unified short-link redirect to internal canonical route' },
  { id: 'public.shortLinks.create', domain: 'public', method: 'POST', path: '/api/v1/public/short-links', auth: 'public', summary: 'Create or reuse unified Base62 short link code' },
  { id: 'public.shortLinks.resolve', domain: 'public', method: 'GET', path: '/api/v1/public/short-links/:code', auth: 'public', summary: 'Resolve unified short link code to internal target' },

  // 公开与访客端接口（免登录）
  { id: 'public.settings.get', domain: 'public', method: 'GET', path: '/api/v1/public/settings', auth: 'public', summary: 'Get store public settings and theme' },
  { id: 'public.store.get', domain: 'public', method: 'GET', path: '/api/v1/public/store', auth: 'public', summary: 'Get public store profile, templates, contact QR, and compliant social links' },
  { id: 'public.directory.get', domain: 'public', method: 'GET', path: '/api/v1/public/directory', auth: 'public', summary: 'Get public or unlocked folder directory breadcrumbs, subfolders, and albums' },
  { id: 'public.tree.get', domain: 'public', method: 'GET', path: '/api/v1/public/tree', auth: 'public', summary: 'Get flat public folder and album tree for visitor tree view' },
  { id: 'public.media.download', domain: 'public', method: 'GET', path: '/api/v1/public/media/:id/download', auth: 'public', summary: 'Download permitted public media original or watermarked image' },
  { id: 'public.albums.list', domain: 'public', method: 'GET', path: '/api/v1/public/albums', auth: 'public', summary: 'List published public albums' },
  { id: 'public.albums.get', domain: 'public', method: 'GET', path: '/api/v1/public/albums/:slug', auth: 'public', summary: 'Get published album detail by short code' },
  { id: 'public.shareAccess.post', domain: 'public', method: 'POST', path: '/api/v1/public/share-link-access', auth: 'public', summary: 'Verify private album short share code' },
  { id: 'public.clientErrors.report', domain: 'analytics', method: 'POST', path: '/api/v1/public/client-errors', auth: 'public', summary: 'Report sanitized client runtime error from ErrorBoundary' },
  { id: 'public.push.get', domain: 'public', method: 'GET', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Get push subscription status' },
  { id: 'public.push.put', domain: 'public', method: 'PUT', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Toggle subscription alert preference and bind Web Push endpoint' },
  { id: 'public.push.save', domain: 'public', method: 'POST', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Register push subscription' },
  { id: 'public.push.delete', domain: 'public', method: 'DELETE', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Remove push subscription' },

  // 商家认证接口（恒定 .env 凭据登录，无改密/退出登录/注销账号接口）
  { id: 'admin.auth.login', domain: 'auth', method: 'POST', path: '/api/v1/admin/auth/login', auth: 'public', summary: 'Admin sign in' },
  { id: 'admin.auth.refresh', domain: 'auth', method: 'POST', path: '/api/v1/admin/auth/refresh', auth: 'admin', summary: 'Refresh admin session token' },
  { id: 'admin.auth.me', domain: 'auth', method: 'GET', path: '/api/v1/admin/auth/me', auth: 'admin', summary: 'Get current admin user and organization' },

  // 商家观测与店铺设置
  { id: 'admin.metrics.get', domain: 'analytics', method: 'GET', path: '/api/v1/admin/metrics', auth: 'admin', summary: 'Get authenticated API runtime and business observability metrics' },
  { id: 'admin.settings.get', domain: 'settings', method: 'GET', path: '/api/v1/admin/settings', auth: 'admin', summary: 'Get admin store settings' },
  { id: 'admin.settings.put', domain: 'settings', method: 'PUT', path: '/api/v1/admin/settings', auth: 'admin', summary: 'Update admin store settings' },
  { id: 'admin.settings.posterCopyTranslate', domain: 'settings', method: 'POST', path: '/api/v1/admin/settings/poster-copy/translate', auth: 'admin', summary: 'Translate store poster copy between zh-CN and en-US' },
  { id: 'admin.socialLinks.get', domain: 'settings', method: 'GET', path: '/api/v1/admin/social-links', auth: 'admin', summary: 'Get compliant merchant social contact links' },
  { id: 'admin.socialLinks.put', domain: 'settings', method: 'PUT', path: '/api/v1/admin/social-links', auth: 'admin', summary: 'Update compliant merchant social contact links' },

  // 目录与树形文件夹管理（v2 极简云相册）
  { id: 'admin.directory.get', domain: 'folders', method: 'GET', path: '/api/v1/admin/directory', auth: 'admin', summary: 'Get admin directory listing with breadcrumbs, subfolders, and albums' },
  { id: 'admin.directory.batch', domain: 'folders', method: 'POST', path: '/api/v1/admin/directory/batch', auth: 'admin', summary: 'Batch move or soft-delete folders and albums from bottom edit bar' },
  { id: 'admin.folders.list', domain: 'folders', method: 'GET', path: '/api/v1/admin/folders', auth: 'admin', summary: 'List active folders with tree depth for folder picker' },
  { id: 'admin.folders.create', domain: 'folders', method: 'POST', path: '/api/v1/admin/folders', auth: 'admin', summary: 'Create folder with max-depth validation and Base62 slug' },
  { id: 'admin.folders.get', domain: 'folders', method: 'GET', path: '/api/v1/admin/folders/:id', auth: 'admin', summary: 'Get folder detail, breadcrumbs, and descendant counts' },
  { id: 'admin.folders.patch', domain: 'folders', method: 'PATCH', path: '/api/v1/admin/folders/:id', auth: 'admin', summary: 'Update folder metadata, visibility switches, or move parent with cycle guard' },
  { id: 'admin.folders.delete', domain: 'folders', method: 'DELETE', path: '/api/v1/admin/folders/:id', auth: 'admin', summary: 'Soft-delete folder and its active subtree into recycle bin' },

  // 相册与私密分享管理
  { id: 'admin.albums.list', domain: 'albums', method: 'GET', path: '/api/v1/admin/albums', auth: 'admin', summary: 'List admin albums' },
  { id: 'admin.albums.create', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums', auth: 'admin', summary: 'Create album with short Base62 code' },
  { id: 'admin.albums.get', domain: 'albums', method: 'GET', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Get album detail' },
  { id: 'admin.albums.patch', domain: 'albums', method: 'PATCH', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Update album' },
  { id: 'admin.albums.items', domain: 'albums', method: 'PUT', path: '/api/v1/admin/albums/:id/items', auth: 'admin', summary: 'Set album media items' },
  { id: 'admin.albums.media.attach', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/media', auth: 'admin', summary: 'Attach ready media items to album' },
  { id: 'admin.albums.media.batch', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/media/batch', auth: 'admin', summary: 'Batch move, copy, remove, trash, or download album media items' },
  { id: 'admin.albums.publish', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/publish', auth: 'admin', summary: 'Publish album' },
  { id: 'admin.albums.archive', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/archive', auth: 'admin', summary: 'Archive album' },
  { id: 'admin.albums.draft', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/draft', auth: 'admin', summary: 'Move album back to draft' },
  { id: 'admin.albums.restore', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/restore', auth: 'admin', summary: 'Restore deleted album' },
  { id: 'admin.albums.delete', domain: 'albums', method: 'DELETE', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Soft delete album' },
  { id: 'admin.albums.shareLinks.create', domain: 'shares', method: 'POST', path: '/api/v1/admin/albums/:id/share-links', auth: 'admin', summary: 'Create short Base62 private share link' },
  { id: 'admin.albums.shareLinks.list', domain: 'shares', method: 'GET', path: '/api/v1/admin/albums/:id/share-links', auth: 'admin', summary: 'List album share links' },
  { id: 'admin.albums.shareLinks.delete', domain: 'shares', method: 'DELETE', path: '/api/v1/admin/albums/:id/share-links/:shareLinkId', auth: 'admin', summary: 'Revoke share link' },

  // 媒体素材库与分片上传
  { id: 'admin.media.upload', domain: 'media', method: 'POST', path: '/api/v1/admin/media', auth: 'admin', summary: 'Upload media file' },
  { id: 'admin.media.preflight', domain: 'media', method: 'POST', path: '/api/v1/admin/media/preflight', auth: 'admin', summary: 'Preflight batch media hashes for instant upload dedup' },
  { id: 'admin.media.list', domain: 'media', method: 'GET', path: '/api/v1/admin/media', auth: 'admin', summary: 'List media assets' },
  { id: 'admin.media.export', domain: 'media', method: 'POST', path: '/api/v1/admin/media/export', auth: 'admin', summary: 'Export media bundle' },
  { id: 'admin.media.retryProcessing', domain: 'media', method: 'POST', path: '/api/v1/admin/media/:id/retry-processing', auth: 'admin', summary: 'Retry failed media processing' },
  { id: 'admin.media.batch', domain: 'media', method: 'PATCH', path: '/api/v1/admin/media/batch', auth: 'admin', summary: 'Batch update media metadata' },
  { id: 'admin.media.batchAction', domain: 'media', method: 'POST', path: '/api/v1/admin/media/batch', auth: 'admin', summary: 'Batch add to album, trash, or download media from All Photos' },
  { id: 'admin.media.order', domain: 'media', method: 'PUT', path: '/api/v1/admin/media/order', auth: 'admin', summary: 'Update media display order' },
  { id: 'admin.media.preview', domain: 'media', method: 'GET', path: '/api/v1/admin/media/:id/preview/:variant', auth: 'admin', summary: 'Preview admin media variant' },
  { id: 'admin.media.uploads.create', domain: 'media', method: 'POST', path: '/api/v1/admin/media/uploads', auth: 'admin', summary: 'Create resumable media upload session' },
  { id: 'admin.media.uploads.patch', domain: 'media', method: 'PATCH', path: '/api/v1/admin/media/uploads/:sessionId', auth: 'admin', summary: 'Upload chunk for resumable upload' },
  { id: 'admin.media.uploads.complete', domain: 'media', method: 'POST', path: '/api/v1/admin/media/uploads/:sessionId/complete', auth: 'admin', summary: 'Complete resumable upload' },
  { id: 'admin.media.uploads.delete', domain: 'media', method: 'DELETE', path: '/api/v1/admin/media/uploads/:sessionId', auth: 'admin', summary: 'Cancel resumable upload session' },
  { id: 'admin.media.delete', domain: 'media', method: 'DELETE', path: '/api/v1/admin/media/:id', auth: 'admin', summary: 'Soft delete media item' },

  // 订阅提醒推送、隐私导出与存储生命周期
  { id: 'admin.newArrivals.summary', domain: 'notifications', method: 'GET', path: '/api/v1/admin/new-arrivals/summary', auth: 'admin', summary: 'Get subscription alert campaigns, subscriber reach, and config' },
  { id: 'admin.newArrivals.update', domain: 'notifications', method: 'PATCH', path: '/api/v1/admin/new-arrivals/:id', auth: 'admin', summary: 'Update pending subscription alert campaign copy' },
  { id: 'admin.newArrivals.sendNow', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/:id/send-now', auth: 'admin', summary: 'Flush pending subscription alert campaign immediately' },
  { id: 'admin.newArrivals.cancel', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/:id/cancel', auth: 'admin', summary: 'Cancel pending subscription alert campaign' },
  { id: 'admin.newArrivals.test', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/test', auth: 'admin', summary: 'Send preview Web Push notification to current device' },
  { id: 'admin.subscriptions.get', domain: 'notifications', method: 'GET', path: '/api/v1/admin/subscriptions', auth: 'admin', summary: 'Get subscription alert settings, subscriber counts, and campaigns' },
  { id: 'admin.subscriptions.put', domain: 'notifications', method: 'PUT', path: '/api/v1/admin/subscriptions', auth: 'admin', summary: 'Update subscription alert enabled state and debounce window' },
  { id: 'admin.subscriptions.notify', domain: 'notifications', method: 'POST', path: '/api/v1/admin/subscriptions/notify', auth: 'admin', summary: 'Trigger immediate flush of pending subscription alert campaign' },
  { id: 'admin.notifications.feishuTest', domain: 'notifications', method: 'POST', path: '/api/v1/admin/notifications/feishu/test', auth: 'admin', summary: 'Send Feishu bot webhook connectivity test message' },
  { id: 'admin.backups.gdriveSnapshot', domain: 'storage', method: 'POST', path: '/api/v1/admin/backups/gdrive/snapshot', auth: 'admin', summary: 'Trigger Google Drive cloud album metadata snapshot backup' },
  { id: 'admin.privacy.export', domain: 'privacy', method: 'GET', path: '/api/v1/admin/privacy/export', auth: 'admin', summary: 'Export personal GDPR archive' },
  { id: 'admin.storage.usage', domain: 'storage', method: 'GET', path: '/api/v1/admin/storage/usage', auth: 'admin', summary: 'Get storage usage' },
  { id: 'admin.storage.recycleBin.list', domain: 'storage', method: 'GET', path: '/api/v1/admin/storage/recycle-bin', auth: 'admin', summary: 'List recycle bin items' },
  { id: 'admin.storage.recycleBin.restore', domain: 'storage', method: 'POST', path: '/api/v1/admin/storage/recycle-bin/:id/restore', auth: 'admin', summary: 'Restore item from recycle bin' },
  { id: 'admin.storage.recycleBin.purge', domain: 'storage', method: 'POST', path: '/api/v1/admin/storage/recycle-bin/:id/purge', auth: 'admin', summary: 'Purge item from recycle bin' },
  { id: 'admin.recycleBin.list', domain: 'storage', method: 'GET', path: '/api/v1/admin/recycle-bin', auth: 'admin', summary: 'List recycle bin items with remaining retention days' },
  { id: 'admin.recycleBin.batchRestore', domain: 'storage', method: 'POST', path: '/api/v1/admin/recycle-bin/restore', auth: 'admin', summary: 'Batch restore folders, albums, and media from recycle bin' },
  { id: 'admin.recycleBin.batchPurge', domain: 'storage', method: 'POST', path: '/api/v1/admin/recycle-bin/purge', auth: 'admin', summary: 'Batch permanently purge recycle bin items and clean R2 storage' },
  { id: 'admin.recycleBin.empty', domain: 'storage', method: 'DELETE', path: '/api/v1/admin/recycle-bin', auth: 'admin', summary: 'Empty all trashed recycle bin items and clean R2 storage' },
] as const;

const enc = (value: string) => encodeURIComponent(value);

// 全系统 API 路径构造器（消除前端硬编码路径）
export const apiPaths = {
  health: {
    live: '/health/live',
    ready: '/health/ready',
  },
  public: {
    settings: '/api/v1/public/settings',
    store: '/api/v1/public/store',
    directory: '/api/v1/public/directory',
    tree: '/api/v1/public/tree',
    mediaDownload: (id: string) => `/api/v1/public/media/${enc(id)}/download`,
    shortLinks: '/api/v1/public/short-links',
    shortLinkResolve: (code: string) => `/api/v1/public/short-links/${enc(code)}`,
    albums: '/api/v1/public/albums',
    album: (slug: string) => `/api/v1/public/albums/${enc(slug)}`,
    shareLinkAccess: '/api/v1/public/share-link-access',
    clientErrors: '/api/v1/public/client-errors',
    pushSubscription: '/api/v1/public/push-subscription',
  },
  admin: {
    login: '/api/v1/admin/auth/login',
    refresh: '/api/v1/admin/auth/refresh',
    me: '/api/v1/admin/auth/me',
    metrics: '/api/v1/admin/metrics',
    settings: '/api/v1/admin/settings',
    posterCopyTranslate: '/api/v1/admin/settings/poster-copy/translate',
    socialLinks: '/api/v1/admin/social-links',
    directory: '/api/v1/admin/directory',
    directoryBatch: '/api/v1/admin/directory/batch',
    folders: '/api/v1/admin/folders',
    folder: (id: string) => `/api/v1/admin/folders/${enc(id)}`,
    albums: '/api/v1/admin/albums',
    album: (id: string) => `/api/v1/admin/albums/${enc(id)}`,
    albumItems: (id: string) => `/api/v1/admin/albums/${enc(id)}/items`,
    albumMedia: (id: string) => `/api/v1/admin/albums/${enc(id)}/media`,
    albumMediaBatch: (id: string) => `/api/v1/admin/albums/${enc(id)}/media/batch`,
    albumAction: (id: string, action: 'publish' | 'archive' | 'draft' | 'restore') =>
      `/api/v1/admin/albums/${enc(id)}/${action}`,
    albumShareLinks: (id: string) => `/api/v1/admin/albums/${enc(id)}/share-links`,
    albumShareLink: (albumId: string, shareLinkId: string) =>
      `/api/v1/admin/albums/${enc(albumId)}/share-links/${enc(shareLinkId)}`,
    media: '/api/v1/admin/media',
    mediaPreflight: '/api/v1/admin/media/preflight',
    mediaItem: (id: string) => `/api/v1/admin/media/${enc(id)}`,
    mediaRetryProcessing: (id: string) =>
      `/api/v1/admin/media/${enc(id)}/retry-processing`,
    mediaPreview: (id: string, variant: string) =>
      `/api/v1/admin/media/${enc(id)}/preview/${enc(variant)}`,
    mediaBatch: '/api/v1/admin/media/batch',
    mediaOrder: '/api/v1/admin/media/order',
    mediaExport: '/api/v1/admin/media/export',
    mediaUploads: '/api/v1/admin/media/uploads',
    mediaUploadSession: (sessionId: string) =>
      `/api/v1/admin/media/uploads/${enc(sessionId)}`,
    mediaUploadComplete: (sessionId: string) =>
      `/api/v1/admin/media/uploads/${enc(sessionId)}/complete`,
    storageUsage: '/api/v1/admin/storage/usage',
    storageRecycleBin: '/api/v1/admin/storage/recycle-bin',
    storageRecycleAction: (id: string, action: 'restore' | 'purge') =>
      `/api/v1/admin/storage/recycle-bin/${enc(id)}/${action}`,
    recycleBin: '/api/v1/admin/recycle-bin',
    recycleBinRestore: '/api/v1/admin/recycle-bin/restore',
    recycleBinPurge: '/api/v1/admin/recycle-bin/purge',
    privacyExport: '/api/v1/admin/privacy/export',
    newArrivalsSummary: '/api/v1/admin/new-arrivals/summary',
    newArrivalCampaign: (id: string) => `/api/v1/admin/new-arrivals/${enc(id)}`,
    newArrivalCampaignSendNow: (id: string) =>
      `/api/v1/admin/new-arrivals/${enc(id)}/send-now`,
    newArrivalCampaignCancel: (id: string) =>
      `/api/v1/admin/new-arrivals/${enc(id)}/cancel`,
    newArrivalTest: '/api/v1/admin/new-arrivals/test',
    subscriptions: '/api/v1/admin/subscriptions',
    subscriptionsNotify: '/api/v1/admin/subscriptions/notify',
    feishuWebhookTest: '/api/v1/admin/notifications/feishu/test',
    gdriveBackupSnapshot: '/api/v1/admin/backups/gdrive/snapshot',
  },
} as const;
