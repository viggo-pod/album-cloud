import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import {
  FOLDER_MAX_DEPTH,
  generateShortCode,
  recycleBinBatchSchema,
} from '@album-cloud/contracts';
import { z } from 'zod';

import {
  albumItems,
  albums,
  apiIdempotencyRecords,
  auditLogs,
  folders,
  media,
  organizations,
  recycleBinItems,
  resumableUploadSessions,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  tApi,
  type ApiMessageKey,
} from '../i18n/index.js';
import { LocalStorageAdapter, type StorageAdapter } from '../infra/storage.js';
import {
  revokePublicPrefixForDeletedMedia,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeConfig,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { scheduleAlbumExpiration } from './album-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';
import {
  sendFeishuWebhookMessage,
  type FeishuWebhookConfig,
} from './feishu-webhook.js';
import {
  assertTrustedOrigin,
  requirePermission,
  requireTrustedAppOrigin,
  type AuthenticatedAdmin,
} from './auth.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RESUMABLE_UPLOAD_ABANDONMENT_MS = DAY_MS;
const RESUMABLE_UPLOAD_RETENTION_MS = 30 * DAY_MS;

export function resumableUploadAbandonmentCutoff(now: Date): Date {
  return new Date(now.getTime() - RESUMABLE_UPLOAD_ABANDONMENT_MS);
}

export function resumableUploadRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - RESUMABLE_UPLOAD_RETENTION_MS);
}

async function cleanupResumableUploads(
  database: Database,
  storage: StorageAdapter,
  mediaRoot: string,
  now: Date,
  execute: boolean,
): Promise<number> {
  const abandonmentCutoff = resumableUploadAbandonmentCutoff(now);
  const abandoned = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(
      and(
        lte(resumableUploadSessions.updatedAt, abandonmentCutoff),
        or(
          eq(resumableUploadSessions.status, 'active'),
          and(
            eq(resumableUploadSessions.status, 'finalizing'),
            or(
              isNull(resumableUploadSessions.finalizationLeaseUntil),
              lte(resumableUploadSessions.finalizationLeaseUntil, now),
            ),
          ),
        ),
      ),
    );
  if (!execute) return abandoned.length;

  for (const session of abandoned) {
    const [aborted] = await database
      .update(resumableUploadSessions)
      .set({
        status: 'aborted',
        finalizationOwner: null,
        finalizationLeaseUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, session.id),
          lte(resumableUploadSessions.updatedAt, abandonmentCutoff),
          or(
            eq(resumableUploadSessions.status, 'active'),
            and(
              eq(resumableUploadSessions.status, 'finalizing'),
              or(
                isNull(resumableUploadSessions.finalizationLeaseUntil),
                lte(resumableUploadSessions.finalizationLeaseUntil, now),
              ),
            ),
          ),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    if (aborted) {
      await storage.deletePrefix(`.uploads/${session.id}/chunks`);
      await rm(join(mediaRoot, '.uploads', session.id), {
        recursive: true,
        force: true,
      });
    }
  }

  const abortedSessions = await database
    .select({ id: resumableUploadSessions.id })
    .from(resumableUploadSessions)
    .where(eq(resumableUploadSessions.status, 'aborted'));
  for (const session of abortedSessions) {
    await storage.deletePrefix(`.uploads/${session.id}/chunks`);
    await rm(join(mediaRoot, '.uploads', session.id), {
      recursive: true,
      force: true,
    });
  }

  const retainedUntil = resumableUploadRetentionCutoff(now);
  const expiredTerminalSessions = await database
    .delete(resumableUploadSessions)
    .where(
      and(
        lte(resumableUploadSessions.updatedAt, retainedUntil),
        or(
          eq(resumableUploadSessions.status, 'aborted'),
          eq(resumableUploadSessions.status, 'completed'),
        ),
      ),
    )
    .returning({ id: resumableUploadSessions.id });
  for (const session of expiredTerminalSessions) {
    await storage.deletePrefix(`.uploads/${session.id}/chunks`);
    await rm(join(mediaRoot, '.uploads', session.id), {
      recursive: true,
      force: true,
    });
  }
  return abandoned.length;
}
export const DEFAULT_RECYCLE_RETENTION_DAYS = 30;
export const DEFAULT_STORAGE_WARNING_PERCENT = 80;
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

const MAX_SAFE_ENTITLEMENT_QUOTA_BYTES = 10 * 1024 * 1024 * 1024 * 1024;
const MAX_SAFE_ENTITLEMENT_FILE_BYTES = 2 * 1024 * 1024 * 1024;

export const entitlementSchema = z
  .object({
    storageQuotaBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_QUOTA_BYTES)
      .optional(),
    singleFileMaxBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_FILE_BYTES)
      .optional(),
    maxVideoBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_SAFE_ENTITLEMENT_FILE_BYTES)
      .optional(),
    recycleRetentionDays: z.number().int().min(30).max(3_650).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.storageQuotaBytes !== undefined &&
      value.singleFileMaxBytes !== undefined &&
      value.singleFileMaxBytes > value.storageQuotaBytes
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['singleFileMaxBytes'],
        message: 'Single file limit cannot exceed storage quota',
      });
    }
    if (
      value.storageQuotaBytes !== undefined &&
      value.maxVideoBytes !== undefined &&
      value.maxVideoBytes > value.storageQuotaBytes
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxVideoBytes'],
        message: 'Video limit cannot exceed storage quota',
      });
    }
  });

export class StorageLimitError extends Error {
  readonly messageKey: ApiMessageKey;

  constructor(
    public readonly code:
      | 'STORAGE_QUOTA_EXCEEDED'
      | 'SINGLE_FILE_LIMIT_EXCEEDED'
      | 'VIDEO_FILE_LIMIT_EXCEEDED',
    message: string,
    public readonly details: Record<string, number> = {},
  ) {
    super(message);
    this.name = 'StorageLimitError';
    switch (code) {
      case 'STORAGE_QUOTA_EXCEEDED':
        this.messageKey = 'api.storage.membershipStorageQuota';
        break;
      default:
        this.messageKey = 'api.storage.membershipSingleFileLimit';
        break;
    }
  }
}

type StorageExecutor = Pick<
  Database,
  'select' | 'insert' | 'update' | 'delete'
>;

export interface StorageReservationFence {
  sessionId: string;
  finalizationOwner: string;
}

export interface OrganizationEntitlementRecord {
  organizationId: string;
  storageQuotaBytes: number;
  singleFileMaxBytes: number;
  maxVideoBytes: number;
  recycleRetentionDays: number;
  updatedAt: Date;
}

export interface OrganizationStorageUsageRecord {
  organizationId: string;
  usedBytes: number;
  reservedBytes: number;
  mediaCount: number;
  updatedAt: Date;
}

export interface StorageReservationRecord {
  id: string;
  organizationId: string;
  idempotencyKey: string;
  bytes: number;
  mediaCount: number;
  status: 'pending' | 'committed' | 'released' | 'expired';
  expiresAt: Date;
  createdAt: Date;
  finalizedAt: Date | null;
}

const pendingStorageReservations = new Map<string, StorageReservationRecord>();

export async function ensureOrganizationEntitlement(
  database: StorageExecutor,
  organizationId: string,
): Promise<OrganizationEntitlementRecord> {
  const [org] = await database
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);
  if (!org) throw new Error('Organization was not found');
  return {
    organizationId: org.id,
    storageQuotaBytes: org.storageQuotaBytes,
    singleFileMaxBytes: org.singleFileMaxBytes,
    maxVideoBytes: org.maxVideoBytes,
    recycleRetentionDays: org.recycleRetentionDays,
    updatedAt: org.updatedAt,
  };
}

export async function ensureStorageUsage(
  database: StorageExecutor,
  organizationId: string,
): Promise<OrganizationStorageUsageRecord> {
  const [org] = await database
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);
  if (!org) throw new Error('Organization was not found');
  return {
    organizationId: org.id,
    usedBytes: org.usedBytes,
    reservedBytes: org.reservedBytes,
    mediaCount: org.mediaCount,
    updatedAt: org.updatedAt,
  };
}

export async function storageUsage(
  database: StorageExecutor,
  organizationId: string,
): Promise<{
  usedBytes: number;
  reservedBytes: number;
  mediaCount: number;
}> {
  const usage = await ensureStorageUsage(database, organizationId);
  return {
    usedBytes: usage.usedBytes,
    reservedBytes: usage.reservedBytes,
    mediaCount: usage.mediaCount,
  };
}

export async function storageSnapshot(
  database: StorageExecutor,
  organizationId: string,
) {
  const entitlement = await ensureOrganizationEntitlement(
    database,
    organizationId,
  );
  const usage = await storageUsage(database, organizationId);
  const warningBytes = Math.floor(
    entitlement.storageQuotaBytes * (DEFAULT_STORAGE_WARNING_PERCENT / 100),
  );
  return {
    entitlement,
    usage,
    warningBytes,
    warning: usage.usedBytes + usage.reservedBytes >= warningBytes,
    overQuota:
      usage.usedBytes + usage.reservedBytes > entitlement.storageQuotaBytes,
  };
}

