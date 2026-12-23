import { sql } from 'drizzle-orm';
import type { LocalizedTextValue } from '@album-cloud/contracts';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const albumStatusEnum = pgEnum('album_status', [
  'draft',
  'published',
  'archived',
]);
export const albumVisibilityEnum = pgEnum('album_visibility', [
  'public',
  'private',
  'hidden',
]);
export const folderVisibilityEnum = pgEnum('folder_visibility', [
  'public',
  'private',
  'hidden',
]);
export const gridDensityEnum = pgEnum('grid_density', ['small', 'medium']);
export const photoSortOrderEnum = pgEnum('photo_sort_order', ['desc', 'asc']);
export const shareTargetTypeEnum = pgEnum('share_target_type', [
  'album',
  'folder',
]);
export const processingStatusEnum = pgEnum('media_processing_status', [
  'pending',
  'ready',
  'failed',
]);
export const mediaKindEnum = pgEnum('media_kind', ['image', 'video']);
export const mediaPublicationStatusEnum = pgEnum('media_publication_status', [
  'draft',
  'published',
  'archived',
]);
export const newArrivalCampaignStatusEnum = pgEnum(
  'new_arrival_campaign_status',
  ['pending_window', 'sending', 'completed', 'cancelled', 'skipped'],
);
export const albumItemTypeEnum = pgEnum('album_item_type', ['media']);
export const devicePlatformEnum = pgEnum('device_platform', [
  'browser',
  'unknown',
]);
export const recycleBinStatusEnum = pgEnum('recycle_bin_status', [
  'trashed',
  'restored',
  'purged',
]);
export const recycleResourceTypeEnum = pgEnum('recycle_resource_type', [
  'media',
  'album',
  'folder',
]);
export const taskKindEnum = pgEnum('task_kind', [
  'upload',
  'transcode',
  'translation',
  'report',
]);
export const taskStatusEnum = pgEnum('task_status', [
  'queued',
  'running',
  'retry',
  'cancelled',
  'succeeded',
  'failed',
]);
export const pushDeliveryStatusEnum = pgEnum('push_delivery_status', [
  'queued',
  'sent',
  'failed',
]);
export const resumableUploadStatusEnum = pgEnum('resumable_upload_status', [
  'active',
  'finalizing',
  'completed',
  'aborted',
]);

export const taskQueueTasks = pgTable(
  'task_queue_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: text('organization_id').notNull(),
    kind: taskKindEnum('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: taskStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    workerId: text('worker_id'),
    leaseToken: text('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('task_queue_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index('task_queue_claim_idx').on(
      table.status,
      table.availableAt,
      table.createdAt,
    ),
    index('task_queue_lease_idx').on(table.status, table.leaseUntil),
  ],
);

export const resumableUploadSessions = pgTable(
  'resumable_upload_sessions',
  {
    id: uuid('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    ownerId: text('owner_id').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: resumableUploadStatusEnum('status').notNull().default('active'),
    reservationId: text('reservation_id'),
    finalizationOwner: text('finalization_owner'),
    finalizationLeaseUntil: timestamp('finalization_lease_until', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('resumable_upload_status_lease_idx').on(
      table.status,
      table.finalizationLeaseUntil,
    ),
    index('resumable_upload_organization_idx').on(table.organizationId),
  ],
);

export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' })
    .notNull()
    .default(5 * 1024 * 1024 * 1024),
  singleFileMaxBytes: bigint('single_file_max_bytes', { mode: 'number' })
    .notNull()
    .default(128 * 1024 * 1024),
  maxVideoBytes: bigint('max_video_bytes', { mode: 'number' })
    .notNull()
    .default(500 * 1024 * 1024),
  recycleRetentionDays: integer('recycle_retention_days').notNull().default(30),
  usedBytes: bigint('used_bytes', { mode: 'number' }).notNull().default(0),
  reservedBytes: bigint('reserved_bytes', { mode: 'number' })
    .notNull()
    .default(0),
  mediaCount: integer('media_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    adminUserId: uuid('admin_user_id').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    deviceName: text('device_name').notNull().default('Browser'),
    platform: devicePlatformEnum('platform').notNull().default('browser'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    userAgentHint: text('user_agent_hint'),
  },
  (table) => [
    index('sessions_admin_user_id_idx').on(table.adminUserId),
    index('sessions_organization_id_idx').on(table.organizationId),
  ],
);

export const media = pgTable(
  'media',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull().unique(),
    originalName: text('original_name').notNull(),
    copyText: text('copy_text'),
    mimeType: text('mime_type').notNull(),
    kind: mediaKindEnum('kind').notNull().default('image'),
    publicationStatus: mediaPublicationStatusEnum('publication_status')
      .notNull()
      .default('published'),
    sortOrder: integer('sort_order').notNull().default(0),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sha256: text('sha256').notNull(),
    processingError: text('processing_error'),
    processingStatus: processingStatusEnum('processing_status')
      .notNull()
      .default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('media_sha256_idx').on(table.organizationId, table.sha256),
    index('media_organization_idx').on(table.organizationId),
    index('media_publication_sort_idx').on(
      table.organizationId,
      table.publicationStatus,
      table.sortOrder,
    ),
  ],
);

export const recycleBinItems = pgTable(
  'recycle_bin_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    resourceType: recycleResourceTypeEnum('resource_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull(),
    purgeAt: timestamp('purge_at', { withTimezone: true }).notNull(),
    deletedBy: uuid('deleted_by'),
    originalState: jsonb('original_state')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: recycleBinStatusEnum('status').notNull().default('trashed'),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    storagePrefix: text('storage_prefix'),
    cleanupPending: boolean('cleanup_pending').notNull().default(false),
    cleanupError: text('cleanup_error'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('recycle_bin_resource_idx').on(
      table.organizationId,
      table.resourceType,
      table.resourceId,
    ),
    index('recycle_bin_purge_idx').on(
      table.organizationId,
      table.status,
      table.purgeAt,
    ),
  ],
);

// v2 树形文件夹表：仅容纳子文件夹与子相册，不直接存放单张照片（服务层校验最大深度 <= 8 与防环）
export const folders = pgTable(
  'folders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references((): AnyPgColumn => folders.id, {
      onDelete: 'set null',
    }),
    slug: text('slug').notNull(),
    name: jsonb('name').$type<LocalizedTextValue>().notNull(),
    coverMediaId: uuid('cover_media_id').references(() => media.id, {
      onDelete: 'set null',
    }),
    isPinned: boolean('is_pinned').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    visibility: folderVisibilityEnum('visibility').notNull().default('public'),
    showContactButton: boolean('show_contact_button').notNull().default(true),
    watermarkEnabled: boolean('watermark_enabled').notNull().default(false),
    allowDownload: boolean('allow_download').notNull().default(true),
    allowShare: boolean('allow_share').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('folders_org_slug_uidx')
      .on(table.organizationId, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    index('folders_org_parent_order_idx')
      .on(
        table.organizationId,
        table.parentId,
        table.isPinned.desc(),
        table.sortOrder.asc(),
      )
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      'folders_no_self_parent_check',
      sql`${table.parentId} IS NULL OR ${table.parentId} <> ${table.id}`,
    ),
  ],
);

