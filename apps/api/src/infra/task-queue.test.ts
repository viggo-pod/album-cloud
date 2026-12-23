import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createDatabaseConnection } from './database.js';
import {
  InMemoryTaskQueue,
  JsonFileTaskQueue,
  PostgresTaskQueue,
} from './task-queue.js';
import { eq } from 'drizzle-orm';
import { taskQueueTasks } from '../db/schema.js';

describe('InMemoryTaskQueue', () => {
  it('fences a stale lease even when a worker id is reused', async () => {
    let current = new Date('2026-01-01T00:00:00.000Z');
    const queue = new InMemoryTaskQueue({
      now: () => current,
      retryDelayMs: 1,
      leaseMs: 10,
    });
    const task = await queue.enqueue({
      idempotencyKey: 'lease-token-fence',
      kind: 'upload',
      maxAttempts: 2,
      organizationId: 'org-1',
      payload: {},
    });
    const firstClaim = await queue.claim('worker-reused');
    expect(firstClaim?.leaseToken).toBeTruthy();
    await queue.fail(
      task.id,
      'worker-reused',
      firstClaim!.leaseToken,
      'temporary',
    );
    current = new Date(current.getTime() + 1);
    const secondClaim = await queue.claim('worker-reused');
    expect(secondClaim?.leaseToken).toBeTruthy();
    expect(secondClaim?.leaseToken).not.toBe(firstClaim?.leaseToken);
    await expect(
      queue.succeed(task.id, 'worker-reused', firstClaim!.leaseToken),
    ).rejects.toThrow('Task is not owned by this worker');
    await expect(
      queue.succeed(task.id, 'worker-reused', secondClaim!.leaseToken),
    ).resolves.toMatchObject({ status: 'succeeded', error: undefined });
  });

  it('deduplicates, retries with backoff, cancels and replays tasks', async () => {
    let current = new Date('2026-01-01T00:00:00.000Z');
    const queue = new InMemoryTaskQueue({
      now: () => current,
      retryDelayMs: 10,
    });
    const first = await queue.enqueue({
      idempotencyKey: 'upload:one',
      kind: 'upload',
      maxAttempts: 2,
      organizationId: 'org-1',
      payload: { sessionId: 'one' },
    });
    await expect(
      queue.enqueue({
        idempotencyKey: 'upload:one',
        kind: 'upload',
        organizationId: 'org-1',
        payload: { sessionId: 'changed' },
      }),
    ).resolves.toMatchObject({ id: first.id, payload: { sessionId: 'one' } });
    const otherOrganization = await queue.enqueue({
      idempotencyKey: 'upload:one',
      kind: 'upload',
      organizationId: 'org-2',
      payload: { sessionId: 'org-2' },
    });
    expect(otherOrganization.id).not.toBe(first.id);
    await queue.cancel(otherOrganization.id);

    const claimed = await queue.claim('worker-a');
    expect(claimed).toMatchObject({
      id: first.id,
      status: 'running',
      attempts: 1,
    });
    await expect(
      queue.succeed(first.id, 'worker-b', claimed!.leaseToken),
    ).rejects.toThrow('Task is not owned by this worker');
    const retry = await queue.fail(
      first.id,
      'worker-a',
      claimed!.leaseToken,
      'temporary',
    );
    expect(retry).toMatchObject({
      status: 'retry',
      attempts: 1,
      error: 'temporary',
    });
    expect(await queue.claimFor('org-1', 'worker-a')).toBeNull();
    current = new Date(current.getTime() + 10);
    const claimedAgain = await queue.claimFor('org-1', 'worker-a');
    expect(claimedAgain).toMatchObject({ status: 'running', attempts: 2 });
    const failed = await queue.fail(
      first.id,
      'worker-a',
      claimedAgain!.leaseToken,
      'permanent',
    );
    expect(failed.status).toBe('failed');
    const replayed = await queue.replay(first.id);
    expect(replayed).toMatchObject({ status: 'queued', attempts: 0 });

    const cancelled = await queue.enqueue({
      idempotencyKey: 'report:one',
      kind: 'report',
      organizationId: 'org-1',
      payload: {},
    });
    await expect(queue.cancel(cancelled.id)).resolves.toMatchObject({
      status: 'cancelled',
    });
    await expect(queue.replay(cancelled.id)).resolves.toMatchObject({
      status: 'queued',
    });

    const isolated = await queue.enqueue({
      idempotencyKey: 'export:org-2',
      kind: 'report',
      organizationId: 'org-2',
      payload: { secret: 'org-2' },
    });
    await expect(queue.claimFor('org-3', 'worker-org-3')).resolves.toBeNull();
    await expect(
      queue.claimFor('org-2', 'worker-org-2'),
    ).resolves.toMatchObject({
      id: isolated.id,
      organizationId: 'org-2',
    });
  });

  it('renews a running lease and rejects completion after expiry', async () => {
    let current = new Date('2026-01-01T00:00:00.000Z');
    const queue = new InMemoryTaskQueue({
      leaseMs: 1_000,
      now: () => current,
    });
    const task = await queue.enqueue({
      idempotencyKey: 'lease-renewal',
      kind: 'upload',
      organizationId: 'org-1',
      payload: {},
    });
    const claimed = await queue.claim('worker-1');
    expect(claimed?.id).toBe(task.id);
    current = new Date('2026-01-01T00:00:00.800Z');
    const renewed = await queue.renew(task.id, 'worker-1', claimed!.leaseToken);
    expect(renewed.leaseUntil).toBe('2026-01-01T00:00:01.800Z');
    current = new Date('2026-01-01T00:00:01.801Z');
    await expect(
      queue.succeed(task.id, 'worker-1', claimed!.leaseToken),
    ).rejects.toThrow('Task is not owned by this worker');
  });

  it('does not retry an expired lease beyond maxAttempts', async () => {
    let current = new Date('2026-01-01T00:00:00.000Z');
    const queue = new InMemoryTaskQueue({
      leaseMs: 1_000,
      now: () => current,
    });
    const task = await queue.enqueue({
      idempotencyKey: 'lease-max-attempts',
      kind: 'report',
      maxAttempts: 1,
      organizationId: 'org-1',
      payload: {},
    });
    await expect(queue.claim('worker-1')).resolves.toMatchObject({
      id: task.id,
      attempts: 1,
    });
    current = new Date(current.getTime() + 1_001);
    await expect(queue.claim('worker-2')).resolves.toBeNull();
    await expect(queue.get(task.id)).resolves.toMatchObject({
      status: 'failed',
      attempts: 1,
    });
  });

  it('does not claim a retry record that already reached maxAttempts', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z').toISOString();
    const task = new InMemoryTaskQueue({
      initialRecords: [
        {
          id: randomUUID(),
          organizationId: 'org-1',
          kind: 'report',
          payload: {},
          idempotencyKey: 'retry-at-max',
          status: 'retry',
          attempts: 2,
          maxAttempts: 2,
          availableAt: now,
          createdAt: now,
          updatedAt: now,
          leaseToken: '',
        },
      ],
      now: () => new Date(now),
    });

    await expect(task.claim('worker-1')).resolves.toBeNull();
  });
});

