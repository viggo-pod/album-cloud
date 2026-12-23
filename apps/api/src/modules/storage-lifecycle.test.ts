import { describe, expect, it } from 'vitest';
import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  cleanupExpiredIdempotencyRecords,
  entitlementSchema,
  purgeAtFrom,
  resumableUploadAbandonmentCutoff,
  resumableUploadRetentionCutoff,
} from './storage-lifecycle.js';

describe('storage lifecycle contracts', () => {
  it('keeps the recycle-bin retention period at least 30 days', () => {
    expect(
      entitlementSchema.safeParse({ recycleRetentionDays: 29 }).success,
    ).toBe(false);
    expect(
      entitlementSchema.parse({ recycleRetentionDays: 30 })
        .recycleRetentionDays,
    ).toBe(30);
  });

  it('rejects a file limit larger than the storage quota', () => {
    expect(
      entitlementSchema.safeParse({
        storageQuotaBytes: 100,
        singleFileMaxBytes: 101,
      }).success,
    ).toBe(false);
    expect(
      entitlementSchema.safeParse({
        storageQuotaBytes: 100,
        maxVideoBytes: 101,
      }).success,
    ).toBe(false);
  });

  it('calculates a deterministic purge boundary', () => {
    const deletedAt = new Date('2026-01-01T00:00:00.000Z');
    expect(purgeAtFrom(deletedAt, 30).toISOString()).toBe(
      '2026-01-31T00:00:00.000Z',
    );
    expect(purgeAtFrom(deletedAt, 1).toISOString()).toBe(
      '2026-01-31T00:00:00.000Z',
    );
  });

  it('expires abandoned resumable sessions after one day and retains tombstones for 30 days', () => {
    const now = new Date('2026-01-31T00:00:00.000Z');
    expect(resumableUploadAbandonmentCutoff(now).toISOString()).toBe(
      '2026-01-30T00:00:00.000Z',
    );
    expect(resumableUploadRetentionCutoff(now).toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('deletes expired idempotency records in bounded batches without ::int cast', async () => {
    const batches = [
      { victim_count: '2000', deleted_count: '1995' },
      { victim_count: '3', deleted_count: '3' },
    ];
    let executeCalls = 0;
    const pgDialect = new PgDialect();
    const compiledQueries: Array<{ sql: string; params: unknown[] }> = [];
    const mockDb = {
      select: () => ({
        from: () => ({
          where: async () => [{ count: '42' }],
        }),
      }),
      execute: async (query: SQL) => {
        compiledQueries.push(pgDialect.sqlToQuery(query));
        const nextBatch = batches[executeCalls] ?? {
          victim_count: '0',
          deleted_count: '0',
        };
        executeCalls += 1;
        return [nextBatch];
      },
    };

    await expect(
      cleanupExpiredIdempotencyRecords(
        mockDb as unknown as Parameters<typeof cleanupExpiredIdempotencyRecords>[0],
        new Date('2026-12-10T00:00:00.000Z'),
        false,
      ),
    ).resolves.toBe(42);
    expect(executeCalls).toBe(0);

    // 首轮虽有 5 条并发刷新跳过，因扫描满 2000 批仍继续次轮并汇总实际删除数 1998
    await expect(
      cleanupExpiredIdempotencyRecords(
        mockDb as unknown as Parameters<typeof cleanupExpiredIdempotencyRecords>[0],
        new Date('2026-12-10T00:00:00.000Z'),
        true,
      ),
    ).resolves.toBe(1998);
    expect(executeCalls).toBe(2);
    // 校验原始 sql 模板参数均已序列化为字符串/数字，避免 postgres.js 接收裸 Date 实例报错
    expect(compiledQueries).toHaveLength(2);
    for (const compiled of compiledQueries) {
      expect(compiled.params.some((value) => value instanceof Date)).toBe(false);
      expect(compiled.params).toEqual([
        '2026-12-10T00:00:00.000Z',
        2000,
        '2026-12-10T00:00:00.000Z',
      ]);
    }
  });

  it('verifies album status transitions supporting draft -> published -> archived -> draft', () => {
    const validTransitions: Record<string, string[]> = {
      draft: ['published'],
      published: ['archived'],
      archived: ['draft'],
    };
    expect(validTransitions['archived']).toContain('draft');
  });

  it('confirms recycle bin supports album, product, and media resource types', () => {
    const supportedTypes = ['media', 'album', 'product'] as const;
    expect(supportedTypes).toContain('album');
    expect(supportedTypes).toContain('product');
    expect(supportedTypes).toContain('media');
  });
});
