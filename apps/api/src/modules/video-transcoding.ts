import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';

import { and, eq, sql } from 'drizzle-orm';

import { media, organizations } from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { transcodeVideo } from '../infra/video-processing.js';
import type { StorageAdapter } from '../infra/storage.js';
import type { TaskRecord } from '../infra/task-queue.js';
import {
  ensureOrganizationEntitlement,
  ensureStorageUsage,
} from './storage-lifecycle.js';

export async function runVideoTranscodeTask(input: {
  database: Database;
  storage: StorageAdapter;
  task: TaskRecord;
  assertLease: () => Promise<void>;
}): Promise<void> {
  const mediaId = input.task.payload.mediaId;
  if (
    typeof mediaId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      mediaId,
    )
  ) {
    throw new Error('Video transcode task has an invalid media identifier');
  }
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), 'album-cloud-video-'),
  );
  const inputPath = join(temporaryDirectory, 'source.mp4');
  const outputDirectory = join(temporaryDirectory, 'output');
  let videoKey = '';
  let posterKey = '';
  let failedMediaId = mediaId;
  let committed = false;
  let skipped = false;
  try {
    const [loaded] = await input.database
      .select()
      .from(media)
      .where(
        and(
          eq(media.id, mediaId),
          eq(media.organizationId, input.task.organizationId),
          eq(media.kind, 'video'),
          eq(media.processingStatus, 'pending'),
          sql`${media.deletedAt} is null`,
        ),
      )
      .limit(1);
    if (!loaded) return;
    const record = loaded;
    failedMediaId = record.id;
    const prefix = record.storageKey.slice(0, record.storageKey.lastIndexOf('/'));
    videoKey = `${prefix}/video.mp4`;
    posterKey = `${prefix}/poster.webp`;
    await pipeline(
      input.storage.openRead(record.storageKey),
      createWriteStream(inputPath),
    );
    const outputs = await transcodeVideo(inputPath, outputDirectory);
    const [videoStat, posterStat] = await Promise.all([
      stat(outputs.videoPath),
      stat(outputs.posterPath),
    ]);
    await input.assertLease();
    await input.storage.put({
      key: videoKey,
      body: createReadStream(outputs.videoPath),
      contentLength: videoStat.size,
      contentType: 'video/mp4',
    });
    await input.storage.put({
      key: posterKey,
      body: createReadStream(outputs.posterPath),
      contentLength: posterStat.size,
      contentType: 'image/webp',
    });
    await input.assertLease();
    await input.database.transaction(async (transaction) => {
      await ensureStorageUsage(transaction, record.organizationId);
      await transaction.execute(
        sql`select id from organizations where id = ${record.organizationId} for update`,
      );
      const [current] = await transaction
        .select()
        .from(media)
        .where(
          and(
            eq(media.id, record.id),
            eq(media.organizationId, record.organizationId),
            eq(media.processingStatus, 'pending'),
            sql`${media.deletedAt} is null`,
          ),
        )
        .for('update')
        .limit(1);
      if (!current) {
        skipped = true;
        return;
      }
      const usage = await ensureStorageUsage(transaction, record.organizationId);
      const entitlement = await ensureOrganizationEntitlement(
        transaction,
        record.organizationId,
      );
      const additionalBytes = videoStat.size + posterStat.size;
      // singleFileMaxBytes 仅限制单次上传源文件体积；转码派生产物使用 maxVideoBytes 与组织总配额校验
      if (
        videoStat.size > entitlement.maxVideoBytes ||
        current.byteSize + additionalBytes > entitlement.maxVideoBytes
      ) {
        throw new Error('Video output exceeds the video size limit');
      }
      if (
        usage.usedBytes + usage.reservedBytes + additionalBytes >
        entitlement.storageQuotaBytes
      ) {
        throw new Error('Video output exceeds the organization storage quota');
      }
      const [ready] = await transaction
        .update(media)
        .set({
          byteSize: current.byteSize + additionalBytes,
          processingError: null,
          processingStatus: 'ready',
        })
        .where(eq(media.id, current.id))
        .returning({ id: media.id });
      if (!ready) throw new Error('Video processing state changed');
      await transaction
        .update(organizations)
        .set({
          usedBytes: sql`${organizations.usedBytes} + ${additionalBytes}`,
          updatedAt: new Date(),
        })
        .where(eq(organizations.id, record.organizationId));
      committed = true;
    });
    if (skipped) {
      await Promise.all([
        input.storage.delete(videoKey),
        input.storage.delete(posterKey),
      ]);
      return;
    }
    await input.assertLease();
  } catch (error) {
    if (!committed && videoKey && posterKey) {
      await Promise.all([
        input.storage.delete(videoKey).catch(() => undefined),
        input.storage.delete(posterKey).catch(() => undefined),
      ]);
    }
    if (!committed && input.task.attempts >= input.task.maxAttempts) {
      await input.database
        .update(media)
        .set({
          processingError:
            error instanceof Error ? error.message.slice(0, 500) : 'Video processing failed',
          processingStatus: 'failed',
        })
        .where(
          and(
            eq(media.id, failedMediaId),
            eq(media.organizationId, input.task.organizationId),
            eq(media.processingStatus, 'pending'),
          ),
        )
        .catch(() => undefined);
    }
    throw error;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
