import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';

import type { media } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  extractLocalizedErrorMeta,
  sendLocalizedError,
  type ApiMessageKey,
  type ApiMessageParams,
} from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import type {
  ResumableUploadStore,
  UploadCompletionContext,
  UploadCompletionResult,
} from '../infra/resumable-upload.js';
import type { StorageAdapter } from '../infra/storage.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { assertTrustedOrigin, requirePermission } from './auth.js';
import {
  resolveEffectiveUploadLimits,
  resolveLimitForMediaExtension,
  StorageLimitError,
  UploadSizeExceededError,
} from './storage-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';

export interface MediaResumableRouteDeps {
  database: Database;
  appOrigin: string;
  maxUploadBytes: number;
  storage: StorageAdapter;
  taskQueue?: TaskQueue;
  resumableUploads: ResumableUploadStore;
  allowedFiles: Record<string, string>;
  extensionFor: (filename: string) => string | null;
  prepareResumableMedia: (
    database: Database,
    context: UploadCompletionContext,
    storage: StorageAdapter,
    taskQueue: TaskQueue | undefined,
    systemLimits?: { maxUploadBytes?: number },
  ) => Promise<void>;
  finalizeResumableMedia: (
    database: Database,
    storage: StorageAdapter,
    taskQueue: TaskQueue | undefined,
    session: UploadCompletionContext['session'],
    completion: UploadCompletionResult,
  ) => Promise<typeof media.$inferSelect>;
  abortResumableMedia: (
    database: Database,
    storage: StorageAdapter,
    taskQueue: TaskQueue | undefined,
    session: UploadCompletionContext['session'],
  ) => Promise<void>;
  toDto: (row: typeof media.$inferSelect) => unknown;
}

