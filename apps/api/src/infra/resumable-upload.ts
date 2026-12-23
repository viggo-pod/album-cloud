import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';

import { resumableUploadSessions } from '../db/schema.js';
import type { Database } from './database.js';
import type { StorageAdapter } from './storage.js';

export type UploadSessionStatus =
  'active' | 'finalizing' | 'completed' | 'aborted';

export interface UploadSession {
  id: string;
  organizationId: string;
  ownerId: string;
  originalName: string;
  contentType?: string;
  key: string;
  totalBytes: number;
  chunkSize: number;
  expectedSha256?: string;
  receivedBytes: number;
  chunks: Record<string, { bytes: number; sha256: string }>;
  status: UploadSessionStatus;
  finalizationOwner?: string;
  finalizationLeaseUntil?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UploadCompletionResult {
  key: string;
  bytes: number;
  sha256: string;
  finalizationOwner?: string;
}

export interface UploadCompletionContext {
  session: UploadSession;
  bytes: number;
  sha256: string;
  openRead(): NodeJS.ReadableStream;
  assertOwner(): Promise<void>;
}

export interface ResumableUploadStore {
  create(input: {
    organizationId: string;
    ownerId: string;
    originalName?: string;
    contentType?: string;
    key: string;
    totalBytes: number;
    chunkSize: number;
    expectedSha256?: string;
  }): Promise<UploadSession>;
  get(sessionId: string): Promise<UploadSession | null>;
  append(input: {
    sessionId: string;
    offset: number;
    body: NodeJS.ReadableStream;
    sha256?: string;
  }): Promise<UploadSession>;
  complete(
    sessionId: string,
    prepare?: (context: UploadCompletionContext) => Promise<void>,
  ): Promise<UploadCompletionResult>;
  markCompleted?(
    sessionId: string,
    finalizationOwner?: string,
  ): Promise<UploadSession>;
  touch?(
    sessionId: string,
    finalizationOwner?: string,
  ): Promise<UploadSession | null>;
  abort(sessionId: string): Promise<UploadSession | null>;
}

function assertKey(key: string): void {
  if (
    !key ||
    key.startsWith('/') ||
    key.includes('\\') ||
    key
      .split('/')
      .some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error('Upload key escapes object namespace');
  }
}

function assertSha256(value: string): void {
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new Error('SHA-256 must be lowercase hexadecimal');
}

async function readBody(
  body: NodeJS.ReadableStream,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as string | Uint8Array);
    size += buffer.byteLength;
    if (size > maxBytes)
      throw new Error('Upload chunk exceeds configured chunk size');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function sha256Stream(stream: NodeJS.ReadableStream): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk as Uint8Array);
  return digest.digest('hex');
}

const FINALIZATION_LEASE_MS = 90_000;

export class LocalResumableUploadStore implements ResumableUploadStore {
  private readonly root: string;
  private readonly storage: StorageAdapter;
  private readonly database?: Database;
  private mutationTail: Promise<void> = Promise.resolve();

  constructor(root: string, storage: StorageAdapter, database?: Database) {
    this.root = resolve(root);
    this.storage = storage;
    this.database = database;
  }

