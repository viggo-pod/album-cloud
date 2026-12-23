import type { Database } from './database.js';
import type { StorageAdapter } from './storage.js';
import {
  revokePublicPrefixForDeletedMedia,
  type R2PublicEdgeConfig,
} from './r2-public-media.js';
import type { TaskRecord } from './task-queue.js';
import { runNewArrivalCampaignTask } from '../modules/new-arrivals.js';
import type { WebPushAdapter } from './web-push.js';
import { runVideoTranscodeTask } from '../modules/video-transcoding.js';
import { runAlbumExpirationTask } from '../modules/album-lifecycle.js';
import {
  runFeishuWebhookTask,
  type FeishuWebhookConfig,
} from '../modules/feishu-webhook.js';
import {
  runGdriveCloudBackupTask,
  type GdriveBackupConfig,
} from '../modules/gdrive-backup.js';
import {
  runLocalizedCopyTranslationTask,
  type TranslationAdapter,
} from '../modules/content-translations.js';

export interface TaskHandlerContext {
  database?: Database;
  task: TaskRecord;
  storage: StorageAdapter;
  assertLease: () => Promise<void>;
}

export type TaskHandler = (context: TaskHandlerContext) => Promise<void>;
export type TaskHandlerRegistry = ReadonlyMap<string, TaskHandler>;

export class TaskHandlerUnavailableError extends Error {
  readonly code = 'TASK_HANDLER_UNAVAILABLE';

  constructor(key: string) {
    super(`Task handler is unavailable for ${key}`);
    this.name = 'TaskHandlerUnavailableError';
  }
}

function taskOperation(task: TaskRecord): string {
  return typeof task.payload.task === 'string' ? task.payload.task : task.kind;
}

export function taskHandlerKey(task: TaskRecord): string {
  return `${task.kind}:${taskOperation(task)}`;
}

function assertMediaCleanupPrefix(prefix: string): void {
  if (
    !/^media\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      prefix,
    )
  ) {
    throw new Error('Storage cleanup prefix must identify one media object');
  }
}

function createStorageCleanupHandler(
  storage: StorageAdapter,
  edgeOptions?: R2PublicEdgeConfig,
): TaskHandler {
  return async ({ task, assertLease }) => {
    const prefix = task.payload.prefix;
    if (typeof prefix !== 'string') {
      throw new Error('Storage cleanup prefix is missing');
    }
    assertMediaCleanupPrefix(prefix);
    await assertLease();
    await storage.deletePrefix(prefix);
    await revokePublicPrefixForDeletedMedia({
      storage,
      storagePrefix: prefix,
      mediaId: prefix.slice('media/'.length),
      r2PublicWorkerOrigin: edgeOptions?.r2PublicWorkerOrigin,
      publicBaseUrl: edgeOptions?.publicBaseUrl,
      cloudflarePurge: edgeOptions?.cloudflarePurge,
    });
    await assertLease();
  };
}

export function createTaskHandlerRegistry(
  options: R2PublicEdgeConfig & {
    database?: Database;
    storage: StorageAdapter;
    translationAdapter?: TranslationAdapter;
    webPushAdapter?: WebPushAdapter;
    pushEncryptionKey?: string;
    storeName?: string;
    feishuWebhook?: FeishuWebhookConfig;
    gdriveBackup?: GdriveBackupConfig;
    storageDriver?: string;
  },
): TaskHandlerRegistry {
  const registry = new Map<string, TaskHandler>([
    [
      'upload:storage-cleanup',
      createStorageCleanupHandler(options.storage, {
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        publicBaseUrl: options.publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
      }),
    ],
  ]);
  registry.set('report:feishu-webhook', async ({ task, assertLease }) => {
    await runFeishuWebhookTask({
      task,
      config: options.feishuWebhook,
      assertLease,
    });
  });
  if (options.database) {
    registry.set('report:gdrive-cloud-backup', async ({ task, assertLease }) => {
      if (!options.database)
        throw new Error('Backup database is unavailable');
      await runGdriveCloudBackupTask({
        database: options.database,
        task,
        config: options.gdriveBackup,
        storageDriver: options.storageDriver,
        feishuWebhook: options.feishuWebhook,
        storeName: options.storeName,
        assertLease,
      });
    });
    registry.set('report:album-expiration', async ({ task, assertLease }) => {
      if (!options.database)
        throw new Error('Album expiration database is unavailable');
      await runAlbumExpirationTask({
        assertLease,
        database: options.database,
        task,
        storage: options.storage,
        r2PublicWorkerOrigin: options.r2PublicWorkerOrigin,
        publicBaseUrl: options.publicBaseUrl,
        cloudflarePurge: options.cloudflarePurge,
      });
    });
    registry.set(
      'report:new-arrival-campaign',
      async ({ task, assertLease }) => {
        if (!options.database)
          throw new Error('Notification database is unavailable');
        if (!options.publicBaseUrl)
          throw new Error('Public base URL is unavailable for notifications');
        await runNewArrivalCampaignTask({
          assertLease,
          database: options.database,
          encryptionKey: options.pushEncryptionKey,
          publicBaseUrl: options.publicBaseUrl,
          pushAdapter: options.webPushAdapter,
          task,
          feishuWebhook: options.feishuWebhook,
          storeName: options.storeName,
        });
      },
    );
    if (options.translationAdapter) {
      registry.set(
        'translation:localized-copy',
        async ({ task, assertLease, database }) => {
          if (!database) throw new Error('Translation database is unavailable');
          await runLocalizedCopyTranslationTask({
            adapter: options.translationAdapter!,
            assertLease,
            database,
            task,
          });
        },
      );
    }
    registry.set('transcode:video', async ({ task, assertLease, database }) => {
      if (!database)
        throw new Error('Video processing database is unavailable');
      await runVideoTranscodeTask({
        assertLease,
        database,
        storage: options.storage,
        task,
      });
    });
  }
  return registry;
}

export function resolveTaskHandler(
  task: TaskRecord,
  registry: TaskHandlerRegistry,
): TaskHandler {
  const handler = registry.get(taskHandlerKey(task));
  if (!handler) throw new TaskHandlerUnavailableError(taskHandlerKey(task));
  return handler;
}
