import { z } from 'zod';

import {
  createLocalizedTextSchema,
  type LocalizedTextValue,
} from './index.js';
import { SHORT_CODE_REGEX } from './short-url.js';

/** v2 树形文件夹最大嵌套深度（含根级目录为第 1 层）。 */
export const FOLDER_MAX_DEPTH = 8;

/** 访客端浏览器本地存储键名与容量上限（免登录、零云端个人相册）。 */
export const VISITOR_FAVORITES_STORAGE_KEY = 'ac_v2_favorites_v1';
export const VISITOR_FAVORITES_MAX_ITEMS = 500;
export const VISITOR_VIEW_HISTORY_STORAGE_KEY = 'ac_v2_view_history_v1';
export const VISITOR_VIEW_HISTORY_MAX_ITEMS = 200;
export const VISITOR_GRID_DENSITY_STORAGE_KEY = 'ac_v2_grid_density_v1';

/** 容器（文件夹/相册）可见性：公开可见 / 仅凭链接与密码访问 / 仅商家可见。 */
export const containerVisibilitySchema = z.enum([
  'public',
  'private',
  'hidden',
]);
export type ContainerVisibility = z.infer<typeof containerVisibilitySchema>;

/** 访客相册网格视图密度：小图 3 列 / 中图 2 列。 */
export const gridDensitySchema = z.enum(['small', 'medium']);
export type GridDensity = z.infer<typeof gridDensitySchema>;

/** 相册照片排序方向：按上传时间倒序 / 正序。 */
export const photoSortOrderSchema = z.enum(['desc', 'asc']);
export type PhotoSortOrder = z.infer<typeof photoSortOrderSchema>;

/** 分享链接目标类型（统一支持相册与文件夹）。 */
export const shareTargetTypeSchema = z.enum(['album', 'folder']);
export type ShareTargetType = z.infer<typeof shareTargetTypeSchema>;

/** 删除相册时的双模式选项：仅删相册保留照片 / 连同照片移入回收站。 */
export const albumDeleteModeSchema = z.enum(['album_only', 'with_media']);
export type AlbumDeleteMode = z.infer<typeof albumDeleteModeSchema>;

/** 商家文字水印位置九宫格。 */
export const WATERMARK_POSITIONS = [
  'top-left',
  'top-center',
  'top-right',
  'center-left',
  'center',
  'center-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
] as const;

export const watermarkPositionSchema = z.enum(WATERMARK_POSITIONS);
export type WatermarkPosition = z.infer<typeof watermarkPositionSchema>;

/** 全局默认文字水印配置（落盘于 store_settings.watermarkConfig）。 */
export const watermarkConfigSchema = z
  .object({
    text: z.string().trim().max(80).default(''),
    position: watermarkPositionSchema.default('bottom-right'),
    opacity: z.number().min(0.05).max(1).default(0.35),
    fontSize: z.number().int().min(10).max(96).default(24),
  })
  .strict();
export type WatermarkConfig = z.infer<typeof watermarkConfigSchema>;

export const DEFAULT_WATERMARK_CONFIG: WatermarkConfig = {
  text: '',
  position: 'bottom-right',
  opacity: 0.35,
  fontSize: 24,
};

/** 订阅提醒（Web Push）商家端配置（落盘于 store_settings.subscriptionSettings）。 */
export const subscriptionSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    debounceMinutes: z.number().int().min(2).max(30).default(10),
  })
  .strict();
export type SubscriptionSettings = z.infer<typeof subscriptionSettingsSchema>;

export const DEFAULT_SUBSCRIPTION_SETTINGS: SubscriptionSettings = {
  enabled: true,
  debounceMinutes: 10,
};

/** 商家端统一分享链接创建契约（相册/文件夹私密链接，可选访问密码）。 */
export const cloudShareCreateSchema = z
  .object({
    targetType: shareTargetTypeSchema,
    targetId: z.uuid(),
    expiresAt: z.iso.datetime({ offset: true }),
    password: z.string().min(8).max(200).optional(),
  })
  .strict();