export function purgeAtFrom(
  now: Date,
  retentionDays: number = DEFAULT_RECYCLE_RETENTION_DAYS,
): Date {
  return new Date(now.getTime() + Math.max(30, retentionDays) * DAY_MS);
}

export interface StorageQuotaAlertResult {
  tier: '80' | '90' | '100' | null;
  percent: number;
  usedBytes: number;
  quotaBytes: number;
  notified: boolean;
}

/**
 * 存储配额阶梯预警（80% / 90% / 100%）：
 * 当 Cloudflare R2 或本地存储空间达到阈值阶梯时触发飞书 Webhook 告警。
 * 基于 store_settings.storage_quota_alert_state 持久化已通知阶梯，阶梯内严格幂等防重发；
 * 当清理释放空间降级后自动重置状态，保障下次再次升阶时能正常预警。
 */
export async function checkAndNotifyStorageQuotaAlert(
  database: Database,
  organizationId: string,
  options?: {
    feishuWebhook?: FeishuWebhookConfig;
    storeName?: string;
    now?: Date;
    fetchImpl?: typeof fetch;
  },
): Promise<StorageQuotaAlertResult> {
  const entitlement = await ensureOrganizationEntitlement(
    database,
    organizationId,
  );
  const usage = await storageUsage(database, organizationId);
  const totalUsed = usage.usedBytes + usage.reservedBytes;
  const quota = entitlement.storageQuotaBytes;
  const percent = quota > 0 ? (totalUsed / quota) * 100 : 0;

  let currentTier: '80' | '90' | '100' | null = null;
  if (percent >= 100) {
    currentTier = '100';
  } else if (percent >= 90) {
    currentTier = '90';
  } else if (percent >= 80) {
    currentTier = '80';
  }

  const [existingSetting] = await database
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, organizationId),
        eq(storeSettings.key, 'storage_quota_alert_state'),
      ),
    )
    .limit(1);

  const state =
    (existingSetting?.value as { lastNotifiedTier?: string | null } | undefined) ??
    {};
  const lastTier = state.lastNotifiedTier ?? null;

  let notified = false;
  if (currentTier !== lastTier) {
    if (currentTier && options?.feishuWebhook?.webhookUrl) {
      const storeLabel = options.storeName?.trim() || 'Album Cloud';
      const formatGb = (bytes: number) =>
        (bytes / (1024 * 1024 * 1024)).toFixed(2);
      const usedGb = formatGb(totalUsed);
      const quotaGb = formatGb(quota);
      const roundedPercent = Math.round(percent);

      let text: string;
      if (currentTier === '100') {
        text = `[${storeLabel}] ⚠️ 存储空间已达配额上限（${roundedPercent}%）：当前已用 ${usedGb} GB / 总配额 ${quotaGb} GB。新媒体上传已被系统拦截，请尽快清理回收站或联系服务商扩容！`;
      } else if (currentTier === '90') {
        text = `[${storeLabel}] ⚠️ 存储空间容量高度预警（${roundedPercent}%）：当前已用 ${usedGb} GB / 总配额 ${quotaGb} GB。空间即将耗尽，请注意及时清理废片或扩容，避免现场上传中断。`;
      } else {
        text = `[${storeLabel}] 📢 存储空间容量预警（${roundedPercent}%）：当前已用 ${usedGb} GB / 总配额 ${quotaGb} GB。建议关注存储容量使用情况，避免拍摄高峰期上传受阻。`;
      }

      await sendFeishuWebhookMessage(
        options.feishuWebhook,
        text,
        options.fetchImpl,
      ).catch(() => undefined);
      notified = true;
    }

    const now = options?.now ?? new Date();
    await database
      .insert(storeSettings)
      .values({
        organizationId,
        key: 'storage_quota_alert_state',
        value: {
          lastNotifiedTier: currentTier,
          updatedAt: now.toISOString(),
          usedBytes: totalUsed,
          quotaBytes: quota,
        },
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [storeSettings.organizationId, storeSettings.key],
        set: {
          value: {
            lastNotifiedTier: currentTier,
            updatedAt: now.toISOString(),
            usedBytes: totalUsed,
            quotaBytes: quota,
          },
          updatedAt: now,
        },
      });
  }

  return {
    tier: currentTier,
    percent,
    usedBytes: totalUsed,
    quotaBytes: quota,
    notified,
  };
}

export async function assertStorageCapacity(
  database: StorageExecutor,
  organizationId: string,
  bytes: number,
  kind: 'image' | 'video' = 'image',
): Promise<OrganizationEntitlementRecord> {
  const entitlement = await ensureOrganizationEntitlement(
    database,
    organizationId,
  );
  const usage = await storageUsage(database, organizationId);
  const singleFileLimit =
    kind === 'video'
      ? Math.min(entitlement.singleFileMaxBytes, entitlement.maxVideoBytes)
      : entitlement.singleFileMaxBytes;
  if (bytes > singleFileLimit) {
    throw new StorageLimitError(
      kind === 'video'
        ? 'VIDEO_FILE_LIMIT_EXCEEDED'
        : 'SINGLE_FILE_LIMIT_EXCEEDED',
      'Upload exceeds the membership single-file limit',
      { limit: singleFileLimit, requested: bytes },
    );
  }
  if (
    usage.usedBytes + usage.reservedBytes + bytes >
    entitlement.storageQuotaBytes
  ) {
    throw new StorageLimitError(
      'STORAGE_QUOTA_EXCEEDED',
      'Upload exceeds the membership storage quota',
      {
        quota: entitlement.storageQuotaBytes,
        used: usage.usedBytes,
        reserved: usage.reservedBytes,
        requested: bytes,
      },
    );
  }
  return entitlement;
}

export async function reserveStorage(
  database: Database,
  input: {
    organizationId: string;
    bytes: number;
    mediaCount: number;
    idempotencyKey?: string;
    now?: Date;
  },
  fence?: StorageReservationFence,
): Promise<StorageReservationRecord> {
  const now = input.now ?? new Date();
  const idempotencyKey = input.idempotencyKey ?? randomUUID();
  return database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) throw new Error('Upload finalization lease was lost');
    }
    await transaction.execute(
      sql`select id from organizations where id = ${input.organizationId} for update`,
    );
    const [organization] = await transaction
      .select()
      .from(organizations)
      .where(eq(organizations.id, input.organizationId))
      .limit(1);
    if (!organization) throw new Error('Organization was not found');
    const availableBytes =
      organization.storageQuotaBytes -
      organization.usedBytes -
      organization.reservedBytes;
    if (input.bytes > availableBytes) {
      throw new StorageLimitError(
        'STORAGE_QUOTA_EXCEEDED',
        'Upload exceeds the membership storage quota',
        {
          quota: organization.storageQuotaBytes,
          used: organization.usedBytes,
          reserved: organization.reservedBytes,
          requested: input.bytes,
        },
      );
    }
    const reservation: StorageReservationRecord = {
      id: randomUUID(),
      organizationId: input.organizationId,
      idempotencyKey,
      bytes: input.bytes,
      mediaCount: input.mediaCount,
      status: 'pending',
      expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
      createdAt: now,
      finalizedAt: null,
    };
    await transaction
      .update(organizations)
      .set({
        reservedBytes: sql`${organizations.reservedBytes} + ${input.bytes}`,
        updatedAt: now,
      })
      .where(eq(organizations.id, input.organizationId));
    pendingStorageReservations.set(reservation.id, reservation);
    return reservation;
  });
}

export async function finalizeStorageReservation(
  database: Database,
  reservationId: string,
  committedBytes: number,
  committedMediaCount: number,
  now = new Date(),
  fence?: { sessionId: string; finalizationOwner: string },
): Promise<boolean> {
  const reservation = pendingStorageReservations.get(reservationId);
  if (!reservation) return false;
  if (reservation.status === 'committed') return true;
  if (reservation.status !== 'pending') return false;
  return database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, now),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) return false;
    }
    await transaction.execute(
      sql`select id from organizations where id = ${reservation.organizationId} for update`,
    );
    await transaction
      .update(organizations)
      .set({
        usedBytes: sql`${organizations.usedBytes} + ${committedBytes}`,
        reservedBytes: sql`greatest(${organizations.reservedBytes} - ${reservation.bytes}, 0)`,
        mediaCount: sql`${organizations.mediaCount} + ${committedMediaCount}`,
        updatedAt: now,
      })
      .where(eq(organizations.id, reservation.organizationId));
    reservation.status = 'committed';
    reservation.bytes = committedBytes;
    reservation.mediaCount = committedMediaCount;
    reservation.finalizedAt = now;
    pendingStorageReservations.delete(reservationId);
    return true;
  });
}

