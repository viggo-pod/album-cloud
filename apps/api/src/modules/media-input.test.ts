import { Writable, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { describe, expect, it } from 'vitest';

import {
  createByteLimitTransform,
  detectSignature,
  enqueueVideoTranscodeTask,
  extensionFor,
} from './media.js';
import {
  resolveLimitForMediaExtension,
  UploadSizeExceededError,
} from './storage-lifecycle.js';

describe('media input validation', () => {
  it('requires an allowed extension and matching file signature', () => {
    expect(extensionFor('photo.JPG')).toBe('.jpg');
    expect(extensionFor('photo.exe')).toBeNull();
    expect(
      detectSignature(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBe('image/png');
    expect(detectSignature(new Uint8Array([0x89, 0x50, 0x4e]))).toBeNull();
  });

  it('resolves per-extension upload limits and aborts oversized streams early', async () => {
    const limits = {
      maxImageBytes: 1024,
      maxVideoBytes: 4096,
      maxUploadBytes: 4096,
    };
    expect(resolveLimitForMediaExtension(limits, '.png')).toBe(1024);
    expect(resolveLimitForMediaExtension(limits, '.mp4')).toBe(4096);

    const writtenWithinLimit: Buffer[] = [];
    await pipeline(
      Readable.from([Buffer.alloc(512, 1), Buffer.alloc(512, 2)]),
      createByteLimitTransform(1024),
      new Writable({
        write(chunk, _enc, cb) {
          writtenWithinLimit.push(Buffer.from(chunk));
          cb();
        },
      }),
    );
    expect(Buffer.concat(writtenWithinLimit).byteLength).toBe(1024);

    let downstreamBytes = 0;
    await expect(
      pipeline(
        Readable.from([Buffer.alloc(600, 1), Buffer.alloc(600, 2)]),
        createByteLimitTransform(1024),
        new Writable({
          write(chunk, _enc, cb) {
            downstreamBytes += chunk.byteLength;
            cb();
          },
        }),
      ),
    ).rejects.toBeInstanceOf(UploadSizeExceededError);
    expect(downstreamBytes).toBeLessThanOrEqual(600);
  });

  it('enqueues transcoding cleanly on success and marks failed when queue is unavailable', async () => {
    const baseRecord = {
      id: '11111111-1111-4111-8111-111111111111',
      organizationId: '22222222-2222-4222-8222-222222222222',
      processingStatus: 'pending',
    } as Parameters<typeof enqueueVideoTranscodeTask>[0]['mediaRecord'];
    const enqueued: unknown[] = [];
    const okResult = await enqueueVideoTranscodeTask({
      database: {} as Parameters<typeof enqueueVideoTranscodeTask>[0]['database'],
      taskQueue: {
        enqueue: async (job: unknown) => {
          enqueued.push(job);
          return job;
        },
      } as unknown as Parameters<typeof enqueueVideoTranscodeTask>[0]['taskQueue'],
      organizationId: baseRecord.organizationId,
      mediaRecord: baseRecord,
      idempotencyKey: `video-transcode:${baseRecord.id}:media/new`,
    });
    expect(okResult.processingStatus).toBe('pending');
    expect(enqueued).toEqual([
      {
        idempotencyKey: `video-transcode:${baseRecord.id}:media/new`,
        kind: 'transcode',
        organizationId: baseRecord.organizationId,
        payload: { mediaId: baseRecord.id, task: 'video' },
      },
    ]);

    const updates: unknown[] = [];
    const fakeDb = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updates.push(values);
          return {
            where: () => ({
              returning: async () => [{ ...baseRecord, ...values }],
            }),
          };
        },
      }),
    };
    const failedResult = await enqueueVideoTranscodeTask({
      database: fakeDb as unknown as Parameters<typeof enqueueVideoTranscodeTask>[0]['database'],
      taskQueue: undefined,
      organizationId: baseRecord.organizationId,
      mediaRecord: baseRecord,
      idempotencyKey: `video-transcode:${baseRecord.id}:media/new`,
    });
    expect(failedResult.processingStatus).toBe('failed');
    expect(updates[0]).toMatchObject({
      processingStatus: 'failed',
      processingError: 'Video processing queue is unavailable',
    });
  });
});
