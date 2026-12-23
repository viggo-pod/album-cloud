import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { API_MANIFEST, apiPaths, type HealthStatus } from '@album-cloud/contracts';

import {
  albums,
  folders,
  media,
  pushSubscriptions,
  taskQueueTasks,
} from './db/schema.js';
import { buildApiErrorBody, resolveRequestLocale, sendLocalizedError } from './i18n/index.js';
import type { Database } from './infra/database.js';
import {
  getRuntimeMetricsSnapshot,
  recordClientError,
  recordHttpResponse,
} from './infra/metrics.js';
import { enforceRequestRate } from './infra/request-rate-limit.js';
import type { StorageAdapter } from './infra/storage.js';
import type { R2PublicEdgeConfig } from './infra/r2-public-media.js';
import type { TaskQueue } from './infra/task-queue.js';
import type { WebPushAdapter } from './infra/web-push.js';
import { isDatabaseErrorCode } from './modules/validation-helpers.js';
import { registerAlbumRoutes } from './modules/albums.js';
import { registerFolderRoutes } from './modules/folders.js';
import {
  registerAuthRoutes,
  requireAdmin,
  requireTrustedAppOrigin,
} from './modules/auth.js';
import { type TranslationAdapter } from './modules/content-translations.js';
import { registerMediaRoutes } from './modules/media.js';
import { registerNewArrivalAdminRoutes } from './modules/new-arrivals.js';
import { registerPushRoutes } from './modules/notifications.js';
import { registerPrivacyRoutes } from './modules/privacy.js';
import { registerPrivateAlbumShareRoutes } from './modules/private-album-shares.js';
import { registerPublicCloudRoutes } from './modules/public-cloud.js';
import { registerShortLinkRoutes } from './modules/short-links.js';
import { registerSettingsRoutes } from './modules/settings.js';
import {
  registerFeishuWebhookRoutes,
  type FeishuWebhookConfig,
} from './modules/feishu-webhook.js';
import {
  registerGdriveBackupRoutes,
  type GdriveBackupConfig,
} from './modules/gdrive-backup.js';
import { registerStorageLifecycleRoutes } from './modules/storage-lifecycle.js';

export interface ApiGatewayOptions extends R2PublicEdgeConfig {
  appOrigin?: string;
  cookieSecure?: boolean;
  database?: Database;
  isReady?: () => Promise<boolean>;
  maxUploadBytes?: number;
  mediaRoot?: string;
  storageAdapter?: StorageAdapter;
  taskQueue?: TaskQueue;
  shareAccessRateLimit?: { max: number; windowMs: number };
  shareAccessRateLimitDiscriminatorHeader?: string;
  translationAdapter?: TranslationAdapter;
  webPushAdapter?: WebPushAdapter;
  pushEncryptionKey?: string;
  vapidPublicKey?: string;
  infraProviderName?: string;
  storageProviderName?: string;
  r2PresignedUrlTtlSeconds?: number;
  feishuWebhook?: FeishuWebhookConfig;
  feishuWebhookConfigured?: boolean;
  gdriveBackup?: GdriveBackupConfig;
  gdriveBackupConfigured?: boolean;
  storageDriver?: string;
  storeName?: string;
}

const clientErrorReportSchema = z
  .object({
    scope: z.enum(['public', 'admin']),
    message: z.string().trim().min(1).max(300),
    pathname: z.string().trim().max(200).optional(),
    stack: z.string().max(1000).optional(),
  })
  .strict();

/** 统一 API 网关前置与响应治理钩子：注入链路追踪 ID、安全头与 API 防缓存策略，并记录响应状态码观测指标。 */
function installGatewayGovernanceHooks(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    if (!reply.hasHeader('x-request-id')) {
      reply.header('x-request-id', request.id);
    }
    if (!reply.hasHeader('x-content-type-options')) {
      reply.header('x-content-type-options', 'nosniff');
    }
    if (!reply.hasHeader('x-frame-options')) {
      reply.header('x-frame-options', 'SAMEORIGIN');
    }
    if (
      request.url.startsWith('/api/v1/') &&
      !reply.hasHeader('cache-control')
    ) {
      reply.header('cache-control', 'no-store');
    }
    return payload;
  });

  app.addHook('onResponse', async (_request, reply) => {
    recordHttpResponse(reply.statusCode);
  });
}