export async function releaseStorageReservation(
  database: Database,
  reservationId: string,
  status: 'released' | 'expired' = 'released',
  now = new Date(),
  fence?: StorageReservationFence,
): Promise<void> {
  const reservation = pendingStorageReservations.get(reservationId);
  if (!reservation || reservation.status !== 'pending') return;
  await database.transaction(async (transaction) => {
    if (fence) {
      const [lease] = await transaction
        .select({ id: resumableUploadSessions.id })
        .from(resumableUploadSessions)
        .where(
          and(
            eq(resumableUploadSessions.id, fence.sessionId),
            eq(resumableUploadSessions.status, 'finalizing'),
            eq(
              resumableUploadSessions.finalizationOwner,
              fence.finalizationOwner,
            ),
            gt(resumableUploadSessions.finalizationLeaseUntil, new Date()),
          ),
        )
        .for('update')
        .limit(1);
      if (!lease) return;
    }
    await transaction.execute(
      sql`select id from organizations where id = ${reservation.organizationId} for update`,
    );
    await transaction
      .update(organizations)
      .set({
        reservedBytes: sql`greatest(${organizations.reservedBytes} - ${reservation.bytes}, 0)`,
        updatedAt: now,
      })
      .where(eq(organizations.id, reservation.organizationId));
    reservation.status = status;
    reservation.finalizedAt = now;
    pendingStorageReservations.delete(reservationId);
  });
}

function sendError(
  reply: {
    code: (status: number) => { send: (body: unknown) => void };
    request: { id: string };
  },
  code: string,
  messageKey: ApiMessageKey,
  statusCode: number,
  details?: Record<string, unknown>,
): void {
  sendLocalizedError(reply as Parameters<typeof sendLocalizedError>[0], {
    status: statusCode,
    code,
    messageKey,
    details,
    requestId: reply.request.id,
  });
}

async function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

async function backupManifestIsFresh(
  manifestPath = process.env.BACKUP_MANIFEST_PATH ??
    './backups/backup-manifest.json',
  requiredAt?: Date,
): Promise<boolean> {
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as {
      startedAt?: string;
      databaseSnapshotAt?: string;
      mediaSnapshotAt?: string;
      completedAt?: string;
      coverageThroughAt?: string;
      writesQuiesced?: boolean;
      snapshotMode?: string;
      database?: string;
      media?: string;
      databaseSha256?: string;
      mediaSha256?: string;
    };
    const isOnlineHotBackup = manifest.snapshotMode === 'pg-online-hot-backup';
    const isLegacyQuiesced = manifest.snapshotMode === 'soft-delete-retention';
    if (!isOnlineHotBackup && !isLegacyQuiesced) {
      return false;
    }
    if (
      !manifest.completedAt ||
      !manifest.startedAt ||
      !manifest.databaseSnapshotAt ||
      !manifest.database ||
      !manifest.coverageThroughAt ||
      !manifest.databaseSha256
    ) {
      return false;
    }
    const completedAt = Date.parse(manifest.completedAt);
    const startedAt = Date.parse(manifest.startedAt);
    const databaseSnapshotAt = Date.parse(manifest.databaseSnapshotAt);
    const coverageThroughAt = Date.parse(manifest.coverageThroughAt);
    const maxAgeHours = Number(process.env.BACKUP_MAX_AGE_HOURS ?? 24);
    if (
      !Number.isFinite(completedAt) ||
      !Number.isFinite(startedAt) ||
      !Number.isFinite(databaseSnapshotAt) ||
      !Number.isFinite(coverageThroughAt) ||
      startedAt > databaseSnapshotAt ||
      databaseSnapshotAt > completedAt ||
      !Number.isFinite(maxAgeHours) ||
      maxAgeHours <= 0 ||
      completedAt > Date.now() ||
      Date.now() - completedAt > maxAgeHours * 60 * 60 * 1000
    ) {
      return false;
    }
    const backupDirectory = dirname(manifestPath);
    if (isOnlineHotBackup) {
      if (coverageThroughAt !== databaseSnapshotAt) return false;
      if (requiredAt && coverageThroughAt < requiredAt.getTime()) return false;
      const databaseSha256 = await sha256File(
        join(backupDirectory, manifest.database),
      );
      return databaseSha256 === manifest.databaseSha256;
    }

    // 兼容历史停机一致性快照（soft-delete-retention）
    if (
      manifest.writesQuiesced !== true ||
      !manifest.mediaSnapshotAt ||
      !manifest.media ||
      !manifest.mediaSha256
    ) {
      return false;
    }
    const mediaSnapshotAt = Date.parse(manifest.mediaSnapshotAt);
    if (
      !Number.isFinite(mediaSnapshotAt) ||
      databaseSnapshotAt > mediaSnapshotAt ||
      mediaSnapshotAt > completedAt ||
      coverageThroughAt !== mediaSnapshotAt
    ) {
      return false;
    }
    if (requiredAt && coverageThroughAt < requiredAt.getTime()) return false;
    const [databaseSha256, mediaSha256] = await Promise.all([
      sha256File(join(backupDirectory, manifest.database)),
      sha256File(join(backupDirectory, manifest.media)),
    ]);
    return (
      databaseSha256 === manifest.databaseSha256 &&
      mediaSha256 === manifest.mediaSha256
    );
  } catch {
    return false;
  }
}

export async function createRecycleBinItem(
  database: StorageExecutor,
  input: {
    organizationId: string;
    resourceType: 'media' | 'album' | 'folder';
    resourceId: string;
    deletedAt: Date;
    purgeAt: Date;
    deletedBy: string | null;
    originalState?: Record<string, unknown>;
  },
): Promise<void> {
  await database
    .insert(recycleBinItems)
    .values({ ...input, originalState: input.originalState ?? {} })
    .onConflictDoUpdate({
      target: [
        recycleBinItems.organizationId,
        recycleBinItems.resourceType,
        recycleBinItems.resourceId,
      ],
      set: {
        deletedAt: input.deletedAt,
        purgeAt: input.purgeAt,
        deletedBy: input.deletedBy,
        originalState: input.originalState ?? {},
        status: 'trashed',
        restoredAt: null,
        purgedAt: null,
        storagePrefix: null,
        cleanupPending: false,
        cleanupError: null,
        version: sql`${recycleBinItems.version} + 1`,
      },
    });
}

function resolveLocalizedDisplayName(
  value: unknown,
  fallback: string,
): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['zh-CN'] === 'string' && record['zh-CN'].trim()) {
      return record['zh-CN'];
    }
    if (typeof record['en-US'] === 'string' && record['en-US'].trim()) {
      return record['en-US'];
    }
    for (const candidate of Object.values(record)) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate;
      }
    }
  }
  return fallback;
}

