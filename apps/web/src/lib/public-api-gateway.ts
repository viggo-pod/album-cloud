// 用户端统一 API 网关：暴露公开云相册目录、公开相册详情、店铺配置与推送订阅能力，并按端点语义做短期缓存与写后失效
import {
  apiPaths,
  withApiQuery,
  type SocialLinkItem,
} from '@album-cloud/contracts';

import { i18n } from '../i18n/index.js';
import {
  ApiClientError,
  createIdempotencyKey,
  normalizeApiUrl,
  requestBlob,
  requestJson,
} from './api-client.js';
import { createGatewayBase, createGatewayCache } from './gateway-cache.js';

export interface PublicPushState {
  available: boolean;
  subscribed: boolean;
  pushRegistered?: boolean;
  effective?: boolean;
  publicKey: string | null;
}

export interface PublicStoreProfile {
  storeName?: string;
  logoUrl?: string | null;
  storeDescription?: string | null;
  contactPhone?: string | null;
  contactQrUrl?: string | null;
  socialLinks?: SocialLinkItem[];
  hasPublicCatalog?: boolean;
}

export interface PublicDirectoryCover {
  id: string;
  thumbnail: string;
  medium: string;
}

export interface PublicDirectoryBreadcrumb {
  id: string;
  slug: string;
  name: string;
}

export interface PublicDirectoryFolderItem {
  slug: string;
  name: string;
  isPinned: boolean;
  privateShare: boolean;
  subfolderCount?: number;
  albumCount?: number;
  cover: PublicDirectoryCover | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicDirectoryAlbumItem {
  slug: string;
  title: string;
  isPinned: boolean;
  privateShare: boolean;
  photoCount: number;
  cover: PublicDirectoryCover | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicDirectoryTreeFolderItem {
  slug: string;
  parentSlug: string | null;
  name: string;
  depth: number;
  isPinned: boolean;
  subfolderCount?: number;
  albumCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicDirectoryTreeAlbumItem {
  slug: string;
  folderSlug: string | null;
  title: string;
  isPinned: boolean;
  photoCount: number;
  cover: PublicDirectoryCover | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicDirectoryTreeResponse {
  rootAlbumCount?: number;
  folders: PublicDirectoryTreeFolderItem[];
  albums: PublicDirectoryTreeAlbumItem[];
}

export interface PublicDirectoryResponse {
  folder: {
    slug: string;
    name: string;
    allowShare: boolean;
    showContactButton: boolean;
  } | null;
  breadcrumbs: PublicDirectoryBreadcrumb[];
  privateAccess: boolean;
  folders: PublicDirectoryFolderItem[];
  albums: PublicDirectoryAlbumItem[];
}

export interface PublicCloudMedia {
  id: string;
  originalName: string;
  kind: 'image' | 'video';
  mimeType: string;
  width: number;
  height: number;
  byteSize?: number;
  urls: {
    original: string;
    thumbnail: string | null;
    medium: string | null;
  };
}

export interface PublicCloudAlbumItem {
  itemType: 'media';
  mediaId: string;
  sortOrder: number;
  caption: string | null;
  createdAt: string;
  mediaCreatedAt?: string;
  media: PublicCloudMedia;
}

export interface PublicCloudAlbumDateGroup {
  date: string;
  count: number;
  items: PublicCloudAlbumItem[];
}

export interface PublicCloudAlbumDetail {
  id: string;
  title: string;
  slug: string;
  description: string;
  folderId?: string | null;
  breadcrumbs?: Array<{ id: string; slug: string; name: string }>;
  privateShare: boolean;
  allowDownload: boolean;
  allowShare: boolean;
  showContactButton: boolean;
  watermarkEnabled: boolean;
  defaultGridDensity: 'small' | 'medium';
  photoSortOrder: 'desc' | 'asc';
  photoCount: number;
  timeZone: string;
  cover: PublicCloudMedia | null;
  items: PublicCloudAlbumItem[];
  dateGroups: PublicCloudAlbumDateGroup[];
}

const SETTINGS_TTL_MS = 60_000;
const PUSH_TTL_MS = 30_000;
const ALBUMS_TTL_MS = 10_000;

const publicCache = createGatewayCache();

if (typeof window !== 'undefined') {
  window.addEventListener('album-cloud:store-settings-changed', () => {
    publicCache.invalidate(apiPaths.public.settings);
    publicCache.invalidate(apiPaths.public.store);
  });
  window.addEventListener('album-cloud:organization-changed', () => {
    publicCache.invalidate();
  });
  // 切换展示语言后失效公开读缓存，确保列表/目录/相册立即向后端拉取新语种译文
  i18n.on('languageChanged', () => {
    publicCache.invalidate();
  });
}

export { ApiClientError, createIdempotencyKey, normalizeApiUrl, withApiQuery };

export const publicApiPaths = {
  public: apiPaths.public,
} as const;

export const publicApiGateway = {
  paths: publicApiPaths,
  withQuery: withApiQuery,
  ...createGatewayBase(publicCache),

  getSettings<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.public.settings, SETTINGS_TTL_MS, init);
  },

  getStoreProfile(init: RequestInit = {}): Promise<PublicStoreProfile> {
    return publicCache.cachedGet<PublicStoreProfile>(
      apiPaths.public.store,
      SETTINGS_TTL_MS,
      init,
    );
  },

  getDirectory(
    folderSlug?: string | null,
    init: RequestInit = {},
  ): Promise<PublicDirectoryResponse> {
    const url = withApiQuery(
      apiPaths.public.directory,
      folderSlug ? { folderSlug } : undefined,
    );
    return publicCache.cachedGet<PublicDirectoryResponse>(url, ALBUMS_TTL_MS, init);
  },

  getDirectoryTree(
    init: RequestInit = {},
  ): Promise<PublicDirectoryTreeResponse> {
    return publicCache.cachedGet<PublicDirectoryTreeResponse>(
      apiPaths.public.tree,
      ALBUMS_TTL_MS,
      init,
    );
  },

  getAlbumDetail(
    slug: string,
    options: { tz?: string } = {},
    init: RequestInit = {},
  ): Promise<PublicCloudAlbumDetail> {
    const url = withApiQuery(
      apiPaths.public.album(slug),
      options.tz ? { tz: options.tz } : undefined,
    );
    return publicCache.cachedGet<PublicCloudAlbumDetail>(url, ALBUMS_TTL_MS, init);
  },

  getAlbums<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.public.albums, ALBUMS_TTL_MS, init);
  },

  downloadMedia(mediaId: string, init: RequestInit = {}): Promise<Blob> {
    return requestBlob(apiPaths.public.mediaDownload(mediaId), init);
  },

  getPushSubscription(init: RequestInit = {}): Promise<PublicPushState> {
    return publicCache.cachedGet<PublicPushState>(
      apiPaths.public.pushSubscription,
      PUSH_TTL_MS,
      init,
    );
  },

  async setPushSubscription(payload: {
    enabled: boolean;
    locale?: 'zh-CN' | 'en-US';
    subscription?: PushSubscriptionJSON;
  }): Promise<PublicPushState> {
    const next = await requestJson<PublicPushState>(apiPaths.public.pushSubscription, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    // 直接用写接口返回值回填缓存，避免紧接一次冗余 GET
    return publicCache.set(apiPaths.public.pushSubscription, next, PUSH_TTL_MS);
  },

} as const;