/** 统一后端 API 网关异常处理：拦截数据库类型/约束错误与解析边界异常，防止敏感信息泄露与非预期 50x。 */
function installGatewayErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const locale = resolveRequestLocale(request);
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code: unknown }).code)
        : '';
    if (
      code === 'FST_ERR_CTP_BODY_TOO_LARGE' ||
      code === 'FST_REQ_FILE_TOO_LARGE'
    ) {
      reply.code(413).send(
        buildApiErrorBody({
          code: 'PAYLOAD_TOO_LARGE',
          messageKey: 'api.common.payloadTooLarge',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    if (
      code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
      code === 'FST_FILES_LIMIT' ||
      code === 'FST_PARTS_LIMIT' ||
      code === 'FST_INVALID_MULTIPART_CONTENT_TYPE'
    ) {
      reply.code(400).send(
        buildApiErrorBody({
          code: 'VALIDATION_ERROR',
          messageKey: 'api.common.invalidPayload',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    if (isDatabaseErrorCode(error, '22P02') || isDatabaseErrorCode(error, '22003')) {
      reply.code(400).send(
        buildApiErrorBody({
          code: 'VALIDATION_ERROR',
          messageKey: 'api.common.invalidIdOrNumber',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    if (isDatabaseErrorCode(error, '23505')) {
      reply.code(409).send(
        buildApiErrorBody({
          code: 'CONFLICT',
          messageKey: 'api.common.conflict',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    if (isDatabaseErrorCode(error, '23503')) {
      reply.code(400).send(
        buildApiErrorBody({
          code: 'VALIDATION_ERROR',
          messageKey: 'api.common.invalidReference',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    const statusCode =
      error &&
      typeof error === 'object' &&
      'statusCode' in error &&
      typeof (error as { statusCode: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 500) {
      request.log.error({ err: error }, 'Unhandled gateway error');
      reply.code(500).send(
        buildApiErrorBody({
          code: 'INTERNAL_ERROR',
          messageKey: 'api.common.internalError',
          locale,
          requestId: request.id,
        }),
      );
      return;
    }
    reply.code(statusCode).send(
      buildApiErrorBody({
        code: 'REQUEST_ERROR',
        messageKey: 'api.common.requestRejected',
        locale,
        requestId: request.id,
      }),
    );
  });
}

/** 统一后端 API 网关：集中注册全系统接口域、安全响应头与清单治理。 */
export function registerApiGateway(
  app: FastifyInstance,
  options: ApiGatewayOptions = {},
): void {
  const isReady = options.isReady ?? (async () => true);

  installGatewayGovernanceHooks(app);
  installGatewayErrorHandler(app);

  if (options.database) {
    const appOrigin = requireTrustedAppOrigin(options.appOrigin);
    const publicBaseUrl = options.publicBaseUrl?.trim() || appOrigin;
    registerAuthRoutes(app, {
      appOrigin,
      cookieSecure: options.cookieSecure ?? false,
      database: options.database,
    });
    registerSettingsRoutes(app, options.database, appOrigin, {
      maxUploadBytes: options.maxUploadBytes,
      infraProviderName: options.infraProviderName,
      storageProviderName: options.storageProviderName,
      translationAdapter: options.translationAdapter,
      taskQueue: options.taskQueue,
      storage: options.storageAdapter,
      r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
      publicBaseUrl,
      cloudflarePurge: options.cloudflarePurge,
      feishuWebhookConfigured:
        options.feishuWebhookConfigured ?? Boolean(options.feishuWebhook?.webhookUrl),
      gdriveBackupConfigured:
        options.gdriveBackupConfigured ?? Boolean(options.gdriveBackup?.folderId),
    });
    registerFeishuWebhookRoutes(app, {
      appOrigin,
      database: options.database,
      feishuWebhook: options.feishuWebhook,
      storeName: options.storeName,
    });
    registerGdriveBackupRoutes(app, {
      appOrigin,
      database: options.database,
      gdriveBackup: options.gdriveBackup,
      storageDriver: options.storageDriver,
      feishuWebhook: options.feishuWebhook,
      storeName: options.storeName,
    });
    registerPrivacyRoutes(app, {
      appOrigin,
      database: options.database,
    });
    registerAlbumRoutes(app, options.database, appOrigin, {
      mediaRoot: options.mediaRoot,
      maxUploadBytes: options.maxUploadBytes,
      storage: options.storageAdapter,
      r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
      publicBaseUrl,
      cloudflarePurge: options.cloudflarePurge,
    });
    registerFolderRoutes(app, options.database, appOrigin, {
      storage: options.storageAdapter,
      r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
      publicBaseUrl,
      cloudflarePurge: options.cloudflarePurge,
    });
    registerShortLinkRoutes(app, {
      database: options.database,
      publicBaseUrl,
    });
    registerPushRoutes(app, {
      appOrigin,
      cookieSecure: options.cookieSecure ?? false,
      database: options.database,
      publicBaseUrl,
      webPushAdapter: options.webPushAdapter,
      pushEncryptionKey: options.pushEncryptionKey,
      vapidPublicKey: options.vapidPublicKey,
    });
    registerNewArrivalAdminRoutes(app, {
      appOrigin,
      database: options.database,
      publicBaseUrl,
      webPushAdapter: options.webPushAdapter,
      translationAdapter: options.translationAdapter,
      taskQueue: options.taskQueue,
    });
    registerPrivateAlbumShareRoutes(app, {
      appOrigin,
      cookieSecure: options.cookieSecure ?? false,
      database: options.database,
      publicBaseUrl,
      accessRateLimit: options.shareAccessRateLimit,
      rateLimitDiscriminatorHeader:
        options.shareAccessRateLimitDiscriminatorHeader,
    });
    if (options.mediaRoot) {
      registerPublicCloudRoutes(app, {
        database: options.database,
        mediaRoot: options.mediaRoot,
        storage: options.storageAdapter,
      });
    }
    if (options.mediaRoot && options.maxUploadBytes) {
      registerMediaRoutes(app, {
        database: options.database,
        appOrigin,
        maxUploadBytes: options.maxUploadBytes,
        mediaRoot: options.mediaRoot,
        storage: options.storageAdapter,
        taskQueue: options.taskQueue,
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        r2PresignedUrlTtlSeconds: options.r2PresignedUrlTtlSeconds,
        publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
        feishuWebhook: options.feishuWebhook,
        storeName: options.storeName,
      });
      registerStorageLifecycleRoutes(app, {
        database: options.database,
        appOrigin,
        mediaRoot: options.mediaRoot,
        maxUploadBytes: options.maxUploadBytes,
        storage: options.storageAdapter,
        taskQueue: options.taskQueue,
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
      });
    }

    // 管理员鉴权保护的运行时指标与云相册业务统计快照（严禁未鉴权公网暴露）
    app.get(apiPaths.admin.metrics, async (request, reply) => {
      const admin = await requireAdmin(request, reply, options.database!);
      if (!admin) return;
      const [
        [folderCountRow],
        [albumCountRow],
        [mediaCountRow],
        [activePushRow],
        taskRows,
      ] = await Promise.all([
        options.database!.select({ count: sql<number>`count(*)::int` }).from(folders),
        options.database!.select({ count: sql<number>`count(*)::int` }).from(albums),
        options.database!.select({ count: sql<number>`count(*)::int` }).from(media),
        options.database!
          .select({ count: sql<number>`count(*)::int` })
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.active, true)),
        options.database!
          .select({
            status: taskQueueTasks.status,
            count: sql<number>`count(*)::int`,
          })
          .from(taskQueueTasks)
          .groupBy(taskQueueTasks.status),
      ]);
      const tasksByStatus: Record<string, number> = {};
      for (const row of taskRows) {
        tasksByStatus[row.status] = Number(row.count ?? 0);
      }
      return {
        data: {
          generatedAt: new Date().toISOString(),
          runtime: {
            ...getRuntimeMetricsSnapshot(),
            uptimeSeconds: Math.round(process.uptime()),
            memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
          },
          business: {
            foldersTotal: Number(folderCountRow?.count ?? 0),
            albumsTotal: Number(albumCountRow?.count ?? 0),
            mediaTotal: Number(mediaCountRow?.count ?? 0),
            activePushSubscriptions: Number(activePushRow?.count ?? 0),
            tasksByStatus,
          },
        },
      };
    });
  }

  // 前端 ErrorBoundary 脱敏错误上报接口（纯内存摘要计数，不落库 PII）
  app.post(apiPaths.public.clientErrors, async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'public-client-errors', 20, 60_000)) {
      return;
    }
    const parsed = clientErrorReportSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.common.invalidPayload',
        requestId: request.id,
      });
    }
    recordClientError({
      scope: parsed.data.scope,
      message: parsed.data.message,
      pathname: parsed.data.pathname,
    });
    request.log.warn(
      {
        scope: parsed.data.scope,
        pathname: parsed.data.pathname,
        message: parsed.data.message,
        stackPreview: parsed.data.stack?.slice(0, 400),
      },
      'Captured client ErrorBoundary exception',
    );
    return reply.code(202).send({ data: { accepted: true } });
  });

  app.get(apiPaths.health.live, async (): Promise<HealthStatus> => ({
    status: 'ok',
  }));

  app.get(
    apiPaths.health.ready,
    async (_request, reply): Promise<HealthStatus> => {
      try {
        if (await isReady()) {
          return { status: 'ok' };
        }
      } catch (error) {
        app.log.warn({ error }, 'Readiness check failed');
      }

      reply.code(503);
      return { status: 'unavailable' };
    },
  );
}

/** 校验契约清单中是否已纳管指定 HTTP 路由（用于网关盘点与契约防漂移测试）。 */
export function hasGatewayManifestEntry(
  method: string,
  routePath: string,
): boolean {
  const normalizedMethod = method.toUpperCase();
  return API_MANIFEST.some(
    (entry) => entry.method === normalizedMethod && entry.path === routePath,
  );
}
