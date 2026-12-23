import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  createTaskHandlerRegistry,
  type TaskHandlerRegistry,
} from '../infra/task-handlers.js';
import type { StorageAdapter } from '../infra/storage.js';
import { InMemoryTaskQueue } from '../infra/task-queue.js';
import { runTaskOnce } from './task-worker.js';

class RenewFailingTaskQueue extends InMemoryTaskQueue {
  private renewCalls = 0;

  override async renew(taskId: string, workerId: string, leaseToken: string) {
    this.renewCalls += 1;
    if (this.renewCalls === 2) throw new Error('lease lost');
    return super.renew(taskId, workerId, leaseToken);
  }
}

class HeartbeatFailingTaskQueue extends InMemoryTaskQueue {
  private renewCalls = 0;

  constructor(private readonly onFailure: () => void) {
    super({ leaseMs: 100 });
  }

  override async renew(taskId: string, workerId: string, leaseToken: string) {
    this.renewCalls += 1;
    if (this.renewCalls === 2) {
      this.onFailure();
      throw new Error('heartbeat lost');
    }
    return super.renew(taskId, workerId, leaseToken);
  }
}

function createStorage(
  onDeletePrefix: (prefix: string) => void,
): StorageAdapter {
  return {
    delete: async () => undefined,
    deletePrefix: async (prefix) => onDeletePrefix(prefix),
    exists: async () => true,
    openRead: () => Readable.from([]),
    openReadRange: () => Readable.from([]),
    put: async () => undefined,
    stat: async () => null,
  };
}

describe('task worker handlers', () => {
  it('executes the trusted storage cleanup handler and completes the task', async () => {
    const deletedPrefixes: string[] = [];
    const storage = createStorage((prefix) => deletedPrefixes.push(prefix));
    const queue = new InMemoryTaskQueue();
    const task = await queue.enqueue({
      idempotencyKey: 'cleanup:one',
      kind: 'upload',
      organizationId: 'org-1',
      payload: {
        prefix: 'media/00000000-0000-4000-8000-000000000001',
        task: 'storage-cleanup',
      },
    });

    await expect(
      runTaskOnce({
        handlers: createTaskHandlerRegistry({ storage }),
        queue,
        storage,
        workerId: 'worker-1',
      }),
    ).resolves.toBe(true);
    expect(deletedPrefixes).toEqual([
      'media/00000000-0000-4000-8000-000000000001',
    ]);
    await expect(queue.get(task.id)).resolves.toMatchObject({
      status: 'succeeded',
    });
  });

  it('fails unsupported business work explicitly instead of marking it succeeded', async () => {
    const storage = createStorage(() => undefined);
    const queue = new InMemoryTaskQueue();
    const task = await queue.enqueue({
      idempotencyKey: 'transcode:one',
      kind: 'transcode',
      maxAttempts: 1,
      organizationId: 'org-1',
      payload: { mediaId: 'media-1' },
    });

    await expect(
      runTaskOnce({ queue, storage, workerId: 'worker-1' }),
    ).resolves.toBe(true);
    await expect(queue.get(task.id)).resolves.toMatchObject({
      error: 'Task handler is unavailable for transcode:transcode',
      status: 'failed',
    });
  });

  it('retries when the handler loses its lease before the second side effect fence', async () => {
    const storage = createStorage(() => undefined);
    const queue = new RenewFailingTaskQueue();
    const task = await queue.enqueue({
      idempotencyKey: 'cleanup:lease-loss',
      kind: 'upload',
      organizationId: 'org-1',
      payload: {
        prefix: 'media/00000000-0000-4000-8000-000000000001',
        task: 'storage-cleanup',
      },
    });

    await expect(
      runTaskOnce({
        handlers: createTaskHandlerRegistry({ storage }),
        queue,
        storage,
        workerId: 'worker-1',
      }),
    ).resolves.toBe(true);
    await expect(queue.get(task.id)).resolves.toMatchObject({
      error: 'lease lost',
      status: 'retry',
    });
  });

  it.each([
    'media/not-a-uuid',
    'media/../secret',
    'media/00000000-0000-4000-8000-000000000001/extra',
  ])(
    'rejects storage cleanup prefix %s before touching storage',
    async (prefix) => {
      let deleteCalls = 0;
      const storage = createStorage(() => {
        deleteCalls += 1;
      });
      const queue = new InMemoryTaskQueue();
      const task = await queue.enqueue({
        idempotencyKey: `cleanup:invalid:${prefix}`,
        kind: 'upload',
        maxAttempts: 1,
        organizationId: 'org-1',
        payload: { prefix, task: 'storage-cleanup' },
      });

      await expect(
        runTaskOnce({
          handlers: createTaskHandlerRegistry({ storage }),
          queue,
          storage,
          workerId: 'worker-1',
        }),
      ).resolves.toBe(true);
      expect(deleteCalls).toBe(0);
      await expect(queue.get(task.id)).resolves.toMatchObject({
        status: 'failed',
      });
    },
  );

  it('fails the task when the heartbeat loses its lease during handler work', async () => {
    let signalHeartbeatFailure!: () => void;
    const heartbeatFailed = new Promise<void>((resolve) => {
      signalHeartbeatFailure = resolve;
    });
    const storage = createStorage(() => undefined);
    const queue = new HeartbeatFailingTaskQueue(signalHeartbeatFailure);
    const handlers: TaskHandlerRegistry = new Map([
      [
        'upload:heartbeat-test',
        async ({ assertLease }) => {
          await heartbeatFailed;
          await new Promise((resolve) => setImmediate(resolve));
          await assertLease();
        },
      ],
    ]);
    const task = await queue.enqueue({
      idempotencyKey: 'heartbeat:loss',
      kind: 'upload',
      organizationId: 'org-1',
      payload: { task: 'heartbeat-test' },
    });

    await expect(
      runTaskOnce({
        handlers,
        heartbeatMs: 1,
        queue,
        storage,
        workerId: 'worker-1',
      }),
    ).resolves.toBe(true);
    await expect(queue.get(task.id)).resolves.toMatchObject({
      error: 'Task lease was lost',
      status: 'retry',
    });
  });
});
