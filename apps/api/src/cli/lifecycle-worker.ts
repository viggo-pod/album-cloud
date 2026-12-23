import 'dotenv/config';

import {
  isCloudflarePurgeConfigured,
  isFeishuWebhookConfigured,
  parseEnvironment,
} from '@album-cloud/config';

import { createDatabaseConnection } from '../infra/database.js';
import { createStorageAdapter } from '../infra/storage.js';
import { PostgresTaskQueue } from '../infra/task-queue.js';
import { runLifecycleJob } from '../modules/storage-lifecycle.js';
import { sendFeishuWebhookMessage } from '../modules/feishu-webhook.js';

function readArgument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.env.LIFECYCLE_ENABLED !== '1') {
  throw new Error(
    'Usage: LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js <--dry-run|--execute> (requires DATABASE_URL and runtime env vars; see README.md)',
  );
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is required. Fill in DATABASE_URL in .env (see .env.example / README.md).',
  );
}

const execute = process.argv.includes('--execute');
const dryRun = process.argv.includes('--dry-run');
if (execute === dryRun) {
  throw new Error(
    'Usage: LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js <--dry-run|--execute>',
  );
}

const nowInput = readArgument('--now');
const now = nowInput ? new Date(nowInput) : undefined;
if (now && Number.isNaN(now.getTime())) throw new Error('--now must be ISO');

const database = createDatabaseConnection(databaseUrl);
const environment = parseEnvironment(process.env);
const storageDriver = environment.STORAGE_DRIVER;
const storageAdapter = createStorageAdapter({
  driver: storageDriver,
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
const taskQueue = new PostgresTaskQueue(database.db);
try {
  const result = await runLifecycleJob(database.db, {
    storage: storageAdapter,
    taskQueue,
    mediaRoot: environment.MEDIA_ROOT,
    now,
    execute,
    r2PublicWorkerOrigin: environment.R2_PUBLIC_WORKER_ORIGIN,
    publicBaseUrl: environment.PUBLIC_BASE_URL,
    feishuWebhook: isFeishuWebhookConfigured(environment)
      ? {
          webhookUrl: environment.FEISHU_WEBHOOK_URL!,
          secret: environment.FEISHU_WEBHOOK_SECRET,
        }
      : undefined,
    storeName: environment.SITE_NAME,
    cloudflarePurge: isCloudflarePurgeConfigured(environment)
      ? {
          zoneId: environment.CLOUDFLARE_ZONE_ID!,
          purgeToken: environment.CLOUDFLARE_PURGE_TOKEN!,
        }
      : undefined,
  });
  console.log(JSON.stringify({ execute, ...result }));
} catch (error) {
  if (isFeishuWebhookConfigured(environment)) {
    const storeLabel = environment.SITE_NAME?.trim() || 'Album Cloud';
    const message = error instanceof Error ? error.message : String(error);
    await sendFeishuWebhookMessage(
      {
        webhookUrl: environment.FEISHU_WEBHOOK_URL!,
        secret: environment.FEISHU_WEBHOOK_SECRET,
      },
      `[${storeLabel}] 生命周期清理任务执行失败: ${message}`,
    ).catch(() => undefined);
  }
  throw error;
} finally {
  await database.close();
}
