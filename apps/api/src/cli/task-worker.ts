import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isCloudflarePurgeConfigured,
  isFeishuWebhookConfigured,
  isGdriveBackupConfigured,
  parseEnvironment,
} from '@album-cloud/config';

import { createDatabaseConnection } from '../infra/database.js';
import type { Database } from '../infra/database.js';
import { createStorageAdapter } from '../infra/storage.js';
import {
  createTaskHandlerRegistry,
  resolveTaskHandler,
  type TaskHandlerRegistry,
} from '../infra/task-handlers.js';
import type { StorageAdapter } from '../infra/storage.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { PostgresTaskQueue } from '../infra/task-queue.js';
import { createConfiguredTranslationAdapter } from '../modules/content-translations.js';
import type { TranslationAdapter } from '../modules/content-translations.js';
import {
  createWebPushAdapter,
  type WebPushAdapter,
} from '../infra/web-push.js';

export interface TaskWorkerOptions {
  database?: Database;
  queue: TaskQueue;
  storage: StorageAdapter;
  translationAdapter?: TranslationAdapter;
  webPushAdapter?: WebPushAdapter;
  pushEncryptionKey?: string;
  publicBaseUrl?: string;
  workerId: string;
  handlers?: TaskHandlerRegistry;
  heartbeatMs?: number;
}

export async function runTaskOnce(
  options: TaskWorkerOptions,
): Promise<boolean> {
  const task = await options.queue.claim(options.workerId);
  if (!task) return false;
  const leaseToken = task.leaseToken;
  if (!leaseToken) throw new Error('Task lease token is missing');
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void options.queue
      .renew(task.id, options.workerId, leaseToken)
      .catch(() => {
        leaseLost = true;
      });
  }, options.heartbeatMs ?? 10_000);
  heartbeat.unref?.();
  const assertLease = async (): Promise<void> => {
    if (leaseLost) throw new Error('Task lease was lost');
    await options.queue.renew(task.id, options.workerId, leaseToken);
  };
  try {
    const handler = resolveTaskHandler(
      task,
      options.handlers ??
        createTaskHandlerRegistry({
          database: options.database,
          storage: options.storage,
          translationAdapter: options.translationAdapter,
          webPushAdapter: options.webPushAdapter,
          pushEncryptionKey: options.pushEncryptionKey,
          publicBaseUrl: options.publicBaseUrl,
        }),
    );
    await handler({
      assertLease,
      database: options.database,
      storage: options.storage,
      task,
    });
    if (leaseLost) throw new Error('Task lease was lost before completion');
    await options.queue.succeed(task.id, options.workerId, leaseToken);
  } catch (error) {
    await options.queue
      .fail(
        task.id,
        options.workerId,
        leaseToken,
        error instanceof Error ? error.message : 'Task failed',
      )
      .catch(() => undefined);
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}

/** 启动后台持久任务消费 Worker（可注入测试适配器，生产构建默认不携带任何 E2E 假桩）。 */
export async function startTaskWorker(overrides?: {
  translationAdapter?: TranslationAdapter;
  webPushAdapter?: WebPushAdapter;
}): Promise<void> {
  await import('dotenv/config');
  const environment = parseEnvironment(process.env);
  const database = createDatabaseConnection(environment.DATABASE_URL);
  const storage = createStorageAdapter({
    driver: environment.STORAGE_DRIVER,
    mediaRoot: environment.MEDIA_ROOT,
    s3:
      environment.S3_BUCKET &&
      environment.S3_ACCESS_KEY_ID &&
      environment.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: environment.S3_ACCESS_KEY_ID,
            bucket: environment.S3_BUCKET,
            endpoint: environment.S3_ENDPOINT,
            forcePathStyle: environment.S3_FORCE_PATH_STYLE,
            region: environment.S3_REGION,
            secretAccessKey: environment.S3_SECRET_ACCESS_KEY,
          }
        : undefined,
  });
  const worker: TaskWorkerOptions = {
    database: database.db,
    handlers: createTaskHandlerRegistry({
      database: database.db,
      storage,
      translationAdapter:
        overrides?.translationAdapter ??
        createConfiguredTranslationAdapter(environment, {
          database: database.db,
        }),
      webPushAdapter:
        overrides?.webPushAdapter ??
        (environment.VAPID_PUBLIC_KEY &&
        environment.VAPID_PRIVATE_KEY &&
        environment.VAPID_SUBJECT
          ? createWebPushAdapter({
              publicKey: environment.VAPID_PUBLIC_KEY,
              privateKey: environment.VAPID_PRIVATE_KEY,
              subject: environment.VAPID_SUBJECT,
            })
          : undefined),
      pushEncryptionKey: environment.PUSH_SUBSCRIPTION_ENCRYPTION_KEY,
      publicBaseUrl: environment.PUBLIC_BASE_URL,
      storeName: environment.SITE_NAME,
      storageDriver: environment.STORAGE_DRIVER,
      gdriveBackup: isGdriveBackupConfigured(environment)
        ? {
            folderId: environment.GDRIVE_FOLDER_ID!,
            serviceAccountJsonBase64:
              environment.GDRIVE_SERVICE_ACCOUNT_JSON_BASE64,
            serviceAccountKeyFile: environment.GDRIVE_SERVICE_ACCOUNT_KEY_FILE,
            oauthClientId: environment.GDRIVE_OAUTH_CLIENT_ID,
            oauthClientSecret: environment.GDRIVE_OAUTH_CLIENT_SECRET,
            oauthRefreshToken: environment.GDRIVE_OAUTH_REFRESH_TOKEN,
          }
        : undefined,
      feishuWebhook: isFeishuWebhookConfigured(environment)
        ? {
            webhookUrl: environment.FEISHU_WEBHOOK_URL!,
            secret: environment.FEISHU_WEBHOOK_SECRET,
          }
        : undefined,
      r2PublicWorkerOrigin: environment.R2_PUBLIC_WORKER_ORIGIN,
      cloudflarePurge: isCloudflarePurgeConfigured(environment)
        ? {
            zoneId: environment.CLOUDFLARE_ZONE_ID!,
            purgeToken: environment.CLOUDFLARE_PURGE_TOKEN!,
          }
        : undefined,
    }),
    queue: new PostgresTaskQueue(database.db, {
      leaseMs: environment.TASK_LEASE_MS,
    }),
    storage,
    heartbeatMs: Math.max(1, Math.floor(environment.TASK_LEASE_MS / 3)),
    workerId:
      process.env.TASK_WORKER_ID ??
      `worker-${hostname()}-${process.pid}-${randomUUID()}`,
  };
  while (true) {
    if (!(await runTaskOnce(worker)))
      await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  void startTaskWorker().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
