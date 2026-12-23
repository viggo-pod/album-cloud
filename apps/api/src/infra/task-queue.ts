import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdirSync, renameSync } from 'node:fs';

import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import { taskQueueTasks } from '../db/schema.js';
import type { Database } from './database.js';

export type TaskKind =
  'upload' | 'transcode' | 'translation' | 'report';

export type TaskStatus =
  'queued' | 'running' | 'retry' | 'cancelled' | 'succeeded' | 'failed';

export interface TaskRecord {
  id: string;
  organizationId: string;
  kind: TaskKind;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  createdAt: string;
  updatedAt: string;
  workerId?: string;
  leaseToken: string;
  leaseUntil?: string;
  error?: string;
}

export interface TaskQueue {
  enqueue(input: {
    organizationId: string;
    kind: TaskKind;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    maxAttempts?: number;
  }): Promise<TaskRecord>;
  claim(workerId: string): Promise<TaskRecord | null>;
  claimFor(
    organizationId: string | undefined,
    workerId: string,
  ): Promise<TaskRecord | null>;
  renew(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord>;
  succeed(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord>;
  fail(
    taskId: string,
    workerId: string,
    leaseToken: string,
    error: string,
  ): Promise<TaskRecord>;
  cancel(taskId: string): Promise<TaskRecord>;
  replay(taskId: string): Promise<TaskRecord>;
  get(taskId: string): Promise<TaskRecord | null>;
}

export interface TaskQueueOptions {
  now?: () => Date;
  retryDelayMs?: number;
  leaseMs?: number;
  initialRecords?: TaskRecord[];
}

function cloneTask(task: TaskRecord): TaskRecord {
  return { ...task, payload: { ...task.payload } };
}

function assertWorker(
  task: TaskRecord,
  workerId: string,
  leaseToken: string,
  now = new Date(),
): void {
  if (
    task.status !== 'running' ||
    task.workerId !== workerId ||
    !leaseToken ||
    task.leaseToken !== leaseToken ||
    !task.leaseUntil ||
    new Date(task.leaseUntil) <= now
  ) {
    throw new Error('Task is not owned by this worker');
  }
}

export class InMemoryTaskQueue implements TaskQueue {
  protected readonly records = new Map<string, TaskRecord>();
  protected readonly now: () => Date;
  private readonly retryDelayMs: number;
  private readonly leaseMs: number;

  constructor(options: TaskQueueOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
    this.leaseMs = options.leaseMs ?? 30_000;
    for (const record of options.initialRecords ?? []) {
      this.records.set(record.id, cloneTask(record));
    }
  }

  protected persist(): void {}

  protected recoverExpiredRunning(): boolean {
    const now = this.now();
    let recovered = false;
    for (const task of this.records.values()) {
      if (
        task.status === 'running' &&
        task.leaseUntil &&
        new Date(task.leaseUntil) <= now
      ) {
        task.status = task.attempts >= task.maxAttempts ? 'failed' : 'retry';
        task.error =
          task.attempts >= task.maxAttempts
            ? 'Worker lease expired after max attempts'
            : task.error;
        task.workerId = undefined;
        task.leaseToken = '';
        task.leaseUntil = undefined;
        task.availableAt = now.toISOString();
        task.updatedAt = task.availableAt;
        recovered = true;
      }
    }
    return recovered;
  }

  async enqueue(input: {
    organizationId: string;
    kind: TaskKind;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    maxAttempts?: number;
  }): Promise<TaskRecord> {
    if (!input.idempotencyKey.trim())
      throw new Error('Idempotency key is required');
    if (input.maxAttempts !== undefined && input.maxAttempts < 1) {
      throw new Error('maxAttempts must be positive');
    }
    const existing = [...this.records.values()].find(
      (task) =>
        task.organizationId === input.organizationId &&
        task.idempotencyKey === input.idempotencyKey,
    );
    if (existing) return cloneTask(existing);
    const now = this.now().toISOString();
    const task: TaskRecord = {
      id: randomUUID(),
      organizationId: input.organizationId,
      kind: input.kind,
      payload: { ...input.payload },
      idempotencyKey: input.idempotencyKey,
      status: 'queued',
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      availableAt: now,
      createdAt: now,
      updatedAt: now,
      leaseToken: '',
    };
    this.records.set(task.id, task);
    this.persist();
    return cloneTask(task);
  }

  async claim(workerId: string): Promise<TaskRecord | null> {
    return this.claimFor(undefined, workerId);
  }

  async claimFor(
    organizationId: string | undefined,
    workerId: string,
  ): Promise<TaskRecord | null> {
    if (!workerId.trim()) throw new Error('Worker id is required');
    const recovered = this.recoverExpiredRunning();
    if (recovered) this.persist();
    const now = this.now();
    const candidate = [...this.records.values()]
      .filter(
        (task) =>
          (task.status === 'queued' || task.status === 'retry') &&
          task.attempts < task.maxAttempts &&
          (organizationId === undefined ||
            task.organizationId === organizationId) &&
          new Date(task.availableAt) <= now,
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0];
    if (!candidate) return null;
    candidate.status = 'running';
    candidate.workerId = workerId;
    candidate.leaseToken = randomUUID();
    candidate.leaseUntil = new Date(now.getTime() + this.leaseMs).toISOString();
    candidate.attempts += 1;
    candidate.updatedAt = now.toISOString();
    this.persist();
    return cloneTask(candidate);
  }

  async succeed(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    const task = this.require(taskId);
    assertWorker(task, workerId, leaseToken, this.now());
    task.status = 'succeeded';
    task.workerId = undefined;
    task.leaseToken = '';
    task.leaseUntil = undefined;
    task.error = undefined;
    task.updatedAt = this.now().toISOString();
    this.persist();
    return cloneTask(task);
  }

  async renew(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    const task = this.require(taskId);
    const now = this.now();
    assertWorker(task, workerId, leaseToken, now);
    task.leaseUntil = new Date(now.getTime() + this.leaseMs).toISOString();
    task.updatedAt = now.toISOString();
    this.persist();
    return cloneTask(task);
  }

  async fail(
    taskId: string,
    workerId: string,
    leaseToken: string,
    error: string,
  ): Promise<TaskRecord> {
    const task = this.require(taskId);
    assertWorker(task, workerId, leaseToken, this.now());
    task.error = error;
    task.workerId = undefined;
    task.leaseToken = '';
    task.leaseUntil = undefined;
    task.updatedAt = this.now().toISOString();
    if (task.attempts < task.maxAttempts) {
      task.status = 'retry';
      task.availableAt = new Date(
        this.now().getTime() + this.retryDelayMs * 2 ** (task.attempts - 1),
      ).toISOString();
    } else {
      task.status = 'failed';
    }
    this.persist();
    return cloneTask(task);
  }

  async cancel(taskId: string): Promise<TaskRecord> {
    const task = this.require(taskId);
    if (task.status === 'succeeded' || task.status === 'failed') {
      throw new Error('Completed task cannot be cancelled');
    }
    task.status = 'cancelled';
    task.workerId = undefined;
    task.leaseToken = '';
    task.leaseUntil = undefined;
    task.updatedAt = this.now().toISOString();
    this.persist();
    return cloneTask(task);
  }

  async replay(taskId: string): Promise<TaskRecord> {
    const task = this.require(taskId);
    if (task.status !== 'failed' && task.status !== 'cancelled') {
      throw new Error('Only failed or cancelled tasks can be replayed');
    }
    task.status = 'queued';
    task.attempts = 0;
    task.error = undefined;
    task.workerId = undefined;
    task.leaseToken = '';
    task.leaseUntil = undefined;
    task.availableAt = this.now().toISOString();
    task.updatedAt = task.availableAt;
    this.persist();
    return cloneTask(task);
  }

  async get(taskId: string): Promise<TaskRecord | null> {
    const task = this.records.get(taskId);
    return task ? cloneTask(task) : null;
  }

  private require(taskId: string): TaskRecord {
    const task = this.records.get(taskId);
    if (!task) throw new Error('Task not found');
    return task;
  }
}

export class JsonFileTaskQueue extends InMemoryTaskQueue {
  private readonly statePath: string;
  private readonly lockPath: string;

  constructor(
    statePath: string,
    options: Omit<TaskQueueOptions, 'initialRecords'> = {},
  ) {
    const initialRecords = existsSync(statePath)
      ? (JSON.parse(readFileSync(statePath, 'utf8')) as TaskRecord[])
      : [];
    super({ ...options, initialRecords });
    this.statePath = statePath;
    this.lockPath = `${statePath}.lock`;
    if (this.recoverExpiredRunning() || initialRecords.length > 0)
      this.persist();
  }

  override async enqueue(
    input: Parameters<TaskQueue['enqueue']>[0],
  ): Promise<TaskRecord> {
    return this.withFileLock(() => super.enqueue(input));
  }

  override async claim(workerId: string): Promise<TaskRecord | null> {
    return this.withFileLock(() => super.claimFor(undefined, workerId));
  }

  override async claimFor(
    organizationId: string | undefined,
    workerId: string,
  ): Promise<TaskRecord | null> {
    return this.withFileLock(() => super.claimFor(organizationId, workerId));
  }

  override async succeed(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    return this.withFileLock(() => super.succeed(taskId, workerId, leaseToken));
  }

  override async renew(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    return this.withFileLock(() => super.renew(taskId, workerId, leaseToken));
  }

  override async fail(
    taskId: string,
    workerId: string,
    leaseToken: string,
    error: string,
  ): Promise<TaskRecord> {
    return this.withFileLock(() =>
      super.fail(taskId, workerId, leaseToken, error),
    );
  }

  override async cancel(taskId: string): Promise<TaskRecord> {
    return this.withFileLock(() => super.cancel(taskId));
  }

  override async replay(taskId: string): Promise<TaskRecord> {
    return this.withFileLock(() => super.replay(taskId));
  }

  override async get(taskId: string): Promise<TaskRecord | null> {
    return this.withFileLock(() => super.get(taskId));
  }

  protected override persist(): void {
    mkdirSync(dirname(this.statePath), { recursive: true });
    const temporaryPath = join(
      dirname(this.statePath),
      `.${this.statePath.split('/').pop() ?? 'tasks'}.${process.pid}.tmp`,
    );
    writeFileSync(
      temporaryPath,
      JSON.stringify([...this.records.values()], null, 2),
    );
    renameSync(temporaryPath, this.statePath);
  }

  private reload(): void {
    const records = existsSync(this.statePath)
      ? (JSON.parse(readFileSync(this.statePath, 'utf8')) as TaskRecord[])
      : [];
    this.records.clear();
    for (const record of records) this.records.set(record.id, record);
    if (this.recoverExpiredRunning()) this.persist();
  }

  private async withFileLock<T>(operation: () => Promise<T>): Promise<T> {
    mkdirSync(dirname(this.lockPath), { recursive: true });
    let acquired = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        const descriptor = openSync(this.lockPath, 'wx');
        closeSync(descriptor);
        acquired = true;
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== 'EEXIST') throw error;
        try {
          if (Date.now() - statSync(this.lockPath).mtimeMs > 60_000)
            unlinkSync(this.lockPath);
        } catch {
          // 锁文件在并发进程间消失时继续重试。
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    if (!acquired) throw new Error('Task queue lock timeout');
    try {
      this.reload();
      return await operation();
    } finally {
      try {
        unlinkSync(this.lockPath);
      } catch {
        // 锁已由超时回收时无需重复删除。
      }
    }
  }
}

type TaskQueueRow = typeof taskQueueTasks.$inferSelect;

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toTaskRecord(row: TaskQueueRow): TaskRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    kind: row.kind,
    payload: { ...row.payload },
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    availableAt: toIso(row.availableAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    workerId: row.workerId ?? undefined,
    leaseToken: row.leaseToken ?? '',
    leaseUntil: row.leaseUntil ? toIso(row.leaseUntil) : undefined,
    error: row.error ?? undefined,
  };
}

export class PostgresTaskQueue implements TaskQueue {
  private readonly database: Database;
  private readonly now: () => Date;
  private readonly retryDelayMs: number;
  private readonly leaseMs: number;