  async create(input: {
    organizationId: string;
    ownerId: string;
    originalName?: string;
    contentType?: string;
    key: string;
    totalBytes: number;
    chunkSize: number;
    expectedSha256?: string;
  }): Promise<UploadSession> {
    assertKey(input.key);
    if (input.expectedSha256 !== undefined) assertSha256(input.expectedSha256);
    if (!Number.isSafeInteger(input.totalBytes) || input.totalBytes <= 0) {
      throw new Error('totalBytes must be a positive safe integer');
    }
    if (!Number.isSafeInteger(input.chunkSize) || input.chunkSize <= 0) {
      throw new Error('chunkSize must be a positive safe integer');
    }
    const id = randomUUID();
    const directory = this.directory(id);
    await mkdir(directory, { recursive: true });
    await writeFile(this.partPath(id), Buffer.alloc(0));
    const now = new Date().toISOString();
    const session: UploadSession = {
      id,
      organizationId: input.organizationId,
      ownerId: input.ownerId,
      originalName:
        input.originalName ?? input.key.split('/').at(-1) ?? 'upload',
      contentType: input.contentType,
      key: input.key,
      totalBytes: input.totalBytes,
      chunkSize: input.chunkSize,
      expectedSha256: input.expectedSha256,
      receivedBytes: 0,
      chunks: {},
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    await this.writeLocalSession(session);
    if (this.database) {
      try {
        await this.database.insert(resumableUploadSessions).values({
          id: session.id,
          organizationId: session.organizationId,
          ownerId: session.ownerId,
          metadata: session as unknown as Record<string, unknown>,
          status: 'active',
          createdAt: new Date(now),
          updatedAt: new Date(now),
        });
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      }
    }
    return session;
  }

  async get(sessionId: string): Promise<UploadSession | null> {
    if (this.database) {
      const [row] = await this.database
        .select({
          metadata: resumableUploadSessions.metadata,
          organizationId: resumableUploadSessions.organizationId,
          ownerId: resumableUploadSessions.ownerId,
          status: resumableUploadSessions.status,
          finalizationOwner: resumableUploadSessions.finalizationOwner,
          finalizationLeaseUntil:
            resumableUploadSessions.finalizationLeaseUntil,
          updatedAt: resumableUploadSessions.updatedAt,
        })
        .from(resumableUploadSessions)
        .where(eq(resumableUploadSessions.id, sessionId))
        .limit(1);
      const session = row ? this.sessionFromDatabaseRow(row) : null;
      if (session) return session;
    }
    return this.readLocalSession(sessionId);
  }

  async append(input: {
    sessionId: string;
    offset: number;
    body: NodeJS.ReadableStream;
    sha256?: string;
  }): Promise<UploadSession> {
    return this.withMutationLock(() => this.appendUnlocked(input));
  }

  private async appendUnlocked(input: {
    sessionId: string;
    offset: number;
    body: NodeJS.ReadableStream;
    sha256?: string;
  }): Promise<UploadSession> {
    const session = await this.requireActive(input.sessionId);
    if (!Number.isSafeInteger(input.offset) || input.offset < 0)
      throw new Error('Invalid chunk offset');
    const body = await readBody(input.body, session.chunkSize);
    if (
      body.byteLength === 0 ||
      input.offset + body.byteLength > session.totalBytes
    ) {
      throw new Error('Invalid chunk length');
    }
    const digest = createHash('sha256').update(body).digest('hex');
    if (input.sha256 && input.sha256 !== digest)
      throw new Error('Chunk checksum mismatch');
    if (this.database) {
      const updatedSession = await this.database.transaction(
        async (transaction) => {
          const [row] = await transaction
            .select({
              metadata: resumableUploadSessions.metadata,
              organizationId: resumableUploadSessions.organizationId,
              ownerId: resumableUploadSessions.ownerId,
              status: resumableUploadSessions.status,
              finalizationOwner: resumableUploadSessions.finalizationOwner,
              finalizationLeaseUntil:
                resumableUploadSessions.finalizationLeaseUntil,
              updatedAt: resumableUploadSessions.updatedAt,
            })
            .from(resumableUploadSessions)
            .where(eq(resumableUploadSessions.id, input.sessionId))
            .for('update')
            .limit(1);
          const locked = row ? this.sessionFromDatabaseRow(row) : null;
          if (!locked) throw new Error('Upload session not found');
          if (locked.status !== 'active')
            throw new Error('Upload session is no longer active');
          const existing = locked.chunks[String(input.offset)];
          if (existing) {
            if (
              existing.bytes !== body.byteLength ||
              existing.sha256 !== digest
            ) {
              throw new Error('Chunk conflicts with an already received range');
            }
            return locked;
          }
          if (input.offset !== locked.receivedBytes) {
            throw new Error(
              'Chunks must be appended at the current received offset',
            );
          }
          await this.storage.put({
            key: this.chunkKey(locked.id, input.offset),
            body: Readable.from([body]),
            contentLength: body.byteLength,
            contentType: 'application/octet-stream',
          });
          locked.chunks[String(input.offset)] = {
            bytes: body.byteLength,
            sha256: digest,
          };
          locked.receivedBytes += body.byteLength;
          locked.updatedAt = new Date().toISOString();
          const [updated] = await transaction
            .update(resumableUploadSessions)
            .set({
              metadata: locked as unknown as Record<string, unknown>,
              updatedAt: new Date(locked.updatedAt),
            })
            .where(
              and(
                eq(resumableUploadSessions.id, locked.id),
                eq(resumableUploadSessions.status, 'active'),
              ),
            )
            .returning({ id: resumableUploadSessions.id });
          if (!updated) throw new Error('Upload session changed during append');
          return locked;
        },
      );
      await this.writeLocalSession(updatedSession);
      return updatedSession;
    }
    const existing = session.chunks[String(input.offset)];
    if (existing) {
      if (existing.bytes !== body.byteLength || existing.sha256 !== digest) {
        throw new Error('Chunk conflicts with an already received range');
      }
      return session;
    }
    if (input.offset !== session.receivedBytes) {
      throw new Error('Chunks must be appended at the current received offset');
    }
    const handle = await open(this.partPath(session.id), 'r+');
    try {
      await handle.write(body, 0, body.byteLength, input.offset);
      await handle.sync();
    } finally {
      await handle.close();
    }
    session.chunks[String(input.offset)] = {
      bytes: body.byteLength,
      sha256: digest,
    };
    session.receivedBytes += body.byteLength;
    session.updatedAt = new Date().toISOString();
    await this.writeSession(session);
    return session;
  }

  async complete(
    sessionId: string,
    prepare?: (context: UploadCompletionContext) => Promise<void>,
  ): Promise<UploadCompletionResult> {
    return this.completeUnlocked(sessionId, prepare);
  }

  private async completeUnlocked(
    sessionId: string,
    prepare?: (context: UploadCompletionContext) => Promise<void>,
  ): Promise<UploadCompletionResult> {
    const prepared = await this.withMutationLock(async () => {
      const session = await this.get(sessionId);
      if (!session) throw new Error('Upload session not found');
      if (session.status === 'completed') {
        return {
          result: {
            key: session.key,
            bytes: session.totalBytes,
            sha256: session.expectedSha256 ?? '',
          },
        };
      }
      const active = await this.requireCompletable(sessionId);
      if (active.receivedBytes !== active.totalBytes)
        throw new Error('Upload is incomplete');
      const wasFinalizing = active.status === 'finalizing';
      const now = new Date();
      if (
        wasFinalizing &&
        active.finalizationOwner &&
        active.finalizationLeaseUntil &&
        new Date(active.finalizationLeaseUntil) > now
      ) {
        throw new Error('Upload session is already finalizing');
      }
      const finalizationOwner = randomUUID();
      active.status = 'finalizing';
      active.finalizationOwner = finalizationOwner;
      active.finalizationLeaseUntil = new Date(
        now.getTime() + FINALIZATION_LEASE_MS,
      ).toISOString();
      await this.claimFinalization(active, finalizationOwner, now);
      active.updatedAt = now.toISOString();
      await this.writeSession(active);
      return { active, finalizationOwner, wasFinalizing };
    });
    if ('result' in prepared && prepared.result) return prepared.result;

    const { active, finalizationOwner, wasFinalizing } = prepared;
    const published = wasFinalizing && (await this.storage.exists(active.key));
    const heartbeat = setInterval(() => {
      void this.touch(active.id, finalizationOwner).catch(() => undefined);
    }, 30_000);
    heartbeat.unref();
    try {
      const source = published
        ? this.storage.openRead(active.key)
        : this.openPartRead(active);
      const sha256 = await sha256Stream(source);
      if (active.expectedSha256 && sha256 !== active.expectedSha256)
        throw new Error('Upload checksum mismatch');
      active.expectedSha256 = sha256;
      await this.writeSession(active);
      if (prepare) {
        await prepare({
          session: active,
          bytes: active.totalBytes,
          sha256,
          assertOwner: () =>
            this.assertFinalizationOwner(active.id, finalizationOwner),
          openRead: () =>
            published
              ? this.storage.openRead(active.key)
              : this.openPartRead(active),
        });
      }
      if (await this.storage.exists(active.key)) {
        const existingSha256 = await sha256Stream(
          this.storage.openRead(active.key),
        );
        if (existingSha256 !== sha256)
          throw new Error('Storage object already exists');
      } else {
        await this.storage.put({
          key: active.key,
          body: this.openPartRead(active),
          contentLength: active.totalBytes,
          contentType: active.contentType,
        });
      }
      await this.withMutationLock(async () => {
        const latest = await this.get(active.id);
        if (
          !latest ||
          latest.status !== 'finalizing' ||
          latest.finalizationOwner !== finalizationOwner
        ) {
          throw new Error('Upload session is no longer finalizing');
        }
        const now = new Date();
        const committed = prepare
          ? await this.renewFinalization(active.id, finalizationOwner, now)
          : await this.completeFinalization(active.id, finalizationOwner, now);
        if (!committed) throw new Error('Upload finalization lease was lost');
        latest.status = prepare ? 'finalizing' : 'completed';
        if (!prepare) {
          latest.finalizationOwner = undefined;
          latest.finalizationLeaseUntil = undefined;
        } else {
          latest.finalizationLeaseUntil = new Date(
            now.getTime() + FINALIZATION_LEASE_MS,
          ).toISOString();
        }
        latest.updatedAt = now.toISOString();
        await this.writeSession(latest);
      });
      if (!prepare) {
        await rm(this.partPath(active.id), { force: true });
        if (this.database)
          await this.storage.deletePrefix(this.chunkPrefix(active.id));
      }
      return {
        key: active.key,
        bytes: active.totalBytes,
        sha256,
        finalizationOwner: prepare ? finalizationOwner : undefined,
      };
    } catch (error) {
      await this.withMutationLock(async () => {
        const retryable = await this.get(active.id);
        if (
          retryable?.status === 'finalizing' &&
          retryable.finalizationOwner === finalizationOwner
        ) {
          const now = new Date();
          const released = await this.releaseFinalization(
            active.id,
            finalizationOwner,
            now,
          );
          if (!released) return;
          retryable.status = 'active';
          retryable.finalizationOwner = undefined;
          retryable.finalizationLeaseUntil = undefined;
          retryable.updatedAt = now.toISOString();
          await this.writeSession(retryable);
        }
      });
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async markCompleted(
    sessionId: string,
    finalizationOwner?: string,
  ): Promise<UploadSession> {
    return this.withMutationLock(async () => {
      const session = await this.get(sessionId);
      if (!session) throw new Error('Upload session not found');
      if (session.status === 'completed') return session;
      if (session.status !== 'finalizing')
        throw new Error('Upload session is not finalizing');
      if (this.database && !finalizationOwner) {
        throw new Error('Upload finalization owner is required');
      }
      if (
        finalizationOwner &&
        session.finalizationOwner !== finalizationOwner
      ) {
        throw new Error('Upload session is not owned by this finalizer');
      }
      if (this.database) {
        const completed = await this.completeFinalization(
          session.id,
          finalizationOwner!,
          new Date(),
        );
        if (!completed) throw new Error('Upload finalization lease was lost');
      }
      session.status = 'completed';
      session.finalizationOwner = undefined;
      session.finalizationLeaseUntil = undefined;
      session.updatedAt = new Date().toISOString();
      await this.writeSession(session);
      await rm(this.partPath(session.id), { force: true });
      if (this.database)
        await this.storage.deletePrefix(this.chunkPrefix(session.id));
      return session;
    });
  }

  async touch(
    sessionId: string,
    finalizationOwner?: string,
  ): Promise<UploadSession | null> {
    return this.withMutationLock(async () => {
      const session = await this.get(sessionId);
      if (
        !session ||
        session.status !== 'finalizing' ||
        !finalizationOwner ||
        session.finalizationOwner !== finalizationOwner
      ) {
        return null;
      }
      const now = new Date();
      if (!(await this.renewFinalization(session.id, finalizationOwner, now)))
        return null;
      session.updatedAt = now.toISOString();
      session.finalizationLeaseUntil = new Date(
        now.getTime() + FINALIZATION_LEASE_MS,
      ).toISOString();
      await this.writeSession(session);
      return session;
    });
  }

  async abort(sessionId: string): Promise<UploadSession | null> {
    return this.withMutationLock(() => this.abortUnlocked(sessionId));
  }

  private async abortUnlocked(
    sessionId: string,
  ): Promise<UploadSession | null> {
    const session = await this.get(sessionId);
    if (!session) return null;
    if (session.status !== 'active') return session;
    if (this.database && !(await this.abortFinalization(session.id)))
      return session;
    session.status = 'aborted';
    session.updatedAt = new Date().toISOString();
    await this.writeSession(session);
    await rm(this.directory(session.id), { recursive: true, force: true });
    if (this.database)
      await this.storage.deletePrefix(this.chunkPrefix(session.id));
    return session;
  }

  private async claimFinalization(
    session: UploadSession,
    finalizationOwner: string,
    now: Date,
  ): Promise<void> {
    if (!this.database) return;
    await this.database
      .insert(resumableUploadSessions)
      .values({
        id: session.id,
        organizationId: session.organizationId,
        ownerId: session.ownerId,
        status: 'active',
        createdAt: new Date(session.createdAt),
        updatedAt: now,
      })
      .onConflictDoNothing();
    const claimed = await this.database
      .update(resumableUploadSessions)
      .set({
        status: 'finalizing',
        finalizationOwner,
        finalizationLeaseUntil: new Date(now.getTime() + FINALIZATION_LEASE_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, session.id),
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
    if (!claimed[0]) throw new Error('Upload session is already finalizing');
  }

  private async renewFinalization(
    sessionId: string,
    finalizationOwner: string,
    now: Date,
  ): Promise<boolean> {
    if (!this.database) return true;
    const renewed = await this.database
      .update(resumableUploadSessions)
      .set({
        finalizationLeaseUntil: new Date(now.getTime() + FINALIZATION_LEASE_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, sessionId),
          eq(resumableUploadSessions.status, 'finalizing'),
          eq(resumableUploadSessions.finalizationOwner, finalizationOwner),
          gt(resumableUploadSessions.finalizationLeaseUntil, now),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    return Boolean(renewed[0]);
  }

  private async completeFinalization(
    sessionId: string,
    finalizationOwner: string,
    now: Date,
  ): Promise<boolean> {
    if (!this.database) return true;
    const completed = await this.database
      .update(resumableUploadSessions)
      .set({
        status: 'completed',
        finalizationOwner: null,
        finalizationLeaseUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, sessionId),
          eq(resumableUploadSessions.status, 'finalizing'),
          eq(resumableUploadSessions.finalizationOwner, finalizationOwner),
          gt(resumableUploadSessions.finalizationLeaseUntil, now),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    return Boolean(completed[0]);
  }

  private async releaseFinalization(
    sessionId: string,
    finalizationOwner: string,
    now: Date,
  ): Promise<boolean> {
    if (!this.database) return true;
    const released = await this.database
      .update(resumableUploadSessions)
      .set({
        status: 'active',
        finalizationOwner: null,
        finalizationLeaseUntil: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(resumableUploadSessions.id, sessionId),
          eq(resumableUploadSessions.status, 'finalizing'),
          eq(resumableUploadSessions.finalizationOwner, finalizationOwner),
          gt(resumableUploadSessions.finalizationLeaseUntil, now),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    return Boolean(released[0]);
  }

  private async abortFinalization(sessionId: string): Promise<boolean> {
    if (!this.database) return true;
    const aborted = await this.database
      .update(resumableUploadSessions)
      .set({
        status: 'aborted',
        finalizationOwner: null,
        finalizationLeaseUntil: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(resumableUploadSessions.id, sessionId),
          eq(resumableUploadSessions.status, 'active'),
        ),
      )
      .returning({ id: resumableUploadSessions.id });
    return Boolean(aborted[0]);
  }

  private async assertFinalizationOwner(
    sessionId: string,
    finalizationOwner: string,
  ): Promise<void> {
    if (!this.database) return;
    const now = new Date();
    const rows = await this.database
      .select({ id: resumableUploadSessions.id })
      .from(resumableUploadSessions)
      .where(
        and(
          eq(resumableUploadSessions.id, sessionId),
          eq(resumableUploadSessions.status, 'finalizing'),
          eq(resumableUploadSessions.finalizationOwner, finalizationOwner),
          gt(resumableUploadSessions.finalizationLeaseUntil, now),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new Error('Upload finalization lease was lost');
  }

  private directory(sessionId: string): string {
    if (!/^[0-9a-f-]{36}$/.test(sessionId))
      throw new Error('Invalid upload session id');
    const uploadRoot = resolve(this.root);
    const directory = resolve(uploadRoot, sessionId);
    if (!directory.startsWith(`${uploadRoot}${sep}`)) {
      throw new Error('Upload session escapes upload root');
    }
    return directory;
  }

  private metadataPath(sessionId: string): string {
    return join(this.directory(sessionId), 'session.json');
  }

  private partPath(sessionId: string): string {
    return join(this.directory(sessionId), 'payload.part');
  }

  private chunkPrefix(sessionId: string): string {
    return `.uploads/${sessionId}/chunks`;
  }

  private chunkKey(sessionId: string, offset: number): string {
    return `${this.chunkPrefix(sessionId)}/${offset}`;
  }

  private openPartRead(session: UploadSession): Readable {
    if (!this.database) return createReadStream(this.partPath(session.id));
    const storage = this.storage;
    const offsets = Object.keys(session.chunks)
      .map(Number)
      .sort((left, right) => left - right);
    return Readable.from(
      (async function* () {
        for (const offset of offsets) {
          const stream = storage.openRead(
            `.uploads/${session.id}/chunks/${offset}`,
          );
          for await (const chunk of stream) yield chunk;
        }
      })(),
    );
  }

  private async writeSession(session: UploadSession): Promise<void> {
    await this.writeLocalSession(session);
    if (this.database) {
      const [updated] = await this.database
        .update(resumableUploadSessions)
        .set({
          metadata: session as unknown as Record<string, unknown>,
          updatedAt: new Date(session.updatedAt),
        })
        .where(
          and(
            eq(resumableUploadSessions.id, session.id),
            eq(resumableUploadSessions.status, session.status),
            session.finalizationOwner
              ? eq(
                  resumableUploadSessions.finalizationOwner,
                  session.finalizationOwner,
                )
              : isNull(resumableUploadSessions.finalizationOwner),
          ),
        )
        .returning({ id: resumableUploadSessions.id });
      if (!updated) throw new Error('Upload session changed during update');
    }
  }

  private async writeLocalSession(session: UploadSession): Promise<void> {
    await mkdir(dirname(this.metadataPath(session.id)), { recursive: true });
    const temporaryPath = `${this.metadataPath(session.id)}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(session));
    await rename(temporaryPath, this.metadataPath(session.id));
  }

  private sessionFromDatabaseRow(row: {
    metadata: unknown;
    organizationId: string;
    ownerId: string;
    status: string;
    finalizationOwner: string | null;
    finalizationLeaseUntil: Date | null;
    updatedAt: Date;
  }): UploadSession | null {
    if (!row.metadata || Object.keys(row.metadata).length === 0) return null;
    return {
      ...(row.metadata as UploadSession),
      organizationId: row.organizationId,
      ownerId: row.ownerId,
      status: row.status as UploadSessionStatus,
      finalizationOwner: row.finalizationOwner ?? undefined,
      finalizationLeaseUntil: row.finalizationLeaseUntil?.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async readLocalSession(
    sessionId: string,
  ): Promise<UploadSession | null> {
    try {
      return JSON.parse(
        await readFile(this.metadataPath(sessionId), 'utf8'),
      ) as UploadSession;
    } catch {
      return null;
    }
  }

  private async requireActive(sessionId: string): Promise<UploadSession> {
    const session = await this.get(sessionId);
    if (!session) throw new Error('Upload session not found');
    if (session.status !== 'active')
      throw new Error('Upload session is no longer active');
    return session;
  }

  private async requireCompletable(sessionId: string): Promise<UploadSession> {
    const session = await this.get(sessionId);
    if (!session) throw new Error('Upload session not found');
    if (!['active', 'finalizing'].includes(session.status))
      throw new Error('Upload session is no longer active');
    return session;
  }

  private async withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