async function restoreRecycleItem(
  database: Database,
  storage: StorageAdapter,
  organizationId: string,
  recycleId: string,
  admin: AuthenticatedAdmin,
  restoreOptions?: { restoreOriginalMediaPublication?: boolean },
): Promise<Record<string, unknown> | null> {
  return database.transaction(async (transaction) => {
    // 严格遵守全局锁序：首行获取 folders-tree:<orgId> 顾问锁，避免与目录/相册删除产生 AB-BA 死锁
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${organizationId}`}))`,
    );
    await transaction.execute(
      sql`select id from recycle_bin_items where id = ${recycleId} and organization_id = ${organizationId} for update`,
    );
    const [item] = await transaction
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.id, recycleId),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      )
      .limit(1);
    if (!item) return null;
    if (item.status === 'purged') throw new Error('PURGED');
    if (item.status === 'restored')
      return {
        id: item.resourceId,
        idempotent: true,
        resourceType: item.resourceType,
      };
    if (item.purgeAt <= new Date()) throw new Error('EXPIRED');
    const originalProcessingStatus =
      item.originalState.processingStatus === 'pending' ||
      item.originalState.processingStatus === 'failed' ||
      item.originalState.processingStatus === 'ready'
        ? item.originalState.processingStatus
        : 'ready';
    let restoredStatus: string =
      item.resourceType === 'folder' ? 'hidden' : 'archived';
    if (item.resourceType === 'media') {
      const [record] = await transaction
        .select({
          id: media.id,
          storageKey: media.storageKey,
          kind: media.kind,
        })
        .from(media)
        .where(
          and(
            eq(media.id, item.resourceId),
            eq(media.organizationId, organizationId),
          ),
        )
        .limit(1);
      if (!record) throw new Error('GONE');
      if (record.kind === 'image') {
        const prefix = record.storageKey.slice(
          0,
          record.storageKey.lastIndexOf('/'),
        );
        const [origExists, thumbnailExists, mediumExists] = await Promise.all([
          storage.exists(record.storageKey),
          storage.exists(`${prefix}/thumbnail.webp`),
          storage.exists(`${prefix}/medium.webp`),
        ]);
        if (!origExists || !thumbnailExists || !mediumExists) {
          throw new Error('GONE');
        }
      } else if (!(await storage.exists(record.storageKey))) {
        throw new Error('GONE');
      }

      // v2 回收站还原单图时恢复原发布状态（默认 published，可见性由所属相册/文件夹容器控制）；旧路由保持 archived
      const nextPublicationStatus =
        restoreOptions?.restoreOriginalMediaPublication &&
        item.originalState.status === 'published'
          ? ('published' as const)
          : ('archived' as const);
      restoredStatus = nextPublicationStatus;

      // 若需重挂回活跃原相册，严格先按 id ASC 锁 albums 再更新 media 并写入 album_items（遵守 albums -> media 锁序）
      const savedAlbumIdsParsed = z
        .array(z.uuid())
        .safeParse(item.originalState.albumIds);
      const candidateAlbumIds =
        savedAlbumIdsParsed.success && savedAlbumIdsParsed.data.length > 0
          ? Array.from(new Set(savedAlbumIdsParsed.data)).sort()
          : [];
      const activeAlbums =
        candidateAlbumIds.length > 0
          ? await transaction
              .select({ id: albums.id })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.id, candidateAlbumIds),
                  isNull(albums.deletedAt),
                ),
              )
              .orderBy(asc(albums.id))
              .for('update')
          : [];

      await transaction
        .update(media)
        .set({
          deletedAt: null,
          publicationStatus: nextPublicationStatus,
          processingStatus: originalProcessingStatus,
        })
        .where(
          and(
            eq(media.id, record.id),
            eq(media.organizationId, organizationId),
          ),
        );

      if (activeAlbums.length > 0) {
        const activeAlbumIds = activeAlbums.map((row) => row.id);
        const existingLinks = await transaction
          .select({ albumId: albumItems.albumId })
          .from(albumItems)
          .where(
            and(
              inArray(albumItems.albumId, activeAlbumIds),
              eq(albumItems.mediaId, record.id),
            ),
          );
        const linkedSet = new Set(existingLinks.map((row) => row.albumId));
        const missingAlbumIds = activeAlbumIds.filter(
          (albumId) => !linkedSet.has(albumId),
        );
        if (missingAlbumIds.length > 0) {
          const maxOrders = await transaction
            .select({
              albumId: albumItems.albumId,
              maxOrder: sql<number>`coalesce(max(${albumItems.sortOrder}), -1)::int`,
            })
            .from(albumItems)
            .where(inArray(albumItems.albumId, missingAlbumIds))
            .groupBy(albumItems.albumId);
          const maxOrderMap = new Map(
            maxOrders.map((row) => [row.albumId, Number(row.maxOrder)]),
          );
          await transaction
            .insert(albumItems)
            .values(
              missingAlbumIds.map((albumId) => ({
                albumId,
                itemType: 'media' as const,
                mediaId: record.id,
                caption: null,
                sortOrder: (maxOrderMap.get(albumId) ?? -1) + 1,
              })),
            )
            .onConflictDoNothing();
        }
      }
    } else if (item.resourceType === 'album') {
      const [restored] = await transaction
        .update(albums)
        .set({
          deletedAt: null,
          status: 'archived',
          folderId: sql<string | null>`CASE
            WHEN ${albums.folderId} IS NOT NULL AND EXISTS (
              SELECT 1 FROM ${folders} f
              WHERE f.id = ${albums.folderId}
                AND f.organization_id = ${organizationId}
                AND f.deleted_at IS NULL
            ) THEN ${albums.folderId}
            ELSE NULL
          END`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(albums.id, item.resourceId),
            eq(albums.organizationId, organizationId),
          ),
        )
        .returning({
          id: albums.id,
          organizationId: albums.organizationId,
          folderId: albums.folderId,
        });
      if (!restored) throw new Error('GONE');
      await scheduleAlbumExpiration(transaction, {
        albumId: restored.id,
        expiresAt: null,
        organizationId: restored.organizationId,
      });

      // 双向兜底：若该相册曾以 with_media 删除且部分照片已先被还原，还原相册时自动补回缺失的活跃照片关联
      const savedMediaIdsParsed = z
        .array(z.uuid())
        .safeParse(item.originalState.mediaIds);
      if (savedMediaIdsParsed.success && savedMediaIdsParsed.data.length > 0) {
        const candidateMediaIds = Array.from(new Set(savedMediaIdsParsed.data));
        const activeMediaRows = await transaction
          .select({ id: media.id })
          .from(media)
          .where(
            and(
              eq(media.organizationId, organizationId),
              inArray(media.id, candidateMediaIds),
              isNull(media.deletedAt),
            ),
          )
          .orderBy(asc(media.id))
          .for('share');
        if (activeMediaRows.length > 0) {
          const activeMediaSet = new Set(activeMediaRows.map((row) => row.id));
          const existingItems = await transaction
            .select({
              mediaId: albumItems.mediaId,
              sortOrder: albumItems.sortOrder,
            })
            .from(albumItems)
            .where(eq(albumItems.albumId, restored.id));
          const existingSet = new Set(existingItems.map((row) => row.mediaId));
          let nextOrder = existingItems.reduce(
            (max, row) => Math.max(max, row.sortOrder),
            -1,
          );
          const toInsert = candidateMediaIds.filter(
            (mediaId) => activeMediaSet.has(mediaId) && !existingSet.has(mediaId),
          );
          if (toInsert.length > 0) {
            await transaction
              .insert(albumItems)
              .values(
                toInsert.map((mediaId) => {
                  nextOrder += 1;
                  return {
                    albumId: restored.id,
                    itemType: 'media' as const,
                    mediaId,
                    caption: null,
                    sortOrder: nextOrder,
                  };
                }),
              )
              .onConflictDoNothing();
          }
        }
      }
    } else if (item.resourceType === 'folder') {
      const [folderRow] = await transaction
        .select({
          id: folders.id,
          parentId: folders.parentId,
          slug: folders.slug,
        })
        .from(folders)
        .where(
          and(
            eq(folders.id, item.resourceId),
            eq(folders.organizationId, organizationId),
          ),
        )
        .limit(1)
        .for('update');
      if (!folderRow) throw new Error('GONE');

      // 若原父文件夹已软删/不存在，或原父文件夹所在深度已达 8 级，还原时回退至根目录，防游离节点与深度越界
      let nextParentId = folderRow.parentId;
      if (nextParentId) {
        const [parentRow] = await transaction
          .select({ id: folders.id })
          .from(folders)
          .where(
            and(
              eq(folders.id, nextParentId),
              eq(folders.organizationId, organizationId),
              isNull(folders.deletedAt),
              sql`(
                WITH RECURSIVE anc(id, parent_id, depth, path) AS (
                  SELECT f.id, f.parent_id, 1, ARRAY[f.id]
                  FROM ${folders} f
                  WHERE f.id = ${nextParentId} AND f.organization_id = ${organizationId} AND f.deleted_at IS NULL
                  UNION ALL
                  SELECT p.id, p.parent_id, a.depth + 1, a.path || p.id
                  FROM ${folders} p
                  INNER JOIN anc a ON p.id = a.parent_id
                  WHERE p.organization_id = ${organizationId} AND a.depth < ${FOLDER_MAX_DEPTH} AND NOT (p.id = ANY(a.path)) AND p.deleted_at IS NULL
                )
                SELECT EXISTS (SELECT 1 FROM anc WHERE parent_id IS NULL AND depth < ${FOLDER_MAX_DEPTH})
              )`,
            ),
          )
          .limit(1);
        if (!parentRow) nextParentId = null;
      }

      // 软删期间原 slug 若已被同组织新文件夹复用，自动分配新的唯一 Base62 slug 防 23505 永久失败
      let nextSlug = folderRow.slug;
      const [slugConflict] = await transaction
        .select({ id: folders.id })
        .from(folders)
        .where(
          and(
            eq(folders.organizationId, organizationId),
            eq(folders.slug, nextSlug),
            isNull(folders.deletedAt),
            sql`${folders.id} <> ${folderRow.id}`,
          ),
        )
        .limit(1);
      if (slugConflict) {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const candidate = generateShortCode(6);
          const [taken] = await transaction
            .select({ id: folders.id })
            .from(folders)
            .where(
              and(
                eq(folders.organizationId, organizationId),
                eq(folders.slug, candidate),
                isNull(folders.deletedAt),
              ),
            )
            .limit(1);
          if (!taken) {
            nextSlug = candidate;
            break;
          }
        }
      }

      // 文件夹还原后强制设为 hidden，避免静默重新曝光到公域与 R2 边缘
      const [restored] = await transaction
        .update(folders)
        .set({
          deletedAt: null,
          parentId: nextParentId,
          slug: nextSlug,
          visibility: 'hidden',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(folders.id, item.resourceId),
            eq(folders.organizationId, organizationId),
          ),
        )
        .returning({ id: folders.id });
      if (!restored) throw new Error('GONE');
    }
    await transaction
      .update(recycleBinItems)
      .set({
        status: 'restored',
        restoredAt: new Date(),
        version: sql`${recycleBinItems.version} + 1`,
      })
      .where(
        and(
          eq(recycleBinItems.id, item.id),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      );
    await transaction.insert(auditLogs).values({
      organizationId,
      adminUserId: admin.id,
      action: `${item.resourceType}.restore_from_recycle_bin`,
      targetType: item.resourceType,
      targetId: item.resourceId,
      summary: {
        recycleBinId: item.id,
        restoredStatus,
      },
    });
    return {
      id: item.resourceId,
      resourceType: item.resourceType,
      status: restoredStatus,
    };
  });
}

