import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_DELETION_CONFIRMATION,
  ACCOUNT_DELETION_RETENTION_DAYS,
  buildAccountPrivacyExport,
  redactAuditSummary,
  type AccountPrivacyDataSource,
} from './privacy.js';

const accountId = '00000000-0000-4000-8000-000000000001';
const organizationId = '00000000-0000-4000-8000-000000000002';
const timestamp = new Date('2026-01-01T00:00:00.000Z');

function createSource(): AccountPrivacyDataSource {
  return {
    getAdmin: async () => ({
      createdAt: timestamp,
      displayName: 'Owner',
      email: 'owner@example.com',
      id: accountId,
      lastLoginAt: timestamp,
      phone: null,
      updatedAt: timestamp,
    }),
    getOrganization: async () => ({
      createdAt: timestamp,
      id: organizationId,
      name: 'Album Cloud',
      updatedAt: timestamp,
    }),
    listConsents: async () => [
      {
        acceptedAt: timestamp,
        consentType: 'privacy',
        version: '2026-01',
        withdrawnAt: null,
      },
    ],
    listDeletionRequests: async () => [],
    listDevices: async () => [
      {
        createdAt: timestamp,
        id: '00000000-0000-4000-8000-000000000003',
        lastSeenAt: timestamp,
        name: 'Current device',
        platform: 'browser',
        revokedAt: null,
      },
    ],
    listMedia: async () => [
      {
        byteSize: 10,
        createdAt: timestamp,
        deletedAt: null,
        height: 10,
        id: '00000000-0000-4000-8000-000000000004',
        kind: 'image',
        mimeType: 'image/jpeg',
        originalName: 'photo.jpg',
        processingStatus: 'ready',
        sha256: 'hash',
        storageKey: 'media/00000000-0000-4000-8000-000000000004',
        width: 10,
      },
    ],
    listAnonymousFootprints: async () => [
      {
        channel: null,
        createdAt: timestamp,
        eventType: 'album_view',
        id: 1,
        metadata: {},
        targetId: null,
        targetType: 'album',
        visitorId: '00000000-0000-4000-8000-000000000005',
      },
    ],
    listStoreSettings: async () => [
      { key: 'storeName', updatedAt: timestamp, value: 'Album Cloud' },
    ],
    listAuditEvents: async () => [
      {
        action: 'admin.login',
        createdAt: timestamp,
        id: 1,
        summary: { password: 'should-not-export', deviceId: 'device-1' },
        targetId: accountId,
        targetType: 'admin_user',
      },
    ],
  };
}

describe('single-store privacy controls', () => {
  it('redacts secrets and device fingerprints from audit summaries', () => {
    expect(
      redactAuditSummary({
        authorization: 'secret',
        ipAddress: '192.0.2.1',
        nested: { userAgent: 'browser' },
        safe: 'value',
      }),
    ).toEqual({
      authorization: '[REDACTED]',
      ipAddress: '[REDACTED]',
      nested: { userAgent: '[REDACTED]' },
      safe: 'value',
    });
  });

  it('exports account, local materials, anonymous footprints and audit data', async () => {
    const result = await buildAccountPrivacyExport(
      createSource(),
      accountId,
      organizationId,
      new Date('2026-01-02T00:00:00.000Z'),
    );

    expect(result.schemaVersion).toBe(1);
    expect(result.account).toMatchObject({
      email: 'owner@example.com',
      id: accountId,
    });
    expect(result.media).toHaveLength(1);
    expect(result.anonymousFootprints).toHaveLength(1);
    expect(result.auditEvents[0]?.summary).toEqual({
      password: '[REDACTED]',
      deviceId: 'device-1',
    });
    expect(JSON.stringify(result)).not.toContain('passwordHash');
  });

  it('keeps deletion confirmation and retention explicit', () => {
    expect(ACCOUNT_DELETION_CONFIRMATION).toBe('DELETE ACCOUNT');
    expect(ACCOUNT_DELETION_RETENTION_DAYS).toBe(30);
  });
});