export type CloudShareCreateInput = z.infer<typeof cloudShareCreateSchema>;

/** 商家端分享链接列表查询契约。 */
export const cloudShareListQuerySchema = z
  .object({
    targetType: shareTargetTypeSchema,
    targetId: z.uuid(),
  })
  .strict();

/** 访客端私密分享链接解锁契约。 */
export const cloudShareUnlockSchema = z
  .object({
    password: z.string().max(200).optional(),
  })
  .strict();

/** 访客端公开目录查询契约（folderSlug 省略或 root 表示根目录）。 */
export const publicDirectoryQuerySchema = z
  .object({
    folderSlug: z.string().trim().max(64).optional(),
  })
  .strict();

/** 商家端「订阅提醒」配置更新契约。 */
export const subscriptionSettingsUpdateSchema = subscriptionSettingsSchema;

const SAFE_RELATIVE_MEDIA_URL_REGEX =
  /^\/media\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?:\.[A-Za-z0-9]{1,8})?$/;

/** 安全媒体或公开 HTTP(S) URL 校验：拒绝 javascript:/data:/协议相对 URL 及含 userinfo 的地址。 */
export const safeMediaOrHttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_000)
  .refine((value) => {
    if (SAFE_RELATIVE_MEDIA_URL_REGEX.test(value)) {
      return value.length <= 500;
    }
    try {
      const parsed = new URL(value);
      return (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }, 'URL must be a safe /media path or public HTTP(S) URL without credentials');

function uniqueUuidArraySchema(maxItems: number) {
  return z
    .array(z.uuid())
    .min(1)
    .max(maxItems)
    .refine((ids) => new Set(ids).size === ids.length, 'Duplicate IDs are not allowed');
}

/** 商家名片与个人信息配置（无注销账号/改密/4 位上传密码字段）。 */
export const merchantProfileSettingsSchema = z
  .object({
    storeName: z.string().trim().min(1).max(120).optional(),
    logoUrl: safeMediaOrHttpUrlSchema.nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    contactQrUrl: safeMediaOrHttpUrlSchema.nullable().optional(),
    bio: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type MerchantProfileSettings = z.infer<
  typeof merchantProfileSettingsSchema
>;

/** 树形文件夹创建/更新入参契约。 */
const requiredLocalizedFolderNameSchema = createLocalizedTextSchema(120)
  .refine(
    (value): value is LocalizedTextValue => value != null,
    'Folder name is required',
  )
  .transform((value): LocalizedTextValue => value as LocalizedTextValue);

export const folderCreateSchema = z
  .object({
    parentId: z.uuid().nullable().optional(),
    name: requiredLocalizedFolderNameSchema,
    slug: z.string().trim().regex(SHORT_CODE_REGEX).optional(),
    coverMediaId: z.uuid().nullable().optional(),
    isPinned: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
    visibility: containerVisibilitySchema.optional(),
    showContactButton: z.boolean().optional(),
    watermarkEnabled: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    allowShare: z.boolean().optional(),
  })
  .strict();
export type FolderCreateInput = z.infer<typeof folderCreateSchema>;

export const folderUpdateSchema = z
  .object({
    parentId: z.uuid().nullable().optional(),
    name: requiredLocalizedFolderNameSchema.optional(),
    coverMediaId: z.uuid().nullable().optional(),
    isPinned: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
    visibility: containerVisibilitySchema.optional(),
    showContactButton: z.boolean().optional(),
    watermarkEnabled: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    allowShare: z.boolean().optional(),
  })
  .strict();
export type FolderUpdateInput = z.infer<typeof folderUpdateSchema>;

/** v2 极简相册创建/更新入参契约。 */
export const albumV2CreateSchema = z
  .object({
    folderId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    slug: z.string().trim().regex(SHORT_CODE_REGEX).optional(),
    description: z.string().max(20_000).optional(),
    coverMediaId: z.uuid().nullable().optional(),
    isPinned: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1_000_000).optional(),
    visibility: containerVisibilitySchema.optional(),
    showContactButton: z.boolean().optional(),
    watermarkEnabled: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    allowShare: z.boolean().optional(),
    defaultGridDensity: gridDensitySchema.optional(),
    photoSortOrder: photoSortOrderSchema.optional(),
  })
  .strict();
export type AlbumV2CreateInput = z.infer<typeof albumV2CreateSchema>;

export const albumV2UpdateSchema = albumV2CreateSchema
  .omit({ slug: true })
  .partial()
  .strict();
export type AlbumV2UpdateInput = z.infer<typeof albumV2UpdateSchema>;

/** 根目录/文件夹底部批量编辑契约。 */
export const directoryBatchItemSchema = z
  .object({
    kind: z.enum(['folder', 'album']),
    id: z.uuid(),
  })
  .strict();

const uniqueDirectoryItemsSchema = z
  .array(directoryBatchItemSchema)
  .min(1)
  .max(200)
  .refine(
    (items) =>
      new Set(items.map((item) => `${item.kind}:${item.id}`)).size ===
      items.length,
    'Duplicate directory items are not allowed',
  );

export const directoryBatchActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('move'),
      targetFolderId: z.uuid().nullable(),
      items: uniqueDirectoryItemsSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('delete'),
      items: uniqueDirectoryItemsSchema,
    })
    .strict(),
]);
export type DirectoryBatchAction = z.infer<typeof directoryBatchActionSchema>;

