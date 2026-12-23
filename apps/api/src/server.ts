import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertProductionApiCredentials,
  isCloudflarePurgeConfigured,
  isFeishuWebhookConfigured,
  isGdriveBackupConfigured,
  parseEnvironment,
} from '@album-cloud/config';

import { buildApp } from './app.js';
import { createDatabaseConnection } from './infra/database.js';
import { createStorageAdapter } from './infra/storage.js';
import { PostgresTaskQueue } from './infra/task-queue.js';
import {
  createConfiguredTranslationAdapter,
  type TranslationAdapter,
} from './modules/content-translations.js';
import { createWebPushAdapter } from './infra/web-push.js';

/** 启动 API 主服务（生产模式下强校验管理员凭据、随机后台路径及非本地公网域名）。 */
export async function startApiServer(overrides?: {
  translationAdapter?: TranslationAdapter;
}): Promise<void> {
  const environment = parseEnvironment(process.env);
  if (environment.NODE_ENV === 'production') {
    assertProductionApiCredentials(process.env);
  }
  const database = createDatabaseConnection(environment.DATABASE_URL);
  const storageAdapter = createStorageAdapter({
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
  const taskQueue = new PostgresTaskQueue(database.db, {
    leaseMs: environment.TASK_LEASE_MS,
  });
  const translationAdapter =
    overrides?.translationAdapter ??
    createConfiguredTranslationAdapter(environment, { database: database.db });
  const webPushAdapter =
    environment.VAPID_PUBLIC_KEY &&
    environment.VAPID_PRIVATE_KEY &&
    environment.VAPID_SUBJECT
      ? createWebPushAdapter({
          publicKey: environment.VAPID_PUBLIC_KEY,
          privateKey: environment.VAPID_PRIVATE_KEY,
          subject: environment.VAPID_SUBJECT,
        })
      : undefined;
  const app = buildApp({
    appOrigin: environment.APP_ORIGIN,
    publicBaseUrl: environment.PUBLIC_BASE_URL,
    cookieSecure: environment.COOKIE_SECURE,
    database: database.db,
    isReady: database.isReady,
    logger: true,
    maxUploadBytes: environment.MAX_UPLOAD_BYTES,
    mediaRoot: environment.MEDIA_ROOT,
    storageAdapter,
    taskQueue,
    shareAccessRateLimit:
      environment.NODE_ENV === 'test'
        ? { max: 100, windowMs: 60_000 }
        : undefined,
    shareAccessRateLimitDiscriminatorHeader:
      environment.NODE_ENV === 'test' ? 'x-e2e-rate-limit-key' : undefined,
    translationAdapter,
    webPushAdapter,
    pushEncryptionKey: environment.PUSH_SUBSCRIPTION_ENCRYPTION_KEY,
    vapidPublicKey: environment.VAPID_PUBLIC_KEY,
    infraProviderName: environment.INFRA_PROVIDER_NAME,
    storageProviderName: environment.STORAGE_PROVIDER_NAME,
    storeName: environment.SITE_NAME,
    storageDriver: environment.STORAGE_DRIVER,
    gdriveBackupConfigured: isGdriveBackupConfigured(environment),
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
    feishuWebhookConfigured: isFeishuWebhookConfigured(environment),
    feishuWebhook: isFeishuWebhookConfigured(environment)
      ? {
          webhookUrl: environment.FEISHU_WEBHOOK_URL!,
          secret: environment.FEISHU_WEBHOOK_SECRET,
        }
      : undefined,
    r2PublicWorkerOrigin: environment.R2_PUBLIC_WORKER_ORIGIN,
    r2PresignedUrlTtlSeconds: environment.R2_PRESIGNED_URL_TTL_SECONDS,
    cloudflarePurge: isCloudflarePurgeConfigured(environment)
      ? {
          zoneId: environment.CLOUDFLARE_ZONE_ID!,
          purgeToken: environment.CLOUDFLARE_PURGE_TOKEN!,
        }
      : undefined,
    trustProxy:
      environment.NODE_ENV === 'production'
        ? (_address: string, hop: number) => hop === 0
        : false,
  });

  app.addHook('onClose', database.close);

  try {
    await app.listen({ host: environment.API_HOST, port: environment.API_PORT });
  } catch (error) {
    app.log.error(error);
    await app.close().catch(() => undefined);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  void startApiServer().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
