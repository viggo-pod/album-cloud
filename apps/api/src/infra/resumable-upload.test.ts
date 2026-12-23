import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createDatabaseConnection } from './database.js';
import {
  LocalResumableUploadStore,
  type UploadSession,
} from './resumable-upload.js';
import { LocalStorageAdapter, type StorageAdapter } from './storage.js';
import { eq } from 'drizzle-orm';
import { resumableUploadSessions } from '../db/schema.js';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('LocalResumableUploadStore', () => {
  it('supports pause/resume, idempotent chunk replay and checksum validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
    const mediaRoot = join(root, 'media');
    try {
      const store = new LocalResumableUploadStore(
        join(root, 'sessions'),
        new LocalStorageAdapter(mediaRoot),
      );
      const session = await store.create({
        chunkSize: 3,
        expectedSha256: sha256('abcdef'),
        key: 'media/one/original.txt',
        organizationId: 'org-1',
        ownerId: 'admin-1',
        totalBytes: 6,
      });
      await expect(
        readFile(join(root, 'sessions', session.id, 'session.json'), 'utf8'),
      ).resolves.toContain(session.id);
      await store.append({
        body: Readable.from([Buffer.from('abc')]),
        offset: 0,
        sessionId: session.id,
      });
      await expect(
        store.append({
          body: Readable.from([Buffer.from('abc')]),
          offset: 0,
          sessionId: session.id,
        }),
      ).resolves.toMatchObject({ receivedBytes: 3 });
      await expect(
        store.append({
          body: Readable.from([Buffer.from('f')]),
          offset: 4,
          sessionId: session.id,
        }),
      ).rejects.toThrow('current received offset');
      await store.append({
        body: Readable.from([Buffer.from('def')]),
        offset: 3,
        sessionId: session.id,
      });
      await expect(store.complete(session.id)).resolves.toMatchObject({
        bytes: 6,
        key: 'media/one/original.txt',
        sha256: sha256('abcdef'),
      });
      await expect(
        readFile(join(mediaRoot, 'media/one/original.txt'), 'utf8'),
      ).resolves.toBe('abcdef');
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'completed',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('runs preparation before publishing and is retry-safe after completion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
    try {
      const storage = new LocalStorageAdapter(join(root, 'media'));
      const store = new LocalResumableUploadStore(
        join(root, 'sessions'),
        storage,
      );
      const session = await store.create({
        chunkSize: 4,
        expectedSha256: sha256('good'),
        key: 'media/prepared/original.txt',
        organizationId: 'org-1',
        ownerId: 'admin-1',
        totalBytes: 4,
      });
      await store.append({
        body: Readable.from([Buffer.from('good')]),
        offset: 0,
        sessionId: session.id,
      });
      await expect(
        store.complete(session.id, async () => {
          throw new Error('simulated preparation failure');
        }),
      ).rejects.toThrow('simulated preparation failure');
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'active',
      });
      let preparations = 0;
      await store.complete(session.id, async (context) => {
        preparations += 1;
        const chunks: Buffer[] = [];
        for await (const chunk of context.openRead())
          chunks.push(Buffer.from(chunk as Uint8Array));
        expect(Buffer.concat(chunks).toString()).toBe('good');
      });
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'finalizing',
      });
      await store.markCompleted?.(session.id);
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'completed',
      });
      await store.complete(session.id, async () => {
        preparations += 1;
      });
      expect(preparations).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('renews the finalizing lease while preparation is still running', async () => {
      const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
      try {
        const store = new LocalResumableUploadStore(
          join(root, 'sessions'),
          new LocalStorageAdapter(join(root, 'media')),
        );
        const session = await store.create({
          chunkSize: 4,
          expectedSha256: sha256('good'),
          key: 'media/heartbeat/original.txt',
          organizationId: 'org-1',
          ownerId: 'admin-1',
          totalBytes: 4,
        });
        await store.append({
          body: Readable.from([Buffer.from('good')]),
          offset: 0,
          sessionId: session.id,
        });

        let preparationStarted!: () => void;
        let releasePreparation!: () => void;
        const started = new Promise<void>((resolve) => {
          preparationStarted = resolve;
        });
        const preparation = new Promise<void>((resolve) => {
          releasePreparation = resolve;
        });
        const completion = store.complete(session.id, async () => {
          preparationStarted();
          await preparation;
        });
        await started;
        const before = await store.get(session.id);
        expect(before?.status).toBe('finalizing');
        let touched = false;
        const touchResult = store
          .touch?.(session.id, before?.finalizationOwner)
          .then((value) => {
          touched = true;
          return value;
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(touched).toBe(true);
        await expect(touchResult).resolves.toMatchObject({
          status: 'finalizing',
        });
        releasePreparation();
        const result = await completion;
        await store.markCompleted?.(session.id, result.finalizationOwner);
        await expect(
          store.touch?.(session.id, result.finalizationOwner),
        ).resolves.toBeNull();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('does not revive a failed finalization after a heartbeat attempt', async () => {
      const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
      try {
        const store = new LocalResumableUploadStore(
          join(root, 'sessions'),
          new LocalStorageAdapter(join(root, 'media')),
        );
        const session = await store.create({
          chunkSize: 4,
          expectedSha256: sha256('good'),
          key: 'media/heartbeat-failure/original.txt',
          organizationId: 'org-1',
          ownerId: 'admin-1',
          totalBytes: 4,
        });
        await store.append({
          body: Readable.from([Buffer.from('good')]),
          offset: 0,
          sessionId: session.id,
        });
        let preparationStarted!: () => void;
        let releasePreparation!: () => void;
        const started = new Promise<void>((resolve) => {
          preparationStarted = resolve;
        });
        const preparation = new Promise<void>((resolve) => {
          releasePreparation = resolve;
        });
        const completion = store.complete(session.id, async () => {
          preparationStarted();
          await preparation;
          throw new Error('preparation failed');
        });
        await started;
        const current = await store.get(session.id);
        const touchResult = store.touch?.(
          session.id,
          current?.finalizationOwner,
        );
        releasePreparation();
        await expect(completion).rejects.toThrow('preparation failed');
        await touchResult;
        await expect(store.get(session.id)).resolves.toMatchObject({
          status: 'active',
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('rejects concurrent completion while a finalization lease is active', async () => {
      const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
      try {
        const store = new LocalResumableUploadStore(
          join(root, 'sessions'),
          new LocalStorageAdapter(join(root, 'media')),
        );
        const session = await store.create({
          chunkSize: 4,
          expectedSha256: sha256('good'),
          key: 'media/concurrent/original.txt',
          organizationId: 'org-1',
          ownerId: 'admin-1',
          totalBytes: 4,
        });
        await store.append({
          body: Readable.from([Buffer.from('good')]),
          offset: 0,
          sessionId: session.id,
        });
        let preparationStarted!: () => void;
        let releasePreparation!: () => void;
        const started = new Promise<void>((resolve) => {
          preparationStarted = resolve;
        });
        const preparation = new Promise<void>((resolve) => {
          releasePreparation = resolve;
        });
        const completion = store.complete(session.id, async () => {
          preparationStarted();
          await preparation;
        });
        await started;
        await expect(store.complete(session.id)).rejects.toThrow(
          'already finalizing',
        );
        releasePreparation();
        const result = await completion;
        await store.markCompleted?.(session.id, result.finalizationOwner);
        await expect(store.get(session.id)).resolves.toMatchObject({
          status: 'completed',
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

  it('persists an active session and removes aborted state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
    try {
      const sessionRoot = join(root, 'sessions');
      const storage = new LocalStorageAdapter(join(root, 'media'));
      const first = new LocalResumableUploadStore(sessionRoot, storage);
      const session = await first.create({
        chunkSize: 4,
        expectedSha256: sha256('abcd'),
        key: 'media/two/original.txt',
        organizationId: 'org-1',
        ownerId: 'admin-1',
        totalBytes: 4,
      });
      await first.append({
        body: Readable.from([Buffer.from('ab')]),
        offset: 0,
        sessionId: session.id,
      });
      const recovered = new LocalResumableUploadStore(sessionRoot, storage);
      await expect(recovered.get(session.id)).resolves.toMatchObject({
        receivedBytes: 2,
      });
      await recovered.abort(session.id);
      await expect(recovered.get(session.id)).resolves.toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a final checksum mismatch without publishing the object', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
    try {
      const store = new LocalResumableUploadStore(
        join(root, 'sessions'),
        new LocalStorageAdapter(join(root, 'media')),
      );
      const session = await store.create({
        chunkSize: 4,
        expectedSha256: sha256('good'),
        key: 'media/three/original.txt',
        organizationId: 'org-1',
        ownerId: 'admin-1',
        totalBytes: 4,
      });
      await store.append({
        body: Readable.from([Buffer.from('bad!')]),
        offset: 0,
        sessionId: session.id,
      });
      await expect(store.complete(session.id)).rejects.toThrow(
        'Upload checksum mismatch',
      );
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'active',
      });
      await expect(
        readFile(join(root, 'media/media/three/original.txt')),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('recovers when storage publish succeeds before session finalization', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-resumable-'));
    try {
      const base = new LocalStorageAdapter(join(root, 'media'));
      let failAfterPut = true;
      const flaky: StorageAdapter = {
        delete: (key) => base.delete(key),
        deletePrefix: (prefix) => base.deletePrefix(prefix),
        exists: (key) => base.exists(key),
        openRead: (key) => base.openRead(key),
        openReadRange: (key, start, end) => base.openReadRange(key, start, end),
        stat: (key) => base.stat(key),
        put: async (input) => {
          await base.put(input);
          if (failAfterPut) {
            failAfterPut = false;
            throw new Error('simulated finalization crash');
          }
        },
      };
      const store = new LocalResumableUploadStore(
        join(root, 'sessions'),
        flaky,
      );
      const session = await store.create({
        chunkSize: 4,
        expectedSha256: sha256('good'),
        key: 'media/four/original.txt',
        organizationId: 'org-1',
        ownerId: 'admin-1',
        totalBytes: 4,
      });
      await store.append({
        body: Readable.from([Buffer.from('good')]),
        offset: 0,
        sessionId: session.id,
      });
      await expect(store.complete(session.id)).rejects.toThrow(
        'simulated finalization crash',
      );
      await expect(store.complete(session.id)).resolves.toMatchObject({
        key: 'media/four/original.txt',
      });
      await expect(store.get(session.id)).resolves.toMatchObject({
        status: 'completed',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const postgresDescribe = process.env.TEST_DATABASE_URL ? describe : describe.skip;

  postgresDescribe('DB-backed resumable sessions', () => {
    it('recovers metadata and chunks across store instances', async () => {
      const root = await mkdtemp(join(tmpdir(), 'album-resumable-db-'));
      const database = createDatabaseConnection(process.env.TEST_DATABASE_URL!);
      let sessionId: string | undefined;
      try {
        const storage = new LocalStorageAdapter(join(root, 'shared-media'));
        const first = new LocalResumableUploadStore(
          join(root, 'sessions-a'),
          storage,
          database.db,
        );
        const second = new LocalResumableUploadStore(
          join(root, 'sessions-b'),
          storage,
          database.db,
        );
        const session = await first.create({
          chunkSize: 4,
          expectedSha256: sha256('good'),
          key: 'media/db-backed/original.txt',
          organizationId: 'org-db-backed',
          ownerId: 'admin-db-backed',
          totalBytes: 4,
        });
        sessionId = session.id;
        await first.append({
          body: Readable.from([Buffer.from('good')]),
          offset: 0,
          sessionId: session.id,
        });
        await expect(second.get(session.id)).resolves.toMatchObject({
          receivedBytes: 4,
          status: 'active',
        });
        await expect(second.complete(session.id)).resolves.toMatchObject({
          key: session.key,
        });
        await expect(second.get(session.id)).resolves.toMatchObject({
          status: 'completed',
        });
      } finally {
        if (sessionId) {
          await database.db
            .delete(resumableUploadSessions)
            .where(eq(resumableUploadSessions.id, sessionId));
        }
        await database.close();
        await rm(root, { recursive: true, force: true });
      }
    });

    it('serializes concurrent chunk writes across store instances', async () => {
      const root = await mkdtemp(join(tmpdir(), 'album-resumable-db-concurrent-'));
      const database = createDatabaseConnection(process.env.TEST_DATABASE_URL!);
      let sessionId: string | undefined;
      try {
        const storage = new LocalStorageAdapter(join(root, 'shared-media'));
        const first = new LocalResumableUploadStore(
          join(root, 'sessions-a'),
          storage,
          database.db,
        );
        const second = new LocalResumableUploadStore(
          join(root, 'sessions-b'),
          storage,
          database.db,
        );
        const session = await first.create({
          chunkSize: 4,
          expectedSha256: sha256('goodnext'),
          key: 'media/db-backed-concurrent/original.txt',
          organizationId: 'org-db-backed-concurrent',
          ownerId: 'admin-db-backed-concurrent',
          totalBytes: 8,
        });
        sessionId = session.id;
        const results = await Promise.allSettled([
          first.append({
            body: Readable.from([Buffer.from('good')]),
            offset: 0,
            sessionId: session.id,
          }),
          second.append({
            body: Readable.from([Buffer.from('nope')]),
            offset: 0,
            sessionId: session.id,
          }),
        ]);
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
        const accepted = results.find(
          (result): result is PromiseFulfilledResult<UploadSession> =>
            result.status === 'fulfilled',
        );
        expect(accepted?.value.chunks['0']?.sha256).toBeDefined();
        expect([sha256('good'), sha256('nope')]).toContain(
          accepted?.value.chunks['0']?.sha256,
        );
        await expect(second.get(session.id)).resolves.toMatchObject({
          receivedBytes: 4,
          chunks: {
            '0': {
              bytes: 4,
              sha256: accepted?.value.chunks['0']?.sha256,
            },
          },
        });
      } finally {
        if (sessionId) {
          await database.db
            .delete(resumableUploadSessions)
            .where(eq(resumableUploadSessions.id, sessionId));
        }
        await database.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