/** 相册批量挂载照片契约（POST /api/v1/admin/albums/:id/media）。 */
export const albumAttachMediaSchema = z
  .object({
    mediaIds: uniqueUuidArraySchema(500),
  })
  .strict();
export type AlbumAttachMediaInput = z.infer<typeof albumAttachMediaSchema>;

/** 相册内底部批量编辑照片契约。 */
export const albumMediaBatchActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('move'),
      targetAlbumId: z.uuid(),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('copy'),
      targetAlbumId: z.uuid(),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('remove_from_album'),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('trash'),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('download'),
      mediaIds: uniqueUuidArraySchema(200),
    })
    .strict(),
]);
export type AlbumMediaBatchAction = z.infer<typeof albumMediaBatchActionSchema>;

/** 「所有照片」底部批量编辑契约。 */
export const allMediaBatchActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('add_to_album'),
      targetAlbumId: z.uuid(),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('trash'),
      mediaIds: uniqueUuidArraySchema(500),
    })
    .strict(),
  z
    .object({
      action: z.literal('download'),
      mediaIds: uniqueUuidArraySchema(200),
    })
    .strict(),
]);
export type AllMediaBatchAction = z.infer<typeof allMediaBatchActionSchema>;

/** 回收站批量还原/彻底删除契约。 */
export const recycleBinBatchSchema = z
  .object({
    ids: uniqueUuidArraySchema(200),
  })
  .strict();
export type RecycleBinBatchInput = z.infer<typeof recycleBinBatchSchema>;

/** 访客端浏览器本地收藏条目（“添加到我的” = “我的收藏”）。 */
export const visitorFavoriteItemSchema = z
  .object({
    mediaId: z.uuid(),
    albumSlug: z.string().trim().min(1).max(200),
    albumTitle: z.string().trim().min(1).max(200),
    thumbUrl: safeMediaOrHttpUrlSchema,
    mediaKind: z.enum(['image', 'video']),
    savedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type VisitorFavoriteItem = z.infer<typeof visitorFavoriteItemSchema>;

/** 访客端图片级浏览历史条目（每图下标展示具体浏览日期时间）。 */
export const visitorViewHistoryItemSchema = z
  .object({
    mediaId: z.uuid(),
    albumSlug: z.string().trim().min(1).max(200),
    albumTitle: z.string().trim().min(1).max(200),
    thumbUrl: safeMediaOrHttpUrlSchema,
    mediaKind: z.enum(['image', 'video']),
    viewedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type VisitorViewHistoryItem = z.infer<
  typeof visitorViewHistoryItemSchema
>;
