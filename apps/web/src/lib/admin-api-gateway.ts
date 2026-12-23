// 商家端统一 API 网关：仅暴露后台管理能力，并按端点语义做短期缓存与写后失效
import {
  apiPaths,
  withApiQuery,
  type AlbumDeleteMode,
  type AlbumMediaBatchAction,
  type AllMediaBatchAction,
  type DirectoryBatchAction,
  type LocalizedTextValue,
  type SubscriptionSettings,
} from '@album-cloud/contracts';

import {
  API_UNAUTHORIZED_EVENT,
  ApiClientError,
  computeFileSha256Hex,
  createIdempotencyKey,
  normalizeApiUrl,
  requestBlob,
  requestJson,
  requestJsonEnvelope,
  uploadMediaFile,
  uploadVideoMediaFile,
  type MediaUploadResult,
  type UploadProgress,
} from './api-client.js';
import { createGatewayBase, createGatewayCache } from './gateway-cache.js';
import { formatBytesCompact } from './format-bytes.js';

const ME_TTL_MS = 30_000;
const SETTINGS_TTL_MS = 30_000;
const TAXONOMY_TTL_MS = 15_000;
const MEDIA_TTL_MS = 5_000;

const adminCache = createGatewayCache();

if (typeof window !== 'undefined') {
  window.addEventListener(API_UNAUTHORIZED_EVENT, () => {
    adminCache.invalidate();
  });
  window.addEventListener('album-cloud:store-settings-changed', () => {
    adminCache.invalidate(apiPaths.admin.settings);
  });
  window.addEventListener('album-cloud:organization-changed', () => {
    adminCache.invalidate();
  });
}

export interface EffectiveUploadLimits {
  maxImageBytes: number;
  maxVideoBytes: number;
  maxUploadBytes: number;
}

interface StorageUsageLimitsPayload {
  entitlement?: {
    singleFileMaxBytes?: number;
    maxVideoBytes?: number;
  };
  uploadLimits?: EffectiveUploadLimits;
}

/** 格式化字节上限为可读字符串，统一委托至 formatBytesCompact。 */
export function formatByteSize(bytes: number): string {
  return formatBytesCompact(bytes, { emptyLabel: '0 B' });
}

/** 按文件 MIME 返回当前站点配置生效的单文件大小上限。 */
export function resolveUploadLimitForFile(
  file: Pick<File, 'type'>,
  limits: EffectiveUploadLimits,
): number {
  return file.type.toLowerCase() === 'video/mp4'
    ? limits.maxVideoBytes
    : limits.maxImageBytes;
}

export interface MediaPreflightItemInput {
  sha256: string;
  byteSize: number;
  originalName: string;
  mimeType?: string;
}

export interface MediaPreflightItemResult {
  sha256: string;
  status: 'instant' | 'processing' | 'upload_required' | 'rejected';
  reason?: 'UNSUPPORTED_TYPE' | 'FILE_TOO_LARGE';
  limit?: number;
  media?: MediaUploadResult;
}

export {
  API_UNAUTHORIZED_EVENT,
  ApiClientError,
  computeFileSha256Hex,
  createIdempotencyKey,
  normalizeApiUrl,
  withApiQuery,
  type MediaUploadResult,
  type UploadProgress,
};


export const ADMIN_DIRECTORY_CHANGED_EVENT = 'album-cloud:directory-changed';

export interface AdminMediaCoverDto {
  id: string;
  originalName: string;
  mimeType: string;
  kind: string;
  width?: number | null;
  height?: number | null;
  urls: {
    original: string;
    thumbnail: string;
    medium: string;
  };
}

export interface AdminFolderBreadcrumbDto {
  id: string;
  slug: string;
  name: LocalizedTextValue;
}