/** 注册分片断点续传（会话创建、分片追加、提交与中止）路由。 */
export function registerMediaResumableRoutes(
  app: FastifyInstance,
  deps: MediaResumableRouteDeps,
): void {
  const {
    abortResumableMedia,
    allowedFiles,
    appOrigin,
    database,
    extensionFor,
    finalizeResumableMedia,
    maxUploadBytes,
    prepareResumableMedia,
    resumableUploads,
    storage,
    taskQueue,
    toDto,
  } = deps;

  const sendUploadSizeRejected = (
    reply: FastifyReply,
    requestId: string,
    limit: number,
    received?: number,
    messageKey: ApiMessageKey = 'api.media.fileSizeLimit',
    params?: ApiMessageParams,
  ) => {
    sendLocalizedError(reply, {
      status: 413,
      code: 'UPLOAD_REJECTED',
      messageKey,
      params: params ?? { maxUploadBytes: limit, limit },
      details: received === undefined ? { limit } : { limit, received },
      requestId,
    });
  };

  app.post('/api/v1/admin/media/uploads', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const body = request.body as {
      filename?: unknown;
      totalBytes?: unknown;
      chunkSize?: unknown;
      expectedSha256?: unknown;
    };
    if (
      typeof body?.filename !== 'string' ||
      typeof body.totalBytes !== 'number' ||
      typeof body.chunkSize !== 'number' ||
      (body.expectedSha256 !== undefined && typeof body.expectedSha256 !== 'string')
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.resumable.initRequired',
        requestId: request.id,
      });
      return;
    }
    const extension = extensionFor(body.filename);
    if (!extension || !(extension in allowedFiles)) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_SESSION_REJECTED',
        messageKey: 'api.media.mimeMismatch',
        requestId: request.id,
      });
      return;
    }
    const limits = await resolveEffectiveUploadLimits(database, admin.organizationId!, {
      maxUploadBytes,
    });
    const effectiveLimit = resolveLimitForMediaExtension(limits, extension);
    if (
      !Number.isSafeInteger(body.totalBytes) ||
      body.totalBytes <= 0 ||
      !Number.isSafeInteger(body.chunkSize) ||
      body.chunkSize <= 0
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_SESSION_REJECTED',
        messageKey: 'api.resumable.positiveIntegers',
        requestId: request.id,
      });
      return;
    }
    if (body.totalBytes > effectiveLimit || body.chunkSize > effectiveLimit) {
      sendUploadSizeRejected(
        reply,
        request.id,
        effectiveLimit,
        body.totalBytes,
        'api.resumable.uploadOrChunkLimit',
        { limit: effectiveLimit },
      );
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.media_upload.create:${admin.organizationId}`,
      payload: {
        filename: body.filename,
        totalBytes: body.totalBytes,
        chunkSize: body.chunkSize,
        expectedSha256: body.expectedSha256 ?? null,
      },
      run: async () => {
        try {
          const mediaId = randomUUID();
          const originalName = basename(body.filename as string);
          const session = await resumableUploads.create({
            chunkSize: body.chunkSize as number,
            key: `media/${mediaId}/original${extension}`,
            organizationId: admin.organizationId!,
            ownerId: admin.id,
            contentType: allowedFiles[extension]!,
            originalName,
            totalBytes: body.totalBytes as number,
            expectedSha256: body.expectedSha256 as string | undefined,
          });
          return { statusCode: 201, body: { data: session } };
        } catch {
          sendLocalizedError(reply, {
            status: 400,
            code: 'UPLOAD_SESSION_REJECTED',
            messageKey: 'api.resumable.invalidSession',
            requestId: request.id,
          });
          return null;
        }
      },
    });
  });

  app.patch('/api/v1/admin/media/uploads/:sessionId', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const sessionId = parseUuidParam((request.params as { sessionId?: string }).sessionId);
    const session = sessionId ? await resumableUploads.get(sessionId) : null;
    if (!session || session.organizationId !== admin.organizationId || session.ownerId !== admin.id) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.resumable.sessionNotFound',
        requestId: request.id,
      });
      return;
    }
    const body = request.body as {
      offset?: unknown;
      chunkBase64?: unknown;
      sha256?: unknown;
    };
    const sessionExtension = extensionFor(session.originalName);
    if (!sessionExtension) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_REJECTED',
        messageKey: 'api.media.fileTypeNotAllowed',
        requestId: request.id,
      });
      return;
    }
    const limits = await resolveEffectiveUploadLimits(database, admin.organizationId!, {
      maxUploadBytes,
    });
    const effectiveLimit = resolveLimitForMediaExtension(limits, sessionExtension);
    if (session.totalBytes > effectiveLimit) {
      sendUploadSizeRejected(reply, request.id, effectiveLimit, session.totalBytes);
      return;
    }
    if (
      typeof body?.offset !== 'number' ||
      !Number.isSafeInteger(body.offset) ||
      body.offset < 0 ||
      typeof body.chunkBase64 !== 'string' ||
      (body.sha256 !== undefined && typeof body.sha256 !== 'string')
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.resumable.chunkRequired',
        requestId: request.id,
      });
      return;
    }
    // 先校验 Base64 编码长度上限，避免恶意超大载荷触发高额内存解码
    const maxEncodedLength = Math.ceil(Math.min(session.chunkSize, effectiveLimit) * 4 / 3) + 4;
    if (body.chunkBase64.length > maxEncodedLength) {
      sendUploadSizeRejected(
        reply,
        request.id,
        effectiveLimit,
        undefined,
        'api.resumable.chunkLimit',
        { limit: effectiveLimit },
      );
      return;
    }
    if (
      !/^[A-Za-z0-9+/]*={0,2}$/.test(body.chunkBase64) ||
      Buffer.from(body.chunkBase64, 'base64').toString('base64').replace(/=+$/, '') !==
        body.chunkBase64.replace(/=+$/, '')
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.resumable.chunkRequired',
        requestId: request.id,
      });
      return;
    }
    const chunk = Buffer.from(body.chunkBase64, 'base64');
    if (chunk.byteLength === 0) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.resumable.chunkEmpty',
        requestId: request.id,
      });
      return;
    }
    if (
      chunk.byteLength > session.chunkSize ||
      body.offset + chunk.byteLength > effectiveLimit ||
      session.receivedBytes + chunk.byteLength > effectiveLimit
    ) {
      sendUploadSizeRejected(
        reply,
        request.id,
        effectiveLimit,
        body.offset + chunk.byteLength,
      );
      return;
    }
    try {
      const result = await resumableUploads.append({
        body: Readable.from([chunk]),
        offset: body.offset,
        sessionId: session.id,
        sha256: body.sha256,
      });
      reply.send({ data: result });
    } catch {
      sendLocalizedError(reply, {
        status: 409,
        code: 'UPLOAD_CHUNK_REJECTED',
        messageKey: 'api.resumable.invalidChunk',
        requestId: request.id,
      });
    }
  });

  app.post('/api/v1/admin/media/uploads/:sessionId/complete', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const sessionId = parseUuidParam((request.params as { sessionId?: string }).sessionId);
    const session = sessionId ? await resumableUploads.get(sessionId) : null;
    if (!session || session.organizationId !== admin.organizationId || session.ownerId !== admin.id) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.resumable.sessionNotFound',
        requestId: request.id,
      });
      return;
    }
    const sessionExtension = extensionFor(session.originalName);
    if (!sessionExtension) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'UPLOAD_REJECTED',
        messageKey: 'api.media.fileTypeNotAllowed',
        requestId: request.id,
      });
      return;
    }
    const limits = await resolveEffectiveUploadLimits(database, admin.organizationId!, {
      maxUploadBytes,
    });
    const effectiveLimit = resolveLimitForMediaExtension(limits, sessionExtension);
    if (session.totalBytes > effectiveLimit || session.receivedBytes > effectiveLimit) {
      sendUploadSizeRejected(
        reply,
        request.id,
        effectiveLimit,
        Math.max(session.totalBytes, session.receivedBytes),
      );
      return;
    }
    try {
      const result = await resumableUploads.complete(session.id, (context) =>
        prepareResumableMedia(database, context, storage, taskQueue, {
          maxUploadBytes,
        }),
      );
      const finalizingSession = {
        ...session,
        status: 'finalizing' as const,
        finalizationOwner: result.finalizationOwner,
      };
      const heartbeat = resumableUploads.touch
        ? setInterval(() => {
            void resumableUploads.touch?.(session.id, result.finalizationOwner).catch(() => undefined);
          }, 30_000)
        : undefined;
      heartbeat?.unref();
      try {
        const record = await finalizeResumableMedia(
          database,
          storage,
          taskQueue,
          finalizingSession,
          result,
        );
        await resumableUploads.markCompleted?.(session.id, result.finalizationOwner);
        reply.send({ data: toDto(record) });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
      }
    } catch (error) {
      if (error instanceof UploadSizeExceededError) {
        sendUploadSizeRejected(
          reply,
          request.id,
          error.limit,
          error.received,
        );
        return;
      }
      if (error instanceof StorageLimitError) {
        sendLocalizedError(reply, {
          status: 409,
          code: error.code,
          messageKey: error.messageKey,
          details: error.details,
          requestId: request.id,
        });
        return;
      }
      const meta = extractLocalizedErrorMeta(error);
      sendLocalizedError(reply, {
        status: 409,
        code: 'UPLOAD_NOT_COMPLETE',
        messageKey: meta.messageKey ?? 'api.resumable.completeFailed',
        params: meta.messageParams,
        requestId: request.id,
      });
    }
  });

  app.delete('/api/v1/admin/media/uploads/:sessionId', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(request, reply, database, 'media.write');
    if (!admin) return;
    const sessionId = parseUuidParam((request.params as { sessionId?: string }).sessionId);
    const session = sessionId ? await resumableUploads.get(sessionId) : null;
    if (!session || session.organizationId !== admin.organizationId || session.ownerId !== admin.id) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.resumable.sessionNotFound',
        requestId: request.id,
      });
      return;
    }
    const aborted = await resumableUploads.abort(session.id);
    if (aborted?.status === 'aborted') {
      await abortResumableMedia(database, storage, taskQueue, aborted);
    }
    reply.send({ data: { ok: true } });
  });
}
