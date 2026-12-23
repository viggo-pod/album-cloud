import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';

import { LocalStorageAdapter, S3CompatibleStorageAdapter } from './storage.js';

async function readStreamText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('LocalStorageAdapter', () => {
  it('rejects keys that escape the media root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-storage-test-'));
    try {
      const storage = new LocalStorageAdapter(root);
      expect(() => storage.openRead('../outside')).toThrow(
        'Storage key escapes object namespace',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects root-level media prefix deletion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-storage-test-'));
    try {
      const storage = new LocalStorageAdapter(root);
      await expect(storage.deletePrefix('.')).rejects.toThrow(
        'Storage key escapes object namespace',
      );
      await expect(storage.deletePrefix('media')).rejects.toThrow(
        'Storage prefix must identify a media object directory',
      );
      await expect(storage.deletePrefix('public')).rejects.toThrow(
        'Storage prefix must identify a media object directory',
      );
      await expect(storage.deletePrefix('public/media')).rejects.toThrow(
        'Storage prefix must identify a media object directory',
      );
      await expect(storage.delete('media/../tasks.json')).rejects.toThrow(
        'Storage key escapes object namespace',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('removes partial local writes after a stream failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-storage-test-'));
    try {
      const storage = new LocalStorageAdapter(root);
      const failing = new Readable({
        read() {
          this.push('partial');
          this.destroy(new Error('stream failed'));
        },
      });
      await expect(
        storage.put({
          key: 'media/object/original.jpg',
          body: failing,
          contentLength: 7,
        }),
      ).rejects.toThrow('stream failed');
      await expect(storage.exists('media/object/original.jpg')).resolves.toBe(
        false,
      );
      await expect(
        storage.put({
          key: 'media/object/original.jpg',
          body: Readable.from(['complete']),
          contentLength: 8,
        }),
      ).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes S3 objects with content type and deletes a prefix in pages', async () => {
    const commands: Array<{ name: string; input: Record<string, unknown> }> =
      [];
    let listed = false;
    const client = {
      send: async (command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) => {
        commands.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === 'ListObjectsV2Command' && !listed) {
          listed = true;
          return {
            Contents: [{ Key: 'albums/one/original.jpg' }],
            IsTruncated: false,
          };
        }
        return {};
      },
    } as unknown as S3Client;
    const storage = new S3CompatibleStorageAdapter({
      accessKeyId: 'test',
      bucket: 'album',
      client,
      region: 'us-east-1',
      secretAccessKey: 'secret',
    });

    await storage.put({
      body: Readable.from(['image']),
      contentType: 'image/jpeg',
      contentLength: 5,
      key: 'albums/one/original.jpg',
    });
    await storage.deletePrefix('albums/one');

    expect(commands[0]).toMatchObject({
      name: 'PutObjectCommand',
      input: {
        Bucket: 'album',
        ContentLength: 5,
        ContentType: 'image/jpeg',
        Key: 'albums/one/original.jpg',
      },
    });
    expect(commands.map(({ name }) => name)).toEqual([
      'PutObjectCommand',
      'ListObjectsV2Command',
      'DeleteObjectsCommand',
    ]);
  });

  it('maps an S3 not-found head response to false', async () => {
    const client = {
      send: async () => {
        const error = new Error('missing') as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        error.name = 'NotFound';
        error.$metadata = { httpStatusCode: 404 };
        throw error;
      },
    } as unknown as S3Client;
    const storage = new S3CompatibleStorageAdapter({
      accessKeyId: 'test',
      bucket: 'album',
      client,
      region: 'us-east-1',
      secretAccessKey: 'secret',
    });

    await expect(storage.exists('missing.jpg')).resolves.toBe(false);
  });

  it('surfaces per-object S3 delete errors', async () => {
    const client = {
      send: async (command: { constructor: { name: string } }) => {
        if (command.constructor.name === 'ListObjectsV2Command') {
          return {
            Contents: [{ Key: 'albums/one/original.jpg' }],
            IsTruncated: false,
          };
        }
        return {
          Errors: [{ Key: 'albums/one/original.jpg', Code: 'AccessDenied' }],
        };
      },
    } as unknown as S3Client;
    const storage = new S3CompatibleStorageAdapter({
      accessKeyId: 'test',
      bucket: 'album',
      client,
      region: 'us-east-1',
      secretAccessKey: 'secret',
    });

    await expect(storage.deletePrefix('albums/one')).rejects.toThrow(
      'S3 prefix deletion failed',
    );
  });

  it('supports stat, exact byte range reading, and atomic copyObject on LocalStorageAdapter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'album-storage-range-'));
    try {
      const storage = new LocalStorageAdapter(root);
      await storage.put({
        key: 'media/obj-1/medium.webp',
        body: Readable.from(['0123456789']),
        contentLength: 10,
      });
      await expect(storage.stat('media/obj-1/medium.webp')).resolves.toEqual({
        size: 10,
      });
      await expect(storage.stat('media/obj-1/missing.webp')).resolves.toBeNull();
      await expect(
        readStreamText(storage.openReadRange('media/obj-1/medium.webp', 2, 5)),
      ).resolves.toBe('2345');
      expect(() =>
        storage.openReadRange('media/obj-1/medium.webp', 5, 2),
      ).toThrow('Storage read range must be valid non-negative integers');

      await storage.copyObject(
        'media/obj-1/medium.webp',
        'public/media/obj-1/medium.webp',
      );
      const copied = await readFile(
        join(root, 'public/media/obj-1/medium.webp'),
        'utf8',
      );
      expect(copied).toBe('0123456789');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('supports stat, Range header, CopyObject, and clamped Presigned URLs on S3CompatibleStorageAdapter', async () => {
    const commands: Array<{ name: string; input: Record<string, unknown> }> =
      [];
    const client = {
      config: {
        region: async () => 'auto',
        credentials: async () => ({
          accessKeyId: 'ak_test',
          secretAccessKey: 'sk_test',
        }),
        endpoint: async () => ({
          protocol: 'https:',
          hostname: 'acct.r2.cloudflarestorage.com',
          path: '/',
        }),
      },
      send: async (command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) => {
        commands.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === 'HeadObjectCommand') {
          return {
            ContentLength: 2048,
            ContentType: 'video/mp4',
            ETag: '"etag-1"',
          };
        }
        if (command.constructor.name === 'GetObjectCommand') {
          return {
            Body: Readable.from(['slice']),
          };
        }
        return {};
      },
    } as unknown as S3Client;

    const storage = new S3CompatibleStorageAdapter({
      accessKeyId: 'ak_test',
      bucket: 'album-private',
      client,
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
      secretAccessKey: 'sk_test',
    });

    await expect(storage.stat('media/vid-1/video.mp4')).resolves.toEqual({
      size: 2048,
      contentType: 'video/mp4',
      etag: '"etag-1"',
    });

    await expect(
      readStreamText(storage.openReadRange('media/vid-1/video.mp4', 100, 199)),
    ).resolves.toBe('slice');

    await storage.copyObject(
      'media/vid-1/video.mp4',
      'public/media/vid-1/video.mp4',
      'video/mp4',
    );

    expect(commands[1]).toMatchObject({
      name: 'GetObjectCommand',
      input: {
        Bucket: 'album-private',
        Key: 'media/vid-1/video.mp4',
        Range: 'bytes=100-199',
      },
    });
    expect(commands[2]).toMatchObject({
      name: 'CopyObjectCommand',
      input: {
        Bucket: 'album-private',
        CopySource: 'album-private/media/vid-1/video.mp4',
        Key: 'public/media/vid-1/video.mp4',
        ContentType: 'video/mp4',
        MetadataDirective: 'REPLACE',
      },
    });

    // 真实 S3Client 生成有效 SigV4 Presigned URL 且将 TTL 限制在 [60, 180] 秒内
    const signingStorage = new S3CompatibleStorageAdapter({
      accessKeyId: 'ak_test',
      bucket: 'album-private',
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
      secretAccessKey: 'sk_test',
    });
    const signedLow = await signingStorage.getSignedUrl(
      'media/vid-1/original.mp4',
      {
        expiresInSeconds: 10,
        responseContentType: 'video/mp4',
        responseCacheControl: 'private, no-store',
      },
    );
    const parsedLow = new URL(signedLow);
    expect(parsedLow.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(parsedLow.searchParams.get('X-Amz-Signature')).toBeTruthy();

    const signedHigh = await signingStorage.getSignedUrl(
      'media/vid-1/original.mp4',
      { expiresInSeconds: 600 },
    );
    expect(new URL(signedHigh).searchParams.get('X-Amz-Expires')).toBe('180');
  });
});
