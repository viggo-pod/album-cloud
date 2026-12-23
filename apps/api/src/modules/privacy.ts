import { desc, eq, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import {
  auditLogs,
  media,
  organizations,
  sessions,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { requireAdmin } from './auth.js';
import { sanitizeStoredSettingValue } from './settings.js';

export const ACCOUNT_DELETION_RETENTION_DAYS = 30;
export const ACCOUNT_DELETION_CONFIRMATION = 'DELETE ACCOUNT';

type ExportDate = Date;

export interface AccountPrivacyDataSource {
  getAdmin(adminUserId: string): Promise<AccountPrivacyExport['account'] | null>;
  getOrganization(
    organizationId: string,
  ): Promise<AccountPrivacyExport['organization'] | null>;
  listConsents(adminUserId: string): Promise<AccountPrivacyExport['consents']>;
  listDeletionRequests(
    adminUserId: string,
  ): Promise<AccountPrivacyExport['deletionRequests']>;
  listDevices(adminUserId: string): Promise<AccountPrivacyExport['devices']>;
  listMedia(organizationId: string): Promise<AccountPrivacyExport['media']>;
  listAnonymousFootprints(
    organizationId: string,
  ): Promise<AccountPrivacyExport['anonymousFootprints']>;
  listStoreSettings(
    organizationId: string,
  ): Promise<AccountPrivacyExport['storeSettings']>;
  listAuditEvents(
    adminUserId: string,
    organizationId: string | null,
  ): Promise<AccountPrivacyExport['auditEvents']>;
}

export interface AccountPrivacyExport {
  schemaVersion: 1;
  exportedAt: string;
  account: {
    id: string;
    email: string;
    phone: string | null;
    displayName: string;
    createdAt: ExportDate;
    updatedAt: ExportDate;
    lastLoginAt: ExportDate | null;
  };
  organization: {
    id: string;
    name: string;
    createdAt: ExportDate;
    updatedAt: ExportDate;
  } | null;
  consents: Array<{
    consentType: 'privacy' | 'terms';
    version: string;
    acceptedAt: ExportDate;
    withdrawnAt: ExportDate | null;
  }>;
  deletionRequests: Array<{
    id: string;
    status: string;
    requestedAt: ExportDate;
    confirmedAt: ExportDate | null;
    scheduledFor: ExportDate;
    cancelledAt: ExportDate | null;
  }>;
  devices: Array<{
    id: string;
    name: string;
    platform: string;
    lastSeenAt: ExportDate;
    createdAt: ExportDate;
    revokedAt: ExportDate | null;
  }>;
  media: Array<{
    id: string;
    storageKey: string;
    originalName: string;
    mimeType: string;
    kind: string;
    byteSize: number;
    width: number;
    height: number;
    sha256: string;
    processingStatus: string;
    createdAt: ExportDate;
    deletedAt: ExportDate | null;
  }>;
  anonymousFootprints: Array<{
    id: number;
    eventType: string;
    targetType: string;
    targetId: string | null;
    visitorId: string | null;
    channel: string | null;
    metadata: Record<string, unknown>;
    createdAt: ExportDate;
  }>;
  storeSettings: Array<{
    key: string;
    value: unknown;
    updatedAt: ExportDate;
  }>;
  auditEvents: Array<{
    id: number;
    action: string;
    targetType: string;
    targetId: string | null;
    summary: Record<string, unknown>;
    createdAt: ExportDate;
  }>;
}

function redactAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactAuditValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      /password|token|secret|authorization|cookie|ip(address)?|user.?agent/i.test(
        key,
      )
        ? '[REDACTED]'
        : redactAuditValue(nested),
    ]),
  );
}

export function redactAuditSummary(
  summary: Record<string, unknown>,
): Record<string, unknown> {
  return redactAuditValue(summary) as Record<string, unknown>;
}

