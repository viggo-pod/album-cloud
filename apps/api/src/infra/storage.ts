import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl as getS3SignedUrl } from '@aws-sdk/s3-request-presigner';

export interface StorageObjectStat {
  size: number;
  contentType?: string;
  etag?: string;
}

export interface StorageSignedUrlOptions {
  expiresInSeconds?: number;
  responseContentType?: string;
  responseContentDisposition?: string;
  responseCacheControl?: string;
}

export interface StorageAdapter {
  put(input: {
    key: string;
    body: NodeJS.ReadableStream;
    contentLength: number;
    contentType?: string;
  }): Promise<void>;
  openRead(key: string): Readable;
  openReadRange(key: string, start: number, end: number): Readable;
  stat(key: string): Promise<StorageObjectStat | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  deletePrefix(prefix: string): Promise<void>;
  copyObject?(
    sourceKey: string,
    destinationKey: string,
    contentType?: string,
  ): Promise<void>;
  getSignedUrl?(
    key: string,
    options?: StorageSignedUrlOptions,
  ): Promise<string>;
}

export interface S3StorageOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  client?: S3Client;
}

function assertStorageKey(key: string): void {
  if (
    !key ||
    key.startsWith('/') ||
    key.includes('\\') ||
    key
      .split('/')
      .some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error('Storage key escapes object namespace');
  }
}

function assertContentLength(contentLength: number): void {
  if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
    throw new Error('Storage content length must be a non-negative integer');
  }
}

function assertByteRange(start: number, end: number): void {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start
  ) {
    throw new Error('Storage read range must be valid non-negative integers');
  }
}

const PROTECTED_ROOT_PREFIXES = new Set([
  'media',
  'media/',
  'public',
  'public/',
  'public/media',
  'public/media/',
]);

function assertDeletablePrefix(prefix: string): void {
  assertStorageKey(prefix);
  if (PROTECTED_ROOT_PREFIXES.has(prefix)) {
    throw new Error('Storage prefix must identify a media object directory');
  }
}

function isS3NotFoundError(error: unknown): boolean {
  const status = (error as { $metadata?: { httpStatusCode?: number } })
    .$metadata?.httpStatusCode;
  const name = (error as { name?: string }).name;
  return status === 404 || name === 'NotFound' || name === 'NoSuchKey';
}