describe('JsonFileTaskQueue', () => {
  it('recovers queued state after a process restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-task-queue-'));
    const statePath = join(root, 'tasks.json');
    try {
      const queue = new JsonFileTaskQueue(statePath);
      const task = await queue.enqueue({
        idempotencyKey: 'export:one',
        kind: 'report',
        organizationId: 'org-1',
        payload: { albumId: 'album-1' },
      });
      const recovered = new JsonFileTaskQueue(statePath);
      await expect(recovered.get(task.id)).resolves.toMatchObject({
        kind: 'report',
        status: 'queued',
      });
      await expect(readFile(statePath, 'utf8')).resolves.toContain(task.id);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('serializes claims across instances and requeues expired worker leases', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-task-queue-'));
    const statePath = join(root, 'tasks.json');
    let current = new Date('2026-01-01T00:00:00.000Z');
    try {
      const first = new JsonFileTaskQueue(statePath, {
        leaseMs: 10,
        now: () => current,
      });
      const second = new JsonFileTaskQueue(statePath, {
        leaseMs: 10,
        now: () => current,
      });
      const task = await first.enqueue({
        idempotencyKey: 'transcode:one',
        kind: 'transcode',
        organizationId: 'org-1',
        payload: {},
      });
      const [claimedByFirst, claimedBySecond] = await Promise.all([
        first.claim('worker-a'),
        second.claim('worker-b'),
      ]);
      expect([claimedByFirst, claimedBySecond].filter(Boolean)).toHaveLength(1);
      current = new Date(current.getTime() + 11);
      const recovered = new JsonFileTaskQueue(statePath, {
        leaseMs: 10,
        now: () => current,
      });
      await expect(recovered.claim('worker-c')).resolves.toMatchObject({
        id: task.id,
        status: 'running',
        attempts: 2,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists an expired lease as failed when it reaches maxAttempts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-task-queue-'));
    const statePath = join(root, 'tasks.json');
    let current = new Date('2026-01-01T00:00:00.000Z');
    try {
      const queue = new JsonFileTaskQueue(statePath, {
        leaseMs: 10,
        now: () => current,
      });
      const task = await queue.enqueue({
        idempotencyKey: 'export:expired-at-max',
        kind: 'report',
        maxAttempts: 1,
        organizationId: 'org-1',
        payload: {},
      });
      await queue.claim('worker-a');
      current = new Date(current.getTime() + 11);
      await expect(queue.get(task.id)).resolves.toMatchObject({
        status: 'failed',
        attempts: 1,
      });
      const recovered = new JsonFileTaskQueue(statePath, {
        now: () => current,
      });
      await expect(recovered.get(task.id)).resolves.toMatchObject({
        status: 'failed',
        attempts: 1,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const postgresDescribe = process.env.TEST_DATABASE_URL
  ? describe
  : describe.skip;

postgresDescribe('PostgresTaskQueue', () => {
  const database = createDatabaseConnection(process.env.TEST_DATABASE_URL!);
  let current = new Date('2026-01-01T00:00:00.000Z');
  const queue = new PostgresTaskQueue(database.db, {
    leaseMs: 1_000,
    now: () => current,
    retryDelayMs: 10,
  });
  const taskIds: string[] = [];

  afterAll(async () => {
    if (taskIds.length > 0) {
      await database.db
        .delete(taskQueueTasks)
        .where(eq(taskQueueTasks.id, taskIds[0]!));
    }
    await database.close();
  });

  it('deduplicates concurrent enqueue and preserves lease state transitions', async () => {
    const organizationId = `test-${randomUUID()}`;
    const idempotencyKey = `upload-${randomUUID()}`;
    const [first, second] = await Promise.all([
      queue.enqueue({
        idempotencyKey,
        kind: 'upload',
        organizationId,
        payload: { sessionId: 'one' },
      }),
      queue.enqueue({
        idempotencyKey,
        kind: 'upload',
        organizationId,
        payload: { sessionId: 'two' },
      }),
    ]);
    expect(second.id).toBe(first.id);
    taskIds.push(first.id);

    await expect(
      queue.claimFor('other-org', 'worker-other'),
    ).resolves.toBeNull();
    const claimed = await queue.claimFor(organizationId, 'worker-a');
    expect(claimed).toMatchObject({
      id: first.id,
      attempts: 1,
      status: 'running',
    });
    current = new Date(current.getTime() + 500);
    await expect(
      queue.renew(first.id, 'worker-a', claimed!.leaseToken),
    ).resolves.toMatchObject({
      leaseUntil: '2026-01-01T00:00:01.500Z',
    });
    const retry = await queue.fail(
      first.id,
      'worker-a',
      claimed!.leaseToken,
      'temporary',
    );
    expect(retry).toMatchObject({ status: 'retry', attempts: 1 });
    current = new Date(current.getTime() + 10);
    const claimedAgain = await queue.claim('worker-b');
    expect(claimedAgain).toMatchObject({ id: first.id, attempts: 2 });
    await expect(
      queue.succeed(first.id, 'worker-b', claimedAgain!.leaseToken),
    ).resolves.toMatchObject({
      status: 'succeeded',
    });
  });

  it('fences stale renew and fail calls after a Postgres lease takeover', async () => {
    const organizationId = `test-${randomUUID()}`;
    const task = await queue.enqueue({
      idempotencyKey: `lease-takeover-${randomUUID()}`,
      kind: 'report',
      maxAttempts: 2,
      organizationId,
      payload: {},
    });
    taskIds.push(task.id);

    const firstClaim = await queue.claimFor(organizationId, 'worker-a');
    expect(firstClaim?.leaseToken).toBeTruthy();
    current = new Date(current.getTime() + 1_001);
    const secondClaim = await queue.claimFor(organizationId, 'worker-b');
    expect(secondClaim?.leaseToken).toBeTruthy();
    expect(secondClaim?.leaseToken).not.toBe(firstClaim?.leaseToken);

    await expect(
      queue.renew(task.id, 'worker-a', firstClaim!.leaseToken),
    ).rejects.toThrow('Task is not owned by this worker');
    await expect(
      queue.fail(task.id, 'worker-a', firstClaim!.leaseToken, 'stale'),
    ).rejects.toThrow('Task is not owned by this worker');
    await expect(
      queue.succeed(task.id, 'worker-b', secondClaim!.leaseToken),
    ).resolves.toMatchObject({ status: 'succeeded' });
  });

  it('does not claim a Postgres retry record that reached maxAttempts', async () => {
    const organizationId = `test-${randomUUID()}`;
    const task = await queue.enqueue({
      idempotencyKey: `retry-at-max-${randomUUID()}`,
      kind: 'report',
      maxAttempts: 2,
      organizationId,
      payload: {},
    });
    taskIds.push(task.id);
    await database.db
      .update(taskQueueTasks)
      .set({
        attempts: 2,
        status: 'retry',
        availableAt: current,
      })
      .where(eq(taskQueueTasks.id, task.id));

    await expect(queue.claimFor(organizationId, 'worker-at-max')).resolves.toBe(
      null,
    );
    await expect(queue.get(task.id)).resolves.toMatchObject({
      attempts: 2,
      status: 'retry',
    });
  });
});