  constructor(
    database: Database,
    options: Omit<TaskQueueOptions, 'initialRecords'> = {},
  ) {
    this.database = database;
    this.now = options.now ?? (() => new Date());
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
    this.leaseMs = options.leaseMs ?? 30_000;
  }

  async enqueue(input: {
    organizationId: string;
    kind: TaskKind;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    maxAttempts?: number;
  }): Promise<TaskRecord> {
    if (!input.idempotencyKey.trim())
      throw new Error('Idempotency key is required');
    if (input.maxAttempts !== undefined && input.maxAttempts < 1) {
      throw new Error('maxAttempts must be positive');
    }
    const now = this.now();
    return this.database.transaction(async (tx) => {
      const inserted = await tx
        .insert(taskQueueTasks)
        .values({
          organizationId: input.organizationId,
          kind: input.kind,
          payload: { ...input.payload },
          idempotencyKey: input.idempotencyKey,
          maxAttempts: input.maxAttempts ?? 3,
          availableAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({
          target: [
            taskQueueTasks.organizationId,
            taskQueueTasks.idempotencyKey,
          ],
        })
        .returning();
      if (inserted[0]) return toTaskRecord(inserted[0]);
      const existing = await tx
        .select()
        .from(taskQueueTasks)
        .where(
          and(
            eq(taskQueueTasks.organizationId, input.organizationId),
            eq(taskQueueTasks.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      if (!existing[0])
        throw new Error('Task idempotency record was not found');
      return toTaskRecord(existing[0]);
    });
  }

  async claim(workerId: string): Promise<TaskRecord | null> {
    return this.claimFor(undefined, workerId);
  }

  async claimFor(
    organizationId: string | undefined,
    workerId: string,
  ): Promise<TaskRecord | null> {
    if (!workerId.trim()) throw new Error('Worker id is required');
    return this.database.transaction(async (tx) => {
      const now = this.now();
      await tx
        .update(taskQueueTasks)
        .set({
          workerId: null,
          leaseToken: null,
          leaseUntil: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(taskQueueTasks.status, 'running'),
            lte(taskQueueTasks.leaseUntil, now),
            organizationId
              ? eq(taskQueueTasks.organizationId, organizationId)
              : undefined,
          ),
        );
      await tx
        .update(taskQueueTasks)
        .set({
          status: 'failed',
          error: 'Worker lease expired after max attempts',
          availableAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(taskQueueTasks.status, 'running'),
            isNull(taskQueueTasks.workerId),
            isNull(taskQueueTasks.leaseUntil),
            gte(taskQueueTasks.attempts, taskQueueTasks.maxAttempts),
            organizationId
              ? eq(taskQueueTasks.organizationId, organizationId)
              : undefined,
          ),
        );
      await tx
        .update(taskQueueTasks)
        .set({
          status: 'retry',
          availableAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(taskQueueTasks.status, 'running'),
            isNull(taskQueueTasks.workerId),
            isNull(taskQueueTasks.leaseUntil),
            lt(taskQueueTasks.attempts, taskQueueTasks.maxAttempts),
            organizationId
              ? eq(taskQueueTasks.organizationId, organizationId)
              : undefined,
          ),
        );
      const conditions = [
        or(
          eq(taskQueueTasks.status, 'queued'),
          eq(taskQueueTasks.status, 'retry'),
        ),
        lt(taskQueueTasks.attempts, taskQueueTasks.maxAttempts),
        lte(taskQueueTasks.availableAt, now),
        organizationId
          ? eq(taskQueueTasks.organizationId, organizationId)
          : undefined,
      ];
      const candidates = await tx
        .select()
        .from(taskQueueTasks)
        .where(and(...conditions))
        .orderBy(asc(taskQueueTasks.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });
      const candidate = candidates[0];
      if (!candidate) return null;
      const updated = await tx
        .update(taskQueueTasks)
        .set({
          status: 'running',
          workerId,
          leaseToken: randomUUID(),
          leaseUntil: new Date(now.getTime() + this.leaseMs),
          attempts: sql`${taskQueueTasks.attempts} + 1`,
          updatedAt: now,
        })
        .where(eq(taskQueueTasks.id, candidate.id))
        .returning();
      return updated[0] ? toTaskRecord(updated[0]) : null;
    });
  }

  async renew(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    const now = this.now();
    const updated = await this.database
      .update(taskQueueTasks)
      .set({
        leaseUntil: new Date(now.getTime() + this.leaseMs),
        updatedAt: now,
      })
      .where(
        and(
          eq(taskQueueTasks.id, taskId),
          eq(taskQueueTasks.status, 'running'),
          eq(taskQueueTasks.workerId, workerId),
          eq(taskQueueTasks.leaseToken, leaseToken),
          gt(taskQueueTasks.leaseUntil, now),
        ),
      )
      .returning();
    if (!updated[0]) throw new Error('Task is not owned by this worker');
    return toTaskRecord(updated[0]);
  }

  async succeed(
    taskId: string,
    workerId: string,
    leaseToken: string,
  ): Promise<TaskRecord> {
    const now = this.now();
    const updated = await this.database
      .update(taskQueueTasks)
      .set({
        status: 'succeeded',
        workerId: null,
        leaseToken: null,
        leaseUntil: null,
        error: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(taskQueueTasks.id, taskId),
          eq(taskQueueTasks.status, 'running'),
          eq(taskQueueTasks.workerId, workerId),
          eq(taskQueueTasks.leaseToken, leaseToken),
          gt(taskQueueTasks.leaseUntil, now),
        ),
      )
      .returning();
    if (!updated[0]) throw new Error('Task is not owned by this worker');
    return toTaskRecord(updated[0]);
  }

  async fail(
    taskId: string,
    workerId: string,
    leaseToken: string,
    error: string,
  ): Promise<TaskRecord> {
    return this.database.transaction(async (tx) => {
      const now = this.now();
      const current = await tx
        .select()
        .from(taskQueueTasks)
        .where(
          and(
            eq(taskQueueTasks.id, taskId),
            eq(taskQueueTasks.status, 'running'),
            eq(taskQueueTasks.workerId, workerId),
            eq(taskQueueTasks.leaseToken, leaseToken),
            gt(taskQueueTasks.leaseUntil, now),
          ),
        )
        .limit(1)
        .for('update');
      if (!current[0]) throw new Error('Task is not owned by this worker');
      const retry = current[0].attempts < current[0].maxAttempts;
      const availableAt = retry
        ? new Date(
            now.getTime() + this.retryDelayMs * 2 ** (current[0].attempts - 1),
          )
        : now;
      const updated = await tx
        .update(taskQueueTasks)
        .set({
          status: retry ? 'retry' : 'failed',
          error,
          workerId: null,
          leaseToken: null,
          leaseUntil: null,
          availableAt,
          updatedAt: now,
        })
        .where(eq(taskQueueTasks.id, taskId))
        .returning();
      if (!updated[0]) throw new Error('Task state update failed');
      return toTaskRecord(updated[0]);
    });
  }

  async cancel(taskId: string): Promise<TaskRecord> {
    const now = this.now();
    const updated = await this.database
      .update(taskQueueTasks)
      .set({
        status: 'cancelled',
        workerId: null,
        leaseToken: null,
        leaseUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(taskQueueTasks.id, taskId),
          inArray(taskQueueTasks.status, ['queued', 'retry', 'running']),
        ),
      )
      .returning();
    if (updated[0]) return toTaskRecord(updated[0]);
    const existing = await this.get(taskId);
    if (!existing) throw new Error('Task not found');
    throw new Error('Completed task cannot be cancelled');
  }

  async replay(taskId: string): Promise<TaskRecord> {
    const now = this.now();
    const updated = await this.database
      .update(taskQueueTasks)
      .set({
        status: 'queued',
        attempts: 0,
        error: null,
        workerId: null,
        leaseToken: null,
        leaseUntil: null,
        availableAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(taskQueueTasks.id, taskId),
          inArray(taskQueueTasks.status, ['failed', 'cancelled']),
        ),
      )
      .returning();
    if (updated[0]) return toTaskRecord(updated[0]);
    const existing = await this.get(taskId);
    if (!existing) throw new Error('Task not found');
    throw new Error('Only failed or cancelled tasks can be replayed');
  }

  async get(taskId: string): Promise<TaskRecord | null> {
    const rows = await this.database
      .select()
      .from(taskQueueTasks)
      .where(eq(taskQueueTasks.id, taskId))
      .limit(1);
    return rows[0] ? toTaskRecord(rows[0]) : null;
  }
}