export async function buildAccountPrivacyExport(
  source: AccountPrivacyDataSource,
  adminUserId: string,
  organizationId: string | null,
  exportedAt = new Date(),
): Promise<AccountPrivacyExport> {
  const account = await source.getAdmin(adminUserId);
  if (!account) throw new Error('Account not found');
  const organization = organizationId
    ? await source.getOrganization(organizationId)
    : null;
  const [consents, deletionRequests, devices, auditEvents] = await Promise.all([
    source.listConsents(adminUserId),
    source.listDeletionRequests(adminUserId),
    source.listDevices(adminUserId),
    source.listAuditEvents(adminUserId, organizationId),
  ]);
  const [mediaRows, anonymousFootprints, storeSettings] = organizationId
    ? await Promise.all([
        source.listMedia(organizationId),
        source.listAnonymousFootprints(organizationId),
        source.listStoreSettings(organizationId),
      ])
    : [[], [], []];
  return {
    account,
    anonymousFootprints,
    auditEvents: auditEvents.map((event) => ({
      ...event,
      summary: redactAuditSummary(event.summary),
    })),
    consents,
    deletionRequests,
    devices,
    exportedAt: exportedAt.toISOString(),
    media: mediaRows,
    organization,
    schemaVersion: 1,
    storeSettings,
  };
}

export function createAccountPrivacyDataSource(
  database: Database,
): AccountPrivacyDataSource {
  return {
    getAdmin: async (adminUserId) => {
      const now = new Date();
      return {
        createdAt: now,
        displayName: process.env.SITE_NAME?.trim() || 'Admin',
        email: process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? '',
        id: adminUserId,
        lastLoginAt: now,
        phone: null,
        updatedAt: now,
      };
    },
    getOrganization: async (organizationId) => {
      const [row] = await database
        .select({
          createdAt: organizations.createdAt,
          id: organizations.id,
          name: organizations.name,
          updatedAt: organizations.updatedAt,
        })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1);
      return row ?? null;
    },
    listConsents: async () => [],
    listDeletionRequests: async () => [],
    listDevices: async (adminUserId) =>
      database
        .select({
          createdAt: sessions.createdAt,
          id: sessions.id,
          lastSeenAt: sessions.lastSeenAt,
          name: sessions.deviceName,
          platform: sessions.platform,
          revokedAt: sessions.revokedAt,
        })
        .from(sessions)
        .where(eq(sessions.adminUserId, adminUserId)),
    listMedia: async (organizationId) =>
      database
        .select({
          byteSize: media.byteSize,
          createdAt: media.createdAt,
          deletedAt: media.deletedAt,
          height: media.height,
          id: media.id,
          kind: media.kind,
          mimeType: media.mimeType,
          originalName: media.originalName,
          processingStatus: media.processingStatus,
          sha256: media.sha256,
          storageKey: media.storageKey,
          width: media.width,
        })
        .from(media)
        .where(eq(media.organizationId, organizationId)),
    listAnonymousFootprints: async () => [],
    listStoreSettings: async (organizationId) => {
      const rows = await database
        .select({
          key: storeSettings.key,
          updatedAt: storeSettings.updatedAt,
          value: storeSettings.value,
        })
        .from(storeSettings)
        .where(eq(storeSettings.organizationId, organizationId))
        .orderBy(storeSettings.key);
      return rows.map((row) => ({
        ...row,
        value: sanitizeStoredSettingValue(row.key, row.value) ?? row.value,
      }));
    },
    listAuditEvents: async (adminUserId, organizationId) =>
      database
        .select({
          action: auditLogs.action,
          createdAt: auditLogs.createdAt,
          id: auditLogs.id,
          summary: auditLogs.summary,
          targetId: auditLogs.targetId,
          targetType: auditLogs.targetType,
        })
        .from(auditLogs)
        .where(
          organizationId
            ? or(
                eq(auditLogs.adminUserId, adminUserId),
                eq(auditLogs.organizationId, organizationId),
              )
            : eq(auditLogs.adminUserId, adminUserId),
        )
        .orderBy(desc(auditLogs.createdAt)),
  };
}

export function registerPrivacyRoutes(
  app: FastifyInstance,
  options: { appOrigin: string; database: Database },
): void {
  const source = createAccountPrivacyDataSource(options.database);

  app.get('/api/v1/admin/privacy/export', async (request, reply) => {
    const admin = await requireAdmin(request, reply, options.database);
    if (!admin) return;
    const data = await buildAccountPrivacyExport(
      source,
      admin.id,
      admin.organizationId,
    );
    reply
      .header(
        'content-disposition',
        'attachment; filename="account-privacy-export.json"',
      )
      .type('application/json')
      .send(data);
  });
}