function encodeS3CopySource(bucket: string, key: string): string {
  return `${bucket}/${key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
}

function pipeS3BodyToStream(responseBody: unknown, output: PassThrough): void {
  void (async () => {
    const body = responseBody as {
      pipe?: (destination: PassThrough) => void;
      transformToByteArray?: () => Promise<Uint8Array>;
    };
    if (!body) throw new Error('S3 object response has no body');
    if (typeof body.pipe === 'function') {
      body.pipe(output);
      return;
    }
    if (typeof body.transformToByteArray === 'function') {
      output.end(await body.transformToByteArray());
      return;
    }
    throw new Error('S3 object response is not a readable stream');
  })().catch((error: unknown) => output.destroy(error as Error));
}

export class LocalStorageAdapter implements StorageAdapter {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private resolveKey(key: string): string {
    const path = resolve(this.root, key);
    if (path !== this.root && !path.startsWith(`${this.root}${sep}`)) {
      throw new Error('Storage key escapes media root');
    }
    return path;
  }

  async put(input: {
    key: string;
    body: NodeJS.ReadableStream;
    contentLength: number;
    contentType?: string;
  }): Promise<void> {
    assertStorageKey(input.key);
    assertContentLength(input.contentLength);
    const target = this.resolveKey(input.key);
    await mkdir(dirname(target), { recursive: true });
    const temporaryTarget = `${target}.${randomUUID()}.tmp`;
    try {
      await pipeline(
        input.body,
        createWriteStream(temporaryTarget, { flags: 'wx' }),
      );
      await rename(temporaryTarget, target);
    } catch (error) {
      await rm(temporaryTarget, { force: true });
      throw error;
    }
  }

  openRead(key: string): Readable {
    assertStorageKey(key);
    return createReadStream(this.resolveKey(key));
  }

  openReadRange(key: string, start: number, end: number): Readable {
    assertStorageKey(key);
    assertByteRange(start, end);
    return createReadStream(this.resolveKey(key), { start, end });
  }

  async stat(key: string): Promise<StorageObjectStat | null> {
    assertStorageKey(key);
    try {
      const info = await stat(this.resolveKey(key));
      if (!info.isFile()) return null;
      return { size: info.size };
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    await rm(this.resolveKey(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null;
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertDeletablePrefix(prefix);
    await rm(this.resolveKey(prefix), { force: true, recursive: true });
  }

  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    assertStorageKey(sourceKey);
    assertStorageKey(destinationKey);
    const source = this.resolveKey(sourceKey);
    const destination = this.resolveKey(destinationKey);
    await mkdir(dirname(destination), { recursive: true });
    const temporaryTarget = `${destination}.${randomUUID()}.tmp`;
    try {
      await copyFile(source, temporaryTarget);
      await rename(temporaryTarget, destination);
    } catch (error) {
      await rm(temporaryTarget, { force: true });
      throw error;
    }
  }
}

export class S3CompatibleStorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options: S3StorageOptions) {
    this.bucket = options.bucket;
    this.client =
      options.client ??
      new S3Client({
        region: options.region,
        endpoint: options.endpoint,
        forcePathStyle: options.forcePathStyle ?? Boolean(options.endpoint),
        requestChecksumCalculation: options.endpoint
          ? 'WHEN_REQUIRED'
          : undefined,
        responseChecksumValidation: options.endpoint
          ? 'WHEN_REQUIRED'
          : undefined,
        credentials: {
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
        },
      });
  }

  async put(input: {
    key: string;
    body: NodeJS.ReadableStream;
    contentLength: number;
    contentType?: string;
  }): Promise<void> {
    assertStorageKey(input.key);
    assertContentLength(input.contentLength);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        ContentLength: input.contentLength,
        Key: input.key,
        Body: input.body as never,
        ContentType: input.contentType,
      }),
    );
  }

  openRead(key: string): Readable {
    assertStorageKey(key);
    const output = new PassThrough();
    void this.client
      .send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      .then((response) => pipeS3BodyToStream(response.Body, output))
      .catch((error: unknown) => output.destroy(error as Error));
    return output;
  }

  openReadRange(key: string, start: number, end: number): Readable {
    assertStorageKey(key);
    assertByteRange(start, end);
    const output = new PassThrough();
    void this.client
      .send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: `bytes=${start}-${end}`,
        }),
      )
      .then((response) => pipeS3BodyToStream(response.Body, output))
      .catch((error: unknown) => output.destroy(error as Error));
    return output;
  }

  async stat(key: string): Promise<StorageObjectStat | null> {
    assertStorageKey(key);
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: Number(response.ContentLength ?? 0),
        contentType: response.ContentType,
        etag: response.ETag,
      };
    } catch (error) {
      if (isS3NotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null;
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertDeletablePrefix(prefix);
    let continuationToken: string | undefined;
    do {
      const result = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix.endsWith('/') ? prefix : `${prefix}/`,
          ContinuationToken: continuationToken,
        }),
      );
      const keys = (result.Contents ?? [])
        .map((entry) => entry.Key)
        .filter((key): key is string => Boolean(key));
      if (keys.length > 0) {
        const deletion = await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        if (deletion.Errors?.length) {
          throw new Error(
            `S3 prefix deletion failed for ${deletion.Errors.length} object(s)`,
          );
        }
      }
      continuationToken = result.IsTruncated
        ? result.NextContinuationToken
        : undefined;
    } while (continuationToken);
  }

  async copyObject(
    sourceKey: string,
    destinationKey: string,
    contentType?: string,
  ): Promise<void> {
    assertStorageKey(sourceKey);
    assertStorageKey(destinationKey);
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: encodeS3CopySource(this.bucket, sourceKey),
        Key: destinationKey,
        ...(contentType
          ? { ContentType: contentType, MetadataDirective: 'REPLACE' }
          : {}),
      }),
    );
  }

  async getSignedUrl(
    key: string,
    options: StorageSignedUrlOptions = {},
  ): Promise<string> {
    assertStorageKey(key);
    const requestedTtl = options.expiresInSeconds ?? 120;
    const expiresIn = Math.min(180, Math.max(60, Math.round(requestedTtl)));
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(options.responseContentType
        ? { ResponseContentType: options.responseContentType }
        : {}),
      ...(options.responseContentDisposition
        ? { ResponseContentDisposition: options.responseContentDisposition }
        : {}),
      ...(options.responseCacheControl
        ? { ResponseCacheControl: options.responseCacheControl }
        : {}),
    });
    return getS3SignedUrl(this.client, command, { expiresIn });
  }
}

export function createStorageAdapter(options: {
  driver: 'local' | 's3';
  mediaRoot: string;
  s3?: S3StorageOptions;
}): StorageAdapter {
  if (options.driver === 'local')
    return new LocalStorageAdapter(options.mediaRoot);
  if (!options.s3) throw new Error('S3 storage configuration is required');
  return new S3CompatibleStorageAdapter(options.s3);
}