export async function markRecycleBinItemRestored(
  database: StorageExecutor,
  organizationId: string,
  resourceType: 'media' | 'album' | 'folder',
  resourceId: string,
): Promise<void> {
  await database
    .update(recycleBinItems)
    .set({
      status: 'restored',
      restoredAt: new Date(),
      version: sql`${recycleBinItems.version} + 1`,
    })
    .where(
      and(
        eq(recycleBinItems.organizationId, organizationId),
        eq(recycleBinItems.resourceType, resourceType),
        eq(recycleBinItems.resourceId, resourceId),
        eq(recycleBinItems.status, 'trashed'),
      ),
    );
}

async function purgeRecycleItem(
  database: Database,
  storage: StorageAdapter,
  organizationId: string,
  recycleId: string,
  admin: AuthenticatedAdmin | null,
  now = new Date(),
  edgeConfig?: R2PublicEdgeConfig,
  purgeOptions?: { forceImmediate?: boolean },
): Promise<Record<string, unknown> | null> {
  const forceImmediate = Boolean(purgeOptions?.forceImmediate && admin);
  const result = await database.transaction(async (transaction) => {
    // 严格遵守全局锁序：先获取 folders-tree:<orgId> 顾问锁，再锁 recycle_bin_items，防止与目录/相册删树产生死锁
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`folders-tree:${organizationId}`}))`,
    );
    await transaction.execute(
      sql`select id from recycle_bin_items where id = ${recycleId} and organization_id = ${organizationId} for update`,
    );
    const [item] = await transaction
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.id, recycleId),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      )
      .limit(1);
    if (!item) return null;
    if (item.status === 'purged')
      return {
        id: item.resourceId,
        idempotent: true,
        resourceType: item.resourceType,
        cleanupPending: item.cleanupPending,
      };
    if (item.status !== 'trashed') throw new Error('RESTORED');
    if (!forceImmediate) {
      if (item.purgeAt > now) throw new Error('RETENTION');
      if (!(await backupManifestIsFresh(undefined, item.deletedAt)))
        throw new Error('BACKUP_REQUIRED');
    }

    let mediaRecord: typeof media.$inferSelect | undefined;
    if (item.resourceType === 'media') {
      [mediaRecord] = await transaction
        .select()
        .from(media)
        .where(
          and(
            eq(media.id, item.resourceId),
            eq(media.organizationId, organizationId),
          ),
        )
        .limit(1);
    }
    if (item.resourceType === 'media' && mediaRecord) {
      await transaction
        .delete(media)
        .where(
          and(
            eq(media.id, mediaRecord.id),
            eq(media.organizationId, organizationId),
          ),
        );
      await transaction
        .update(organizations)
        .set({
          usedBytes: sql`greatest(${organizations.usedBytes} - ${mediaRecord.byteSize}, 0)`,
          mediaCount: sql`greatest(${organizations.mediaCount} - 1, 0)`,
          updatedAt: now,
        })
        .where(eq(organizations.id, organizationId));
    } else if (item.resourceType === 'album') {
      await transaction
        .delete(albums)
        .where(
          and(
            eq(albums.id, item.resourceId),
            eq(albums.organizationId, organizationId),
          ),
        );
    } else if (item.resourceType === 'folder') {
      await transaction
        .delete(folders)
        .where(
          and(
            eq(folders.id, item.resourceId),
            eq(folders.organizationId, organizationId),
          ),
        );
    }
    await transaction
      .update(recycleBinItems)
      .set({
        status: 'purged',
        purgedAt: now,
        storagePrefix: mediaRecord
          ? mediaRecord.storageKey.slice(
              0,
              mediaRecord.storageKey.lastIndexOf('/'),
            )
          : null,
        cleanupPending: Boolean(mediaRecord),
        cleanupError: null,
        version: sql`${recycleBinItems.version} + 1`,
      })
      .where(
        and(
          eq(recycleBinItems.id, item.id),
          eq(recycleBinItems.organizationId, organizationId),
        ),
      );
    await transaction.insert(auditLogs).values({
      organizationId,
      adminUserId: admin?.id,
      action: `${item.resourceType}.purged`,
      targetType: item.resourceType,
      targetId: item.resourceId,
      summary: {
        actor: admin ? 'admin' : 'system',
        recycleBinId: item.id,
        manualForcePurge: forceImmediate,
      },
    });
    return {
      id: item.resourceId,
      resourceType: item.resourceType,
      storagePrefix: mediaRecord
        ? mediaRecord.storageKey.slice(
            0,
            mediaRecord.storageKey.lastIndexOf('/'),
          )
        : null,
      cleanupPending: Boolean(mediaRecord),
    };
  });
  if (result?.storagePrefix) {
    try {
      await storage.deletePrefix(result.storagePrefix);
      await revokePublicPrefixForDeletedMedia({
        storage,
        storagePrefix: result.storagePrefix,
        mediaId: typeof result.id === 'string' ? result.id : undefined,
        r2PublicWorkerOrigin: edgeConfig?.r2PublicWorkerOrigin,
        publicBaseUrl: edgeConfig?.publicBaseUrl,
        cloudflarePurge: edgeConfig?.cloudflarePurge,
      });
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: null,
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(
          and(
            eq(recycleBinItems.id, recycleId),
            eq(recycleBinItems.organizationId, organizationId),
          ),
        );
      result.cleanupPending = false;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.cleanupPending = true;
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: true,
          cleanupError: message.slice(0, 2_000),
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(
          and(
            eq(recycleBinItems.id, recycleId),
            eq(recycleBinItems.organizationId, organizationId),
          ),
        )
        .catch(() => undefined);
      console.error('Media purge storage cleanup failed', {
        recycleId,
        organizationId,
        error: message,
      });
    }
  }
  return result;
}

async function retryPendingStorageCleanup(
  database: Database,
  storage: StorageAdapter,
  now: Date,
  edgeConfig?: R2PublicEdgeConfig,
): Promise<number> {
  const pending = await database
    .select({
      id: recycleBinItems.id,
      organizationId: recycleBinItems.organizationId,
      resourceId: recycleBinItems.resourceId,
      storagePrefix: recycleBinItems.storagePrefix,
    })
    .from(recycleBinItems)
    .where(
      and(
        eq(recycleBinItems.status, 'purged'),
        eq(recycleBinItems.cleanupPending, true),
      ),
    )
    .orderBy(asc(recycleBinItems.purgedAt));
  let completed = 0;
  for (const item of pending) {
    if (!item.storagePrefix) {
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: 'Storage prefix is unavailable',
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, item.id));
      continue;
    }
    try {
      await storage.deletePrefix(item.storagePrefix);
      await revokePublicPrefixForDeletedMedia({
        storage,
        storagePrefix: item.storagePrefix,
        mediaId: item.resourceId,
        r2PublicWorkerOrigin: edgeConfig?.r2PublicWorkerOrigin,
        publicBaseUrl: edgeConfig?.publicBaseUrl,
        cloudflarePurge: edgeConfig?.cloudflarePurge,
      });
      await database
        .update(recycleBinItems)
        .set({
          cleanupPending: false,
          cleanupError: null,
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(
          and(
            eq(recycleBinItems.id, item.id),
            eq(recycleBinItems.status, 'purged'),
          ),
        );
      completed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await database
        .update(recycleBinItems)
        .set({
          cleanupError: message.slice(0, 2_000),
          version: sql`${recycleBinItems.version} + 1`,
        })
        .where(eq(recycleBinItems.id, item.id))
        .catch(() => undefined);
      console.error('Pending storage cleanup retry failed', {
        recycleId: item.id,
        organizationId: item.organizationId,
        now,
        error: message,
      });
    }
  }
  return completed;
}

export interface EffectiveUploadLimits {
  maxImageBytes: number;
  maxVideoBytes: number;
  maxUploadBytes: number;
}

/** 结合系统上限、店铺设置与组织配额计算当前生效的媒体单文件大小限制（已取消文件数量限制）。 */
export async function resolveEffectiveUploadLimits(
  database: StorageExecutor,
  organizationId: string,
  systemLimits: { maxUploadBytes?: number },
  entitlement?: OrganizationEntitlementRecord,
): Promise<EffectiveUploadLimits> {
  const resolvedEntitlement =
    entitlement ?? (await ensureOrganizationEntitlement(database, organizationId));
  const rows = await database
    .select({ key: storeSettings.key, value: storeSettings.value })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.organizationId, organizationId),
        inArray(storeSettings.key, ['uploadMaxBytes']),
      ),
    );
  const configured = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const sysBytes =
    systemLimits.maxUploadBytes ?? resolvedEntitlement.singleFileMaxBytes;
  const configuredBytes =
    typeof configured.uploadMaxBytes === 'number' && configured.uploadMaxBytes > 0
      ? configured.uploadMaxBytes
      : sysBytes;
  const maxUploadBytes = Math.min(sysBytes, configuredBytes);
  const maxImageBytes = Math.min(
    maxUploadBytes,
    resolvedEntitlement.singleFileMaxBytes,
  );
  const maxVideoBytes = Math.min(
    maxUploadBytes,
    resolvedEntitlement.singleFileMaxBytes,
    resolvedEntitlement.maxVideoBytes,
  );
  return { maxImageBytes, maxVideoBytes, maxUploadBytes };
}

/** 根据文件扩展名返回当前站点生效的单文件体积上限（图片或视频）。 */
export function resolveLimitForMediaExtension(
  limits: EffectiveUploadLimits,
  extension: string,
): number {
  return extension === '.mp4' ? limits.maxVideoBytes : limits.maxImageBytes;
}

/** 服务端检测到实际接收字节数超过站点允许上限时抛出的防伪造拦截错误。 */
export class UploadSizeExceededError extends Error {
  readonly code = 'UPLOAD_REJECTED' as const;
  readonly limit: number;
  readonly received: number;
  readonly messageKey: ApiMessageKey = 'api.media.fileSizeLimit';
  readonly messageParams: { maxUploadBytes: number };

  constructor(limit: number, received: number) {
    super(tApi('en-US', 'api.media.fileSizeLimit', { maxUploadBytes: limit }));
    this.name = 'UploadSizeExceededError';
    this.limit = limit;
    this.received = received;
    this.messageParams = { maxUploadBytes: limit };
  }
}

export interface StorageLifecycleOptions extends R2PublicEdgeStorageOptions {
  database: Database;
  appOrigin?: string;
  mediaRoot: string;
  maxUploadBytes?: number;
  taskQueue?: TaskQueue;
}

export function registerStorageLifecycleRoutes(
  app: FastifyInstance,
  options: StorageLifecycleOptions,
): void {
  const storage = options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);

  app.get('/api/v1/admin/storage/usage', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.read',
    );
    if (!admin) return;
    const snapshot = await storageSnapshot(
      options.database,
      admin.organizationId!,
    );
    const uploadLimits = await resolveEffectiveUploadLimits(
      options.database,
      admin.organizationId!,
      {
        maxUploadBytes: options.maxUploadBytes,
      },
      snapshot.entitlement,
    );
    reply.send({
      data: {
        ...snapshot,
        uploadLimits,
      },
    });
  });

  const listRecycleBinItems = async (
    organizationId: string,
    status?: 'trashed' | 'restored' | 'purged',
  ) => {
    const rows = await options.database
      .select()
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.organizationId, organizationId),
          status ? eq(recycleBinItems.status, status) : undefined,
        ),
      )
      .orderBy(desc(recycleBinItems.deletedAt))
      .limit(500);

    if (rows.length === 0) {
      return [];
    }

    const albumIds = rows
      .filter((r) => r.resourceType === 'album')
      .map((r) => r.resourceId);
    const folderIds = rows
      .filter((r) => r.resourceType === 'folder')
      .map((r) => r.resourceId);
    const mediaIds = rows
      .filter((r) => r.resourceType === 'media')
      .map((r) => r.resourceId);

    const [albumRows, albumItemCounts, folderRows, mediaRows] =
      await Promise.all([
        albumIds.length > 0
          ? options.database
              .select({
                id: albums.id,
                title: albums.title,
                slug: albums.slug,
                status: albums.status,
                coverMediaId: albums.coverMediaId,
              })
              .from(albums)
              .where(
                and(
                  eq(albums.organizationId, organizationId),
                  inArray(albums.id, albumIds),
                ),
              )
          : [],
        albumIds.length > 0
          ? options.database
              .select({
                albumId: albumItems.albumId,
                count: sql<number>`count(*)::int`,
              })
              .from(albumItems)
              .where(inArray(albumItems.albumId, albumIds))
              .groupBy(albumItems.albumId)
          : [],
        folderIds.length > 0
          ? options.database
              .select({
                id: folders.id,
                name: folders.name,
                slug: folders.slug,
                coverMediaId: folders.coverMediaId,
              })
              .from(folders)
              .where(
                and(
                  eq(folders.organizationId, organizationId),
                  inArray(folders.id, folderIds),
                ),
              )
          : [],
        mediaIds.length > 0
          ? options.database
              .select({
                id: media.id,
                originalName: media.originalName,
                kind: media.kind,
                byteSize: media.byteSize,
              })
              .from(media)
              .where(
                and(
                  eq(media.organizationId, organizationId),
                  inArray(media.id, mediaIds),
                ),
              )
          : [],
      ]);

    const albumMap = new Map(albumRows.map((a) => [a.id, a]));
    const albumCountMap = new Map(
      albumItemCounts.map((c) => [c.albumId, Number(c.count) || 0]),
    );
    const folderMap = new Map(folderRows.map((f) => [f.id, f]));
    const mediaMap = new Map(mediaRows.map((m) => [m.id, m]));
    const nowMs = Date.now();

    return rows.map((row) => {
      const state = (row.originalState || {}) as Record<string, unknown>;
      const deletedByName =
        (typeof state.deletedByName === 'string' && state.deletedByName) || null;
      const daysRemaining =
        row.status === 'trashed'
          ? Math.max(0, Math.ceil((row.purgeAt.getTime() - nowMs) / DAY_MS))
          : 0;

      if (row.resourceType === 'album') {
        const album = albumMap.get(row.resourceId);
        const displayName =
          album?.title ||
          (typeof state.title === 'string' ? state.title : row.resourceId);
        const itemCount = albumCountMap.get(row.resourceId) ?? null;
        return {
          ...row,
          daysRemaining,
          displayName,
          source: 'album',
          sourceDetail: itemCount !== null ? `${itemCount}` : null,
          coverMediaId:
            album?.coverMediaId ||
            (typeof state.coverMediaId === 'string' ? state.coverMediaId : null),
          deletedByName,
          details: {
            originalStatus:
              (typeof state.status === 'string' ? state.status : null) ||
              album?.status ||
              null,
            slug:
              album?.slug ||
              (typeof state.slug === 'string' ? state.slug : null),
            itemCount,
          },
        };
      }

      if (row.resourceType === 'folder') {
        const folder = folderMap.get(row.resourceId);
        const folderName = resolveLocalizedDisplayName(
          folder?.name ?? state.name,
          row.resourceId,
        );
        return {
          ...row,
          daysRemaining,
          displayName: folderName,
          source: 'folder',
          sourceDetail: null,
          coverMediaId:
            folder?.coverMediaId ||
            (typeof state.coverMediaId === 'string' ? state.coverMediaId : null),
          deletedByName,
          details: {
            slug:
              folder?.slug ||
              (typeof state.slug === 'string' ? state.slug : null),
          },
        };
      }

      const m = mediaMap.get(row.resourceId);
      const displayName =
        m?.originalName ||
        (typeof state.originalName === 'string' ? state.originalName : row.resourceId);
      return {
        ...row,
        daysRemaining,
        displayName,
        source: 'media',
        sourceDetail: null,
        coverMediaId: row.resourceId,
        deletedByName,
        details: {
          kind: m?.kind || (typeof state.kind === 'string' ? state.kind : 'image'),
          byteSize:
            m?.byteSize !== undefined
              ? m.byteSize
              : typeof state.byteSize === 'number'
                ? state.byteSize
                : null,
        },
      };
    });
  };

  /** 按依赖顺序排列回收站条目：还原时「浅文件夹→深文件夹→相册→照片」，清理时反向。 */
  const orderRecycleItemsForBatch = async (
    organizationId: string,
    items: Array<{ id: string; resourceType: 'folder' | 'album' | 'media'; resourceId: string }>,
    direction: 'restore' | 'purge',
  ) => {
    const folderResourceIds = items
      .filter((item) => item.resourceType === 'folder')
      .map((item) => item.resourceId);
    const folderDepthMap = new Map<string, number>();
    if (folderResourceIds.length > 0) {
      const folderNodes = await options.database
        .select({ id: folders.id, parentId: folders.parentId })
        .from(folders)
        .where(eq(folders.organizationId, organizationId));
      const parentById = new Map(folderNodes.map((row) => [row.id, row.parentId]));
      const calcDepth = (folderId: string): number => {
        const cached = folderDepthMap.get(folderId);
        if (cached !== undefined) return cached;
        let depth = 1;
        let current = parentById.get(folderId) ?? null;
        const visited = new Set<string>([folderId]);
        while (current && !visited.has(current) && depth <= FOLDER_MAX_DEPTH + 4) {
          visited.add(current);
          depth += 1;
          current = parentById.get(current) ?? null;
        }
        folderDepthMap.set(folderId, depth);
        return depth;
      };
      for (const fid of folderResourceIds) {
        calcDepth(fid);
      }
    }

    const typeRank =
      direction === 'restore'
        ? { folder: 0, album: 1, media: 2 }
        : { media: 0, album: 1, folder: 2 };

    return [...items].sort((a, b) => {
      const rankDiff = typeRank[a.resourceType] - typeRank[b.resourceType];
      if (rankDiff !== 0) return rankDiff;
      if (a.resourceType === 'folder' && b.resourceType === 'folder') {
        const depthA = folderDepthMap.get(a.resourceId) ?? 1;
        const depthB = folderDepthMap.get(b.resourceId) ?? 1;
        if (depthA !== depthB) {
          return direction === 'restore' ? depthA - depthB : depthB - depthA;
        }
      }
      return a.id.localeCompare(b.id);
    });
  };

  app.get('/api/v1/admin/storage/recycle-bin', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.read',
    );
    if (!admin) return;
    const query = request.query as { status?: string };
    const status = ['trashed', 'restored', 'purged'].includes(
      query.status ?? '',
    )
      ? (query.status as 'trashed' | 'restored' | 'purged')
      : undefined;
    const enriched = await listRecycleBinItems(admin.organizationId!, status);
    reply.send({ data: enriched });
  });

  // v2 回收站列表（默认展示 status='trashed'，支持 ?status=all|trashed|restored|purged）
  app.get('/api/v1/admin/recycle-bin', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.read',
    );
    if (!admin) return;
    const query = (request.query ?? {}) as { status?: string };
    const status =
      query.status === 'all'
        ? undefined
        : ['trashed', 'restored', 'purged'].includes(query.status ?? '')
          ? (query.status as 'trashed' | 'restored' | 'purged')
          : 'trashed';
    const enriched = await listRecycleBinItems(admin.organizationId!, status);
    reply.send({ data: enriched });
  });

  // v2 回收站批量还原（按 文件夹浅->深 -> 相册 -> 照片 顺序还原并恢复层级/相册关联）
  app.post('/api/v1/admin/recycle-bin/restore', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.restore',
    );
    if (!admin) return;
    const parsed = recycleBinBatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        'VALIDATION_ERROR',
        'api.storage.invalidRecycleBatch',
        400,
      );
      return;
    }
    const organizationId = admin.organizationId!;
    const rows = await options.database
      .select({
        id: recycleBinItems.id,
        resourceType: recycleBinItems.resourceType,
        resourceId: recycleBinItems.resourceId,
      })
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.organizationId, organizationId),
          inArray(recycleBinItems.id, parsed.data.ids),
        ),
      );
    const foundMap = new Map(rows.map((row) => [row.id, row]));
    const failed: Array<{ id: string; reason: string }> = [];
    for (const recycleId of parsed.data.ids) {
      if (!foundMap.has(recycleId)) {
        failed.push({ id: recycleId, reason: 'not_found' });
      }
    }
    const ordered = await orderRecycleItemsForBatch(
      organizationId,
      rows,
      'restore',
    );
    const succeeded: Array<Record<string, unknown>> = [];
    const restoredMediaIds: string[] = [];
    for (const item of ordered) {
      try {
        const restored = await restoreRecycleItem(
          options.database,
          storage,
          organizationId,
          item.id,
          admin,
          { restoreOriginalMediaPublication: true },
        );
        if (!restored) {
          failed.push({ id: item.id, reason: 'not_found' });
        } else {
          succeeded.push({ recycleBinId: item.id, ...restored });
          if (item.resourceType === 'media' && !restored.idempotent) {
            restoredMediaIds.push(item.resourceId);
          }
        }
      } catch (restoreError) {
        const reason =
          restoreError instanceof Error
            ? restoreError.message.toLowerCase()
            : 'restore_failed';
        failed.push({ id: item.id, reason });
      }
    }

    // 同步已还原照片的 R2 公开边缘状态（仅当其重挂回的活跃相册仍为公开已发布态时才重新上架 R2 public/）
    if (
      restoredMediaIds.length > 0 &&
      storage &&
      options.r2PublicWorkerOrigin
    ) {
      try {
        await syncMediaPublicEdgeVisibility({
          database: options.database,
          storage,
          organizationId,
          mediaIds: restoredMediaIds,
          r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
          publicBaseUrl: options.publicBaseUrl,
          cloudflarePurge: options.cloudflarePurge,
        });
      } catch (syncError) {
        request.log.warn(
          { err: syncError, restoredMediaIds },
          'Failed to sync public R2 prefix after recycle-bin media restore',
        );
      }
    }

    if (succeeded.length === 0 && failed.length > 0) {
      const onlyNotFound = failed.every((entry) => entry.reason === 'not_found');
      const hasGone = failed.some((entry) =>
        ['gone', 'expired', 'purged'].includes(entry.reason),
      );
      sendError(
        reply,
        onlyNotFound ? 'NOT_FOUND' : hasGone ? 'GONE' : 'CONFLICT',
        'api.storage.recycleBatchFailed',
        onlyNotFound ? 404 : hasGone ? 410 : 409,
        { failed },
      );
      return;
    }

    reply.send({
      data: {
        succeeded,
        failed,
        succeededCount: succeeded.length,
        failedCount: failed.length,
      },
    });
  });

  // v2 回收站商家显式批量彻底删除（同步清理数据库、R2 私有桶对象与 public/ 前缀）
  app.post('/api/v1/admin/recycle-bin/purge', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.purge',
    );
    if (!admin) return;
    const parsed = recycleBinBatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        'VALIDATION_ERROR',
        'api.storage.invalidRecycleBatch',
        400,
      );
      return;
    }
    const organizationId = admin.organizationId!;
    const rows = await options.database
      .select({
        id: recycleBinItems.id,
        resourceType: recycleBinItems.resourceType,
        resourceId: recycleBinItems.resourceId,
      })
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.organizationId, organizationId),
          inArray(recycleBinItems.id, parsed.data.ids),
        ),
      );
    const foundMap = new Map(rows.map((row) => [row.id, row]));
    const failed: Array<{ id: string; reason: string }> = [];
    for (const recycleId of parsed.data.ids) {
      if (!foundMap.has(recycleId)) {
        failed.push({ id: recycleId, reason: 'not_found' });
      }
    }
    const ordered = await orderRecycleItemsForBatch(
      organizationId,
      rows,
      'purge',
    );
    const edgeConfig: R2PublicEdgeConfig = {
      r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
      publicBaseUrl: options.publicBaseUrl,
      cloudflarePurge: options.cloudflarePurge,
    };
    const succeeded: Array<Record<string, unknown>> = [];
    let cleanupPendingCount = 0;
    for (const item of ordered) {
      try {
        const purged = await purgeRecycleItem(
          options.database,
          storage,
          organizationId,
          item.id,
          admin,
          new Date(),
          edgeConfig,
          { forceImmediate: true },
        );
        if (!purged) {
          failed.push({ id: item.id, reason: 'not_found' });
        } else {
          if (purged.cleanupPending === true) {
            cleanupPendingCount += 1;
          }
          succeeded.push({ recycleBinId: item.id, ...purged });
        }
      } catch (purgeError) {
        const reason =
          purgeError instanceof Error
            ? purgeError.message.toLowerCase()
            : 'purge_failed';
        failed.push({ id: item.id, reason });
      }
    }

    if (succeeded.length === 0 && failed.length > 0) {
      const onlyNotFound = failed.every((entry) => entry.reason === 'not_found');
      sendError(
        reply,
        onlyNotFound ? 'NOT_FOUND' : 'CONFLICT',
        'api.storage.recycleBatchFailed',
        onlyNotFound ? 404 : 409,
        { failed },
      );
      return;
    }

    reply.send({
      data: {
        succeeded,
        failed,
        succeededCount: succeeded.length,
        failedCount: failed.length,
        cleanupPendingCount,
      },
    });
  });

  // v2 清空回收站（单批上限 200 条防超时，区分真实清理与并发幂等跳过，保证审计必落盘）
  const EMPTY_RECYCLE_BATCH_LIMIT = 200;
  app.delete('/api/v1/admin/recycle-bin', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'storage.purge',
    );
    if (!admin) return;
    const organizationId = admin.organizationId!;
    const fetchedRows = await options.database
      .select({
        id: recycleBinItems.id,
        resourceType: recycleBinItems.resourceType,
        resourceId: recycleBinItems.resourceId,
      })
      .from(recycleBinItems)
      .where(
        and(
          eq(recycleBinItems.organizationId, organizationId),
          eq(recycleBinItems.status, 'trashed'),
        ),
      )
      .limit(EMPTY_RECYCLE_BATCH_LIMIT + 1);
    const hasMore = fetchedRows.length > EMPTY_RECYCLE_BATCH_LIMIT;
    const trashedRows = hasMore
      ? fetchedRows.slice(0, EMPTY_RECYCLE_BATCH_LIMIT)
      : fetchedRows;
    if (trashedRows.length === 0) {
      reply.send({
        data: {
          purgedCount: 0,
          skippedCount: 0,
          cleanupPendingCount: 0,
          failedCount: 0,
          failed: [],
          hasMore: false,
        },
      });
      return;
    }

    const ordered = await orderRecycleItemsForBatch(
      organizationId,
      trashedRows,
      'purge',
    );
    const edgeConfig: R2PublicEdgeConfig = {
      r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
      publicBaseUrl: options.publicBaseUrl,
      cloudflarePurge: options.cloudflarePurge,
    };
    let purgedCount = 0;
    let skippedCount = 0;
    let cleanupPendingCount = 0;
    const failed: Array<{ id: string; reason: string }> = [];
    try {
      for (const item of ordered) {
        try {
          const purged = await purgeRecycleItem(
            options.database,
            storage,
            organizationId,
            item.id,
            admin,
            new Date(),
            edgeConfig,
            { forceImmediate: true },
          );
          if (!purged) {
            failed.push({ id: item.id, reason: 'not_found' });
          } else if (purged.idempotent === true) {
            skippedCount += 1;
          } else {
            purgedCount += 1;
            if (purged.cleanupPending === true) {
              cleanupPendingCount += 1;
            }
          }
        } catch (purgeError) {
          const reason =
            purgeError instanceof Error
              ? purgeError.message.toLowerCase()
              : 'purge_failed';
          failed.push({ id: item.id, reason });
        }
      }
    } finally {
      if (purgedCount > 0 || failed.length > 0) {
        await options.database
          .insert(auditLogs)
          .values({
            organizationId,
            adminUserId: admin.id,
            action: 'recycle_bin.empty',
            targetType: 'organization',
            targetId: organizationId,
            summary: {
              purgedCount,
              skippedCount,
              cleanupPendingCount,
              failedCount: failed.length,
              hasMore,
            },
          })
          .catch(() => undefined);
      }
    }

    if (purgedCount === 0 && skippedCount === 0 && failed.length > 0) {
      sendError(
        reply,
        'CONFLICT',
        'api.storage.recycleBatchFailed',
        409,
        { failed },
      );
      return;
    }

    reply.send({
      data: {
        purgedCount,
        skippedCount,
        cleanupPendingCount,
        failedCount: failed.length,
        failed,
        hasMore,
      },
    });
  });

  app.post(
    '/api/v1/admin/storage/recycle-bin/:id/restore',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'storage.restore',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 'VALIDATION_ERROR', 'api.storage.invalidRecycleId', 400);
        return;
      }
      try {
        const restored = await restoreRecycleItem(
          options.database,
          storage,
          admin.organizationId!,
          id,
          admin,
        );
        if (!restored) {
          sendError(reply, 'NOT_FOUND', 'api.storage.recycleNotFound', 404);
          return;
        }
        reply.send({ data: restored });
      } catch (error) {
        const code = error instanceof Error ? error.message : 'GONE';
        sendError(
          reply,
          code === 'PURGED' || code === 'GONE' || code === 'EXPIRED'
            ? 'GONE'
            : 'CONFLICT',
          'api.storage.recycleNotRestorable',
          code === 'PURGED' || code === 'GONE' || code === 'EXPIRED'
            ? 410
            : 409,
        );
      }
    },
  );

  app.post(
    '/api/v1/admin/storage/recycle-bin/:id/purge',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'storage.purge',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 'VALIDATION_ERROR', 'api.storage.invalidRecycleId', 400);
        return;
      }
      try {
        const purged = await purgeRecycleItem(
          options.database,
          storage,
          admin.organizationId!,
          id,
          admin,
          undefined,
          {
            r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
            publicBaseUrl: options.publicBaseUrl,
            cloudflarePurge: options.cloudflarePurge,
          },
        );
        if (!purged) {
          sendError(reply, 'NOT_FOUND', 'api.storage.recycleNotFound', 404);
          return;
        }
        reply.send({ data: purged });
      } catch (error) {
        const code = error instanceof Error ? error.message : 'CONFLICT';
        const status =
          code === 'RETENTION' ? 409 : code === 'BACKUP_REQUIRED' ? 412 : 409;
        sendError(reply, code, 'api.storage.recycleCannotPurgeYet', status);
      }
    },
  );
}

const IDEMPOTENCY_PURGE_BATCH_SIZE = 2000;

/** 分批清理已过期的 API 幂等缓存记录，避免大表全量删除引发长锁或整型计数溢出。 */
export async function cleanupExpiredIdempotencyRecords(
  database: Database,
  now = new Date(),
  execute = true,
): Promise<number> {
  if (!execute) {
    const [row] = await database
      .select({ count: sql<string | number>`count(*)` })
      .from(apiIdempotencyRecords)
      .where(lte(apiIdempotencyRecords.expiresAt, now));
    return Number(row?.count ?? 0);
  }
  const cutoffIso = now.toISOString();
  let totalDeleted = 0;
  while (true) {
    const rows = await database.execute(
      sql`WITH victim AS (
        SELECT ${apiIdempotencyRecords.scope}, ${apiIdempotencyRecords.idempotencyKey}
        FROM ${apiIdempotencyRecords}
        WHERE ${apiIdempotencyRecords.expiresAt} <= ${cutoffIso}::timestamptz
        LIMIT ${IDEMPOTENCY_PURGE_BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      ),
      deleted AS (
        DELETE FROM ${apiIdempotencyRecords} AS target
        USING victim
        WHERE target.scope = victim.scope
          AND target.idempotency_key = victim.idempotency_key
          AND target.expires_at <= ${cutoffIso}::timestamptz
        RETURNING 1
      )
      SELECT
        (SELECT count(*) FROM victim) AS victim_count,
        (SELECT count(*) FROM deleted) AS deleted_count`,
    );
    const firstRow = rows[0] as
      | {
          victim_count?: string | number;
          deleted_count?: string | number;
        }
      | undefined;
    const victimCount = Number(firstRow?.victim_count ?? 0);
    const deletedCount = Number(firstRow?.deleted_count ?? 0);
    totalDeleted += deletedCount;
    if (victimCount < IDEMPOTENCY_PURGE_BATCH_SIZE) {
      break;
    }
  }
  return totalDeleted;
}

async function runLifecycleJobUnlocked(
  database: Database,
  options: {
    mediaRoot: string;
    now?: Date;
    execute?: boolean;
    taskQueue?: TaskQueue;
    feishuWebhook?: FeishuWebhookConfig;
    storeName?: string;
  } & R2PublicEdgeStorageOptions,
): Promise<{
  expiredReservations: number;
  expiredResumableUploads: number;
  expiredIdempotencyRecords: number;
  purgedItems: number;
}> {
  const now = options.now ?? new Date();
  const execute = options.execute ?? true;
  const storage = options.storage ?? new LocalStorageAdapter(options.mediaRoot);
  const expiredResumableUploads = await cleanupResumableUploads(
    database,
    storage,
    options.mediaRoot,
    now,
    execute,
  );
  const expiredIdempotencyRecords = await cleanupExpiredIdempotencyRecords(
    database,
    now,
    execute,
  );
  const expiredReservations = 0;
  const edgeConfig: R2PublicEdgeConfig = {
    r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
    publicBaseUrl: options.publicBaseUrl,
    cloudflarePurge: options.cloudflarePurge,
  };
  if (execute) {
    await retryPendingStorageCleanup(database, storage, now, edgeConfig);
  }
  const dueItems = await database
    .select({
      id: recycleBinItems.id,
      organizationId: recycleBinItems.organizationId,
    })
    .from(recycleBinItems)
    .where(
      and(
        eq(recycleBinItems.status, 'trashed'),
        lte(recycleBinItems.purgeAt, now),
      ),
    )
    .orderBy(asc(recycleBinItems.purgeAt));
  let purgedItems = 0;
  if (execute && (await backupManifestIsFresh())) {
    for (const item of dueItems) {
      try {
        const purged = await purgeRecycleItem(
          database,
          storage,
          item.organizationId,
          item.id,
          null,
          now,
          edgeConfig,
        );
        if (purged) {
          purgedItems += 1;
        }
      } catch (error) {
        // 清理失败保留回收项，下一次任务可重试。
        console.error('Recycle-bin purge failed', {
          recycleId: item.id,
          organizationId: item.organizationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  if (execute && options.feishuWebhook?.webhookUrl) {
    const allOrgs = await database
      .select({ id: organizations.id })
      .from(organizations);
    for (const org of allOrgs) {
      await checkAndNotifyStorageQuotaAlert(database, org.id, {
        feishuWebhook: options.feishuWebhook,
        storeName: options.storeName,
        now,
      }).catch((err) => {
        console.error('Failed to check storage quota alert for org', org.id, err);
      });
    }
  }
  return {
    expiredReservations,
    expiredResumableUploads,
    expiredIdempotencyRecords,
    purgedItems,
  };
}

export async function runLifecycleJob(
  database: Database,
  options: R2PublicEdgeStorageOptions & {
    mediaRoot: string;
    now?: Date;
    execute?: boolean;
    taskQueue?: TaskQueue;
    feishuWebhook?: FeishuWebhookConfig;
    storeName?: string;
  },
): Promise<{
  expiredReservations: number;
  expiredResumableUploads: number;
  expiredIdempotencyRecords: number;
  purgedItems: number;
}> {
  const lockName = 'album-cloud:lifecycle';
  const [lock] = await database.execute(
    sql`select pg_try_advisory_lock(hashtext(${lockName})) as locked`,
  );
  if (!lock?.locked) {
    return {
      expiredReservations: 0,
      expiredResumableUploads: 0,
      expiredIdempotencyRecords: 0,
      purgedItems: 0,
    };
  }
  try {
    return await runLifecycleJobUnlocked(database, options);
  } finally {
    await database.execute(
      sql`select pg_advisory_unlock(hashtext(${lockName}))`,
    );
  }
}