export const albums = pgTable(
  'albums',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    folderId: uuid('folder_id').references(() => folders.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description').notNull().default(''),
    status: albumStatusEnum('status').notNull().default('published'),
    visibility: albumVisibilityEnum('visibility').notNull().default('public'),
    coverMediaId: uuid('cover_media_id').references(() => media.id, {
      onDelete: 'set null',
    }),
    isPinned: boolean('is_pinned').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    showContactButton: boolean('show_contact_button').notNull().default(true),
    watermarkEnabled: boolean('watermark_enabled').notNull().default(false),
    allowDownload: boolean('allow_download').notNull().default(true),
    allowShare: boolean('allow_share').notNull().default(true),
    defaultGridDensity: gridDensityEnum('default_grid_density')
      .notNull()
      .default('small'),
    photoSortOrder: photoSortOrderEnum('photo_sort_order')
      .notNull()
      .default('desc'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publicFirstPublishedAt: timestamp('public_first_published_at', {
      withTimezone: true,
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('albums_organization_idx').on(table.organizationId),
    index('albums_org_folder_order_idx')
      .on(
        table.organizationId,
        table.folderId,
        table.isPinned.desc(),
        table.sortOrder.asc(),
      )
      .where(sql`${table.deletedAt} IS NULL`),
    index('albums_public_feed_idx').on(
      table.organizationId,
      table.status,
      table.visibility,
      table.updatedAt,
    ),
    index('albums_public_arrivals_idx')
      .on(table.organizationId, table.publicFirstPublishedAt)
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.status} = 'published' AND ${table.visibility} = 'public'`,
      ),
  ],
);

export const albumShareLinks = pgTable(
  'album_share_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    targetType: shareTargetTypeEnum('target_type').notNull().default('album'),
    targetId: uuid('target_id').notNull(),
    albumId: uuid('album_id').references(() => albums.id, {
      onDelete: 'cascade',
    }),
    folderId: uuid('folder_id').references(() => folders.id, {
      onDelete: 'cascade',
    }),
    tokenHash: text('token_hash').notNull().unique(),
    passwordHash: text('password_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    accessSessionHash: text('access_session_hash').unique(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('album_share_links_album_idx').on(
      table.organizationId,
      table.albumId,
    ),
    index('album_share_links_target_idx').on(
      table.organizationId,
      table.targetType,
      table.targetId,
    ),
    index('album_share_links_expiry_idx').on(table.expiresAt),
    check(
      'album_share_links_target_consistency_check',
      sql`(${table.targetType} = 'album' AND ${table.albumId} IS NOT NULL AND ${table.folderId} IS NULL AND ${table.targetId} = ${table.albumId}) OR (${table.targetType} = 'folder' AND ${table.folderId} IS NOT NULL AND ${table.albumId} IS NULL AND ${table.targetId} = ${table.folderId})`,
    ),
  ],
);

export const albumItems = pgTable(
  'album_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    albumId: uuid('album_id')
      .notNull()
      .references(() => albums.id, { onDelete: 'cascade' }),
    itemType: albumItemTypeEnum('item_type').notNull().default('media'),
    mediaId: uuid('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    caption: text('caption'),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('album_items_album_sort_idx').on(table.albumId, table.sortOrder),
    uniqueIndex('album_items_album_media_uidx').on(table.albumId, table.mediaId),
    check(
      'album_items_media_only_check',
      sql`${table.itemType} = 'media' AND ${table.mediaId} IS NOT NULL`,
    ),
  ],
);

export const visitors = pgTable('visitors', {
  id: uuid('id').defaultRandom().primaryKey(),
  visitorKeyHash: text('visitor_key_hash').notNull().unique(),
  newArrivalAlerts: boolean('new_arrival_alerts').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    endpointHash: text('endpoint_hash').notNull().unique(),
    endpointCiphertext: text('endpoint_ciphertext').notNull(),
    keysCiphertext: text('keys_ciphertext').notNull(),
    locale: text('locale').notNull().default('zh-CN'),
    active: boolean('active').notNull().default(true),
    lastDeliveredAt: timestamp('last_delivered_at', { withTimezone: true }),
    failureCount: integer('failure_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('push_subscriptions_visitor_idx').on(table.visitorId, table.active),
  ],
);

export const newArrivalCampaigns = pgTable(
  'new_arrival_campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    status: newArrivalCampaignStatusEnum('status')
      .notNull()
      .default('pending_window'),
    triggerSource: text('trigger_source').notNull().default('album_publish'),
    customTitle: jsonb('custom_title').$type<LocalizedTextValue | null>(),
    customBody: jsonb('custom_body').$type<LocalizedTextValue | null>(),
    windowEndsAt: timestamp('window_ends_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    targetAudienceCount: integer('target_audience_count').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCapCount: integer('skipped_cap_count').notNull().default(0),
    clickCount: integer('click_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('new_arrival_campaigns_org_status_idx').on(
      table.organizationId,
      table.status,
      table.windowEndsAt,
    ),
    index('new_arrival_campaigns_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export const newArrivalCampaignItems = pgTable(
  'new_arrival_campaign_items',
  {
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => newArrivalCampaigns.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id')
      .notNull()
      .references(() => albums.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.campaignId, table.albumId] }),
    index('new_arrival_campaign_items_album_idx').on(table.albumId),
  ],
);

export const pushDeliveries = pgTable(
  'push_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    campaignId: uuid('campaign_id').references(() => newArrivalCampaigns.id, {
      onDelete: 'cascade',
    }),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id').references(() => albums.id, {
      onDelete: 'cascade',
    }),
    status: pushDeliveryStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('push_deliveries_subscription_album_idx')
      .on(table.subscriptionId, table.albumId)
      .where(sql`${table.albumId} IS NOT NULL`),
    uniqueIndex('push_deliveries_campaign_subscription_uidx')
      .on(table.campaignId, table.subscriptionId)
      .where(sql`${table.campaignId} IS NOT NULL`),
    index('push_deliveries_subscription_sent_idx').on(
      table.subscriptionId,
      table.status,
      table.sentAt,
    ),
    index('push_deliveries_album_status_idx')
      .on(table.albumId, table.status)
      .where(sql`${table.albumId} IS NOT NULL`),
  ],
);

export const storeSettings = pgTable(
  'store_settings',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.key] }),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    adminUserId: uuid('admin_user_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    summary: jsonb('summary')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('audit_logs_created_at_idx').on(table.createdAt),
    index('audit_logs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export const shortLinks = pgTable(
  'short_links',
  {
    code: text('code').primaryKey(),
    targetType: text('target_type').notNull(),
    targetKey: text('target_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('short_links_target_uidx').on(table.targetType, table.targetKey),
    check(
      'short_links_target_type_check',
      sql`${table.targetType} IN ('album', 'folder')`,
    ),
  ],
);

export const socialProfiles = pgTable(
  'social_profiles',
  {
    handle: text('handle').primaryKey(),
    displayName: text('display_name').notNull(),
    socialLinks: jsonb('social_links')
      .$type<Array<{ platform: string; handleOrUrl: string }>>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('social_profiles_created_at_idx').on(table.createdAt)],
);

// 统一 API 幂等记录表：按业务域 + 客户端 Idempotency-Key 缓存响应并在重放时校验请求摘要
export const apiIdempotencyRecords = pgTable(
  'api_idempotency_records',
  {
    scope: text('scope').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    responseBody: jsonb('response_body').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.idempotencyKey] }),
    index('api_idempotency_records_expires_at_idx').on(table.expiresAt),
  ],
);

export const schema = {
  organizations,
  sessions,
  taskQueueTasks,
  resumableUploadSessions,
  shortLinks,
  socialProfiles,
  apiIdempotencyRecords,
  media,
  recycleBinItems,
  folders,
  albums,
  albumShareLinks,
  albumItems,
  visitors,
  pushSubscriptions,
  newArrivalCampaigns,
  newArrivalCampaignItems,
  pushDeliveries,
  storeSettings,
  auditLogs,
};