export interface AdminDirectoryFolderDto {
  id: string;
  parentId: string | null;
  slug: string;
  name: LocalizedTextValue;
  coverMediaId?: string | null;
  isPinned: boolean;
  sortOrder: number;
  visibility: 'public' | 'private' | 'hidden';
  showContactButton?: boolean;
  watermarkEnabled?: boolean;
  allowDownload?: boolean;
  allowShare?: boolean;
  depth: number;
  subfolderCount: number;
  albumCount: number;
  cover: AdminMediaCoverDto | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminDirectoryAlbumDto {
  id: string;
  folderId: string | null;
  slug: string;
  title: string;
  description?: string;
  coverMediaId?: string | null;
  isPinned: boolean;
  sortOrder: number;
  visibility: 'public' | 'private' | 'hidden';
  status?: string;
  mediaCount: number;
  cover: AdminMediaCoverDto | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminDirectoryResponse {
  parentId: string | null;
  depth: number;
  maxDepth: number;
  rootAlbumCount?: number;
  currentFolder: AdminDirectoryFolderDto | null;
  breadcrumbs: AdminFolderBreadcrumbDto[];
  folders: AdminDirectoryFolderDto[];
  albums: AdminDirectoryAlbumDto[];
}

export interface AdminFolderFlatDto {
  id: string;
  parentId: string | null;
  slug: string;
  name: LocalizedTextValue;
  isPinned: boolean;
  sortOrder: number;
  visibility: 'public' | 'private' | 'hidden';
  depth: number;
  subfolderCount: number;
  albumCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminDirectoryBatchResult {
  action: 'move' | 'delete';
  succeeded: Array<{ kind: 'folder' | 'album'; id: string }>;
  failed: Array<{ kind: 'folder' | 'album'; id: string; code: string }>;
}


export interface AdminAlbumItemDto {
  id: string;
  albumId: string;
  itemType: string;
  mediaId: string;
  caption: string | null;
  sortOrder: number;
  createdAt: string;
  mediaName: string;
  mediaKind: 'image' | 'video';
  mediaMimeType: string;
  mediaWidth: number | null;
  mediaHeight: number | null;
  mediaByteSize: number;
  mediaCreatedAt: string;
  urls: {
    original: string;
    thumbnail: string;
    medium: string;
  };
}

export interface AdminAlbumDateGroupDto {
  date: string;
  count: number;
  items: AdminAlbumItemDto[];
}

export interface AdminAlbumDetailDto {
  id: string;
  folderId: string | null;
  slug: string;
  title: string;
  description: string;
  coverMediaId: string | null;
  isPinned: boolean;
  sortOrder: number;
  visibility: 'public' | 'private' | 'hidden';
  status: string;
  showContactButton: boolean;
  watermarkEnabled: boolean;
  allowDownload: boolean;
  allowShare: boolean;
  defaultGridDensity: 'small' | 'medium';
  photoSortOrder: 'desc' | 'asc';
  breadcrumbs: AdminFolderBreadcrumbDto[];
  photoCount: number;
  timeZone: string;
  items: AdminAlbumItemDto[];
  dateGroups: AdminAlbumDateGroupDto[];
}

export interface AdminAlbumMediaBatchResult {
  action: string;
  succeeded: string[];
  failed: Array<{ mediaId: string; code: string }>;
}

export interface AdminStorageUsageDto {
  entitlement: {
    organizationId: string;
    storageQuotaBytes: number;
    singleFileMaxBytes: number;
    maxVideoBytes: number;
    recycleRetentionDays: number;
  };
  usage: {
    usedBytes: number;
    reservedBytes: number;
    mediaCount: number;
  };
  warningBytes: number;
  warning: boolean;
  overQuota: boolean;
}

export interface AdminSubscriptionCampaignDto {
  id: string;
  status: string;
  targetAudienceCount?: number;
  sentCount?: number;
  failedCount?: number;
  skippedCapCount?: number;
  createdAt: string;
  sentAt?: string | null;
  windowEndsAt?: string | null;
}

export interface AdminSubscriptionSettingsResponse {
  settings: SubscriptionSettings;
  pushConfigured: boolean;
  subscriberStats: {
    optedInVisitors: number;
    activeDevices: number;
  };
  campaigns: AdminSubscriptionCampaignDto[];
}

export interface AdminAllMediaItemDto {
  id: string;
  originalName: string;
  kind: 'image' | 'video';
  mimeType: string;
  byteSize: number;
  width?: number | null;
  height?: number | null;
  processingStatus: string;
  publicationStatus?: string;
  albumCount?: number;
  createdAt: string;
  urls?: {
    original?: string;
    thumbnail?: string;
    medium?: string;
  };
}

export interface AdminAllMediaBatchResult {
  action: string;
  succeeded: string[];
  failed: Array<{ mediaId: string; code: string }>;
  addedCount?: number;
  skippedCount?: number;
}

export interface AdminRecycleBinBatchResult {
  succeeded: Array<Record<string, unknown>>;
  failed: Array<{ id: string; reason: string }>;
  succeededCount: number;
  failedCount: number;
}

export interface AdminRecycleBinEmptyResult {
  purgedCount: number;
  skippedCount: number;
  cleanupPendingCount: number;
  failedCount: number;
  hasMore: boolean;
}

export const adminApiPaths = apiPaths.admin;

export const adminApiGateway = {
  paths: adminApiPaths,
  withQuery: withApiQuery,
  ...createGatewayBase(adminCache),

  async uploadMediaFile(
    file: File,
    onProgress: (progress: UploadProgress) => void,
  ): Promise<MediaUploadResult[]> {
    const result = await uploadMediaFile(file, onProgress);
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  async uploadVideoMediaFile(
    file: File,
    onProgress: (progress: UploadProgress) => void,
    waitIfPaused: () => Promise<void>,
    expectedSha256?: string,
  ): Promise<MediaUploadResult> {
    const result = await uploadVideoMediaFile(
      file,
      onProgress,
      waitIfPaused,
      expectedSha256,
    );
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  /** 分批预检待上传文件的大小上限与 SHA-256 秒传命中情况（每批最多 200 条）。 */
  async preflightMediaUploads(
    items: MediaPreflightItemInput[],
  ): Promise<MediaPreflightItemResult[]> {
    const allResults: MediaPreflightItemResult[] = [];
    for (let offset = 0; offset < items.length; offset += 200) {
      const batch = items.slice(offset, offset + 200);
      const response = await requestJson<{ results: MediaPreflightItemResult[] }>(
        apiPaths.admin.mediaPreflight,
        {
          method: 'POST',
          body: JSON.stringify({ items: batch }),
        },
      );
      allResults.push(...(response.results ?? []));
    }
    return allResults;
  },

  getMe<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.me, ME_TTL_MS, init);
  },

  async login<T>(body: unknown): Promise<T> {
    const res = await requestJson<T>(apiPaths.admin.login, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    adminCache.invalidate();
    return res;
  },

  async refreshSession<T = { ok: boolean; sessionId: string }>(): Promise<T> {
    const res = await requestJson<T>(apiPaths.admin.refresh, {
      method: 'POST',
    });
    adminCache.invalidate(apiPaths.admin.me);
    return res;
  },

  getSettings<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.settings, SETTINGS_TTL_MS, init);
  },

  async saveSettings<T>(body: unknown): Promise<T> {
    const saved = await requestJson<T>(apiPaths.admin.settings, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    // 部分字段 PUT 仅返回提交键值，必须失效全量设置缓存避免后续读取丢失未提交字段
    adminCache.invalidate(apiPaths.admin.settings);
    adminCache.invalidate(apiPaths.admin.storageUsage);
    return saved;
  },

  translatePosterCopy<
    T = {
      targetLocale: 'zh-CN' | 'en-US';
      subtitle: string | null;
      footerText: string | null;
    },
  >(
    body: {
      sourceLocale: 'zh-CN' | 'en-US';
      targetLocale: 'zh-CN' | 'en-US';
      subtitle: string | null;
      footerText: string | null;
    },
    init: RequestInit = {},
  ): Promise<T> {
    return requestJson<T>(apiPaths.admin.posterCopyTranslate, {
      ...init,
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** 拉取并归一化当前站点生效的文件上传大小限制，用于前置拦截超限请求。 */
  async getEffectiveUploadLimits(
    init: RequestInit = {},
  ): Promise<EffectiveUploadLimits | null> {
    const res = await adminCache.cachedGet<StorageUsageLimitsPayload>(
      apiPaths.admin.storageUsage,
      5_000,
      init,
    );
    const maxImageBytes =
      res.uploadLimits?.maxImageBytes ?? res.entitlement?.singleFileMaxBytes;
    const maxVideoBytes =
      res.uploadLimits?.maxVideoBytes ?? res.entitlement?.maxVideoBytes;
    if (!maxImageBytes || !maxVideoBytes) {
      return null;
    }
    return {
      maxImageBytes,
      maxVideoBytes,
      maxUploadBytes: res.uploadLimits?.maxUploadBytes ?? maxImageBytes,
    };
  },

  getAlbums<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.albums, TAXONOMY_TTL_MS, init);
  },

  getMediaList<T>(query?: string | URLSearchParams, init: RequestInit = {}): Promise<T> {
    const queryString = typeof query === 'string' ? query : query?.toString();
    const url = queryString ? `${apiPaths.admin.media}?${queryString}` : apiPaths.admin.media;
    return adminCache.cachedGet<T>(url, MEDIA_TTL_MS, init);
  },

  getDirectory(
    parentId?: string | null,
    init: RequestInit = {},
  ): Promise<AdminDirectoryResponse> {
    const url = parentId
      ? withApiQuery(apiPaths.admin.directory, { parentId })
      : apiPaths.admin.directory;
    return requestJson<AdminDirectoryResponse>(url, init);
  },

  listFolders(init: RequestInit = {}): Promise<AdminFolderFlatDto[]> {
    return requestJson<AdminFolderFlatDto[]>(apiPaths.admin.folders, init);
  },

  async createFolder(payload: {
    name: string;
    parentId?: string | null;
    visibility?: 'public' | 'private' | 'hidden';
  }): Promise<AdminDirectoryFolderDto> {
    const created = await requestJson<AdminDirectoryFolderDto>(
      apiPaths.admin.folders,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': createIdempotencyKey() },
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    return created;
  },

  async updateFolder(
    id: string,
    payload: {
      name?: string;
      parentId?: string | null;
      coverMediaId?: string | null;
      isPinned?: boolean;
      visibility?: 'public' | 'private' | 'hidden';
      showContactButton?: boolean;
      watermarkEnabled?: boolean;
      allowDownload?: boolean;
      allowShare?: boolean;
    },
  ): Promise<AdminDirectoryFolderDto> {
    const updated = await requestJson<AdminDirectoryFolderDto>(
      apiPaths.admin.folder(id),
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    return updated;
  },

  async batchDirectory(
    payload: DirectoryBatchAction,
  ): Promise<AdminDirectoryBatchResult> {
    const result = await requestJson<AdminDirectoryBatchResult>(
      apiPaths.admin.directoryBatch,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    adminCache.invalidate(apiPaths.admin.albums);
    return result;
  },

  async createAlbum(payload: {
    title: string;
    folderId?: string | null;
    visibility?: 'public' | 'private' | 'hidden';
  }): Promise<AdminDirectoryAlbumDto> {
    const visibility = payload.visibility ?? 'public';
    const created = await requestJson<AdminDirectoryAlbumDto>(
      apiPaths.admin.albums,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': createIdempotencyKey() },
        body: JSON.stringify({ ...payload, visibility }),
      },
    );
    // Album Cloud 极简流：新建相册默认公开并立即发布，确保访客端立即可见
    const published = await requestJson<AdminDirectoryAlbumDto>(
      apiPaths.admin.albumAction(created.id, 'publish'),
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ).catch(() => created);
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    return published ?? created;
  },

  async deleteFolder(id: string): Promise<{
    ok: boolean;
    id: string;
    deletedFolderCount: number;
    deletedAlbumCount: number;
  }> {
    const result = await requestJson<{
      ok: boolean;
      id: string;
      deletedFolderCount: number;
      deletedAlbumCount: number;
    }>(apiPaths.admin.folder(id), {
      method: 'DELETE',
    });
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    adminCache.invalidate(apiPaths.admin.albums);
    return result;
  },

  getAlbumDetail(
    id: string,
    init: RequestInit = {},
  ): Promise<AdminAlbumDetailDto> {
    return requestJson<AdminAlbumDetailDto>(apiPaths.admin.album(id), init);
  },

  listAlbums(init: RequestInit = {}): Promise<AdminDirectoryAlbumDto[]> {
    return requestJson<AdminDirectoryAlbumDto[]>(apiPaths.admin.albums, init);
  },

  async updateAlbum(
    id: string,
    payload: {
      title?: string;
      description?: string;
      folderId?: string | null;
      coverMediaId?: string | null;
      isPinned?: boolean;
      visibility?: 'public' | 'private' | 'hidden';
      showContactButton?: boolean;
      watermarkEnabled?: boolean;
      allowDownload?: boolean;
      allowShare?: boolean;
      defaultGridDensity?: 'small' | 'medium';
      photoSortOrder?: 'desc' | 'asc';
    },
  ): Promise<AdminAlbumDetailDto> {
    const updated = await requestJson<AdminAlbumDetailDto>(
      apiPaths.admin.album(id),
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    return updated;
  },

  async deleteAlbum(
    id: string,
    mode: AlbumDeleteMode,
  ): Promise<{ ok: boolean }> {
    const url = withApiQuery(apiPaths.admin.album(id), { mode });
    const result = await requestJson<{ ok: boolean }>(url, {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    return result;
  },

  async attachAlbumMedia(
    albumId: string,
    mediaIds: string[],
  ): Promise<{ attachedCount: number }> {
    const result = await requestJson<{ attachedCount: number }>(
      apiPaths.admin.albumMedia(albumId),
      {
        method: 'POST',
        body: JSON.stringify({ mediaIds }),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    return result;
  },

  async batchAlbumMedia(
    albumId: string,
    payload: AlbumMediaBatchAction,
  ): Promise<AdminAlbumMediaBatchResult> {
    const result = await requestJson<AdminAlbumMediaBatchResult>(
      apiPaths.admin.albumMediaBatch(albumId),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    return result;
  },

  downloadAlbumMediaZip(albumId: string, mediaIds: string[]): Promise<Blob> {
    return requestBlob(apiPaths.admin.albumMediaBatch(albumId), {
      method: 'POST',
      body: JSON.stringify({ action: 'download', mediaIds }),
    });
  },

  getStorageUsage(init: RequestInit = {}): Promise<AdminStorageUsageDto> {
    return requestJson<AdminStorageUsageDto>(apiPaths.admin.storageUsage, init);
  },

  getSubscriptionSettings(
    init: RequestInit = {},
  ): Promise<AdminSubscriptionSettingsResponse> {
    return requestJson<AdminSubscriptionSettingsResponse>(
      apiPaths.admin.subscriptions,
      init,
    );
  },

  async updateSubscriptionSettings(
    payload: SubscriptionSettings,
  ): Promise<{ settings: SubscriptionSettings }> {
    return requestJson<{ settings: SubscriptionSettings }>(
      apiPaths.admin.subscriptions,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  },

  async triggerGdriveBackupSnapshot(): Promise<{
    ok: boolean;
    fileName: string;
    monthKey: string;
    folderCount: number;
    albumCount: number;
    mediaCount: number;
    backedUpAt: string;
  }> {
    return requestJson(apiPaths.admin.gdriveBackupSnapshot, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async testFeishuWebhook(): Promise<{ ok: boolean; sentAt: string }> {
    return requestJson<{ ok: boolean; sentAt: string }>(
      apiPaths.admin.feishuWebhookTest,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  async triggerSubscriptionNotify(campaignId?: string): Promise<{
    triggered: boolean;
    campaignId: string;
    status: string;
  }> {
    return requestJson<{
      triggered: boolean;
      campaignId: string;
      status: string;
    }>(apiPaths.admin.subscriptionsNotify, {
      method: 'POST',
      body: JSON.stringify(campaignId ? { campaignId } : {}),
    });
  },

  listAllMedia(
    query?: {
      limit?: number;
      offset?: number;
      sort?: 'newest' | 'name';
      kind?: 'image' | 'video';
      unassigned?: 'true' | 'false';
    },
    init: RequestInit = {},
  ): Promise<AdminAllMediaItemDto[]> {
    const url = query
      ? withApiQuery(apiPaths.admin.media, query)
      : apiPaths.admin.media;
    return requestJson<AdminAllMediaItemDto[]>(url, init);
  },

  async listAllMediaPage(
    query?: {
      limit?: number;
      offset?: number;
      sort?: 'newest' | 'name';
      kind?: 'image' | 'video';
      unassigned?: 'true' | 'false';
    },
    init: RequestInit = {},
  ): Promise<{
    items: AdminAllMediaItemDto[];
    total: number;
    hasMore: boolean;
  }> {
    const url = query
      ? withApiQuery(apiPaths.admin.media, query)
      : apiPaths.admin.media;
    const envelope = await requestJsonEnvelope<{
      data?: AdminAllMediaItemDto[];
      pagination?: {
        total?: number;
        limit?: number;
        offset?: number;
        hasMore?: boolean;
      };
    }>(url, init);
    const items = Array.isArray(envelope.data) ? envelope.data : [];
    const total = Number(envelope.pagination?.total ?? items.length);
    const hasMore = Boolean(
      envelope.pagination?.hasMore ??
        (query?.offset ?? 0) + items.length < total,
    );
    return { items, total, hasMore };
  },

  async batchAllMedia(
    payload: AllMediaBatchAction,
  ): Promise<AdminAllMediaBatchResult> {
    const result = await requestJson<AdminAllMediaBatchResult>(
      apiPaths.admin.mediaBatch,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    adminCache.invalidate(apiPaths.admin.media);
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.albums);
    adminCache.invalidate(apiPaths.admin.storageUsage);
    return result;
  },

  downloadAllMediaZip(mediaIds: string[]): Promise<Blob> {
    return requestBlob(apiPaths.admin.mediaBatch, {
      method: 'POST',
      body: JSON.stringify({ action: 'download', mediaIds }),
    });
  },

  getRecycleBinV2<T>(
    status: 'trashed' | 'all' = 'trashed',
    init: RequestInit = {},
  ): Promise<T> {
    const url = withApiQuery(apiPaths.admin.recycleBin, { status });
    return requestJson<T>(url, init);
  },

  async restoreRecycleBinBatch(
    ids: string[],
  ): Promise<AdminRecycleBinBatchResult> {
    const result = await requestJson<AdminRecycleBinBatchResult>(
      apiPaths.admin.recycleBinRestore,
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      },
    );
    adminCache.invalidate(apiPaths.admin.storageUsage);
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    adminCache.invalidate(apiPaths.admin.albums);
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  async purgeRecycleBinBatch(
    ids: string[],
  ): Promise<AdminRecycleBinBatchResult> {
    const result = await requestJson<AdminRecycleBinBatchResult>(
      apiPaths.admin.recycleBinPurge,
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      },
    );
    adminCache.invalidate(apiPaths.admin.storageUsage);
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    adminCache.invalidate(apiPaths.admin.albums);
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  async emptyRecycleBin(): Promise<AdminRecycleBinEmptyResult> {
    const result = await requestJson<AdminRecycleBinEmptyResult>(
      apiPaths.admin.recycleBin,
      {
        method: 'DELETE',
      },
    );
    adminCache.invalidate(apiPaths.admin.storageUsage);
    adminCache.invalidate(apiPaths.admin.directory);
    adminCache.invalidate(apiPaths.admin.folders);
    adminCache.invalidate(apiPaths.admin.albums);
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },
} as const;
