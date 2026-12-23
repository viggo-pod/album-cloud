import { createHash } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { apiIdempotencyRecords } from '../db/schema.js';
import { sendLocalizedError } from '../i18n/index.js';
import type { Database } from './database.js';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9:._-]{8,128}$/;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1_000;

interface CachedIdempotencyRecord {
  requestHash: string;
  statusCode: number;
  responseBody: unknown;
  expiresAtMs: number;
}

const memoryFallbackStore = new Map<string, CachedIdempotencyRecord>();

function normalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForHash(item));
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = normalizeForHash(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function hashIdempotentPayload(payload: unknown): string {
  const canonical = JSON.stringify(normalizeForHash(payload ?? null));
  return createHash('sha256').update(canonical).digest('hex');
}

export type ParsedIdempotencyHeader =
  | { status: 'absent' }
  | { status: 'invalid' }
  | { status: 'valid'; key: string };

/** 解析 X-Idempotency-Key / Idempotency-Key 请求头，兼容缺省不传或严格校验格式。 */
export function parseIdempotencyKeyHeader(
  request: FastifyRequest,
): ParsedIdempotencyHeader {
  const raw =
    request.headers['x-idempotency-key'] ?? request.headers['idempotency-key'];
  if (raw === undefined) {
    return { status: 'absent' };
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return { status: 'invalid' };
  }
  return { status: 'valid', key: trimmed };
}

export interface IdempotentActionResult<TBody = unknown> {
  statusCode: number;
  body: TBody;
}

async function readIdempotencyRecord(
  database: Database | undefined,
  scope: string,
  idempotencyKey: string,
): Promise<CachedIdempotencyRecord | null> {
  const now = new Date();
  if (!database) {
    const key = `${scope}:${idempotencyKey}`;
    const entry = memoryFallbackStore.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= now.getTime()) {
      memoryFallbackStore.delete(key);
      return null;
    }
    return entry;
  }
  const [row] = await database
    .select({
      requestHash: apiIdempotencyRecords.requestHash,
      statusCode: apiIdempotencyRecords.statusCode,
      responseBody: apiIdempotencyRecords.responseBody,
      expiresAt: apiIdempotencyRecords.expiresAt,
    })
    .from(apiIdempotencyRecords)
    .where(
      and(
        eq(apiIdempotencyRecords.scope, scope),
        eq(apiIdempotencyRecords.idempotencyKey, idempotencyKey),
        gt(apiIdempotencyRecords.expiresAt, now),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    requestHash: row.requestHash,
    statusCode: row.statusCode,
    responseBody: row.responseBody,
    expiresAtMs: row.expiresAt.getTime(),
  };
}

async function saveIdempotencyRecord(
  database: Database | undefined,
  scope: string,
  idempotencyKey: string,
  record: CachedIdempotencyRecord,
): Promise<void> {
  if (!database) {
    memoryFallbackStore.set(`${scope}:${idempotencyKey}`, record);
    return;
  }
  await database
    .insert(apiIdempotencyRecords)
    .values({
      scope,
      idempotencyKey,
      requestHash: record.requestHash,
      statusCode: record.statusCode,
      responseBody: record.responseBody,
      expiresAt: new Date(record.expiresAtMs),
    })
    .onConflictDoUpdate({
      target: [apiIdempotencyRecords.scope, apiIdempotencyRecords.idempotencyKey],
      set: {
        requestHash: record.requestHash,
        statusCode: record.statusCode,
        responseBody: record.responseBody,
        expiresAt: new Date(record.expiresAtMs),
      },
      // 仅当原记录已过期时才覆盖，未过期并发写入保持首次结果一致
      setWhere: lt(apiIdempotencyRecords.expiresAt, new Date()),
    });
}

/** 统一包装写接口幂等执行：命中未过期相同摘要重放原响应，不同摘要返 409。 */
export async function executeIdempotentMutation<TBody>(options: {
  database?: Database;
  request: FastifyRequest;
  reply: FastifyReply;
  scope: string;
  payload: unknown;
  ttlMs?: number;
  run: () => Promise<IdempotentActionResult<TBody> | null>;
}): Promise<void> {
  const header = parseIdempotencyKeyHeader(options.request);
  if (header.status === 'invalid') {
    sendLocalizedError(options.reply, {
      status: 400,
      code: 'VALIDATION_ERROR',
      messageKey: 'api.common.invalidIdempotencyKey',
      requestId: options.request.id,
    });
    return;
  }

  if (header.status === 'absent') {
    const direct = await options.run();
    if (direct) {
      options.reply.code(direct.statusCode).send(direct.body);
    }
    return;
  }

  const requestHash = hashIdempotentPayload(options.payload);
  const existing = await readIdempotencyRecord(
    options.database,
    options.scope,
    header.key,
  );
  if (existing) {
    if (existing.requestHash !== requestHash) {
      sendLocalizedError(options.reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.common.idempotencyConflict',
        requestId: options.request.id,
      });
      return;
    }
    options.reply.header('x-idempotent-replay', 'true');
    options.reply.code(existing.statusCode).send(existing.responseBody);
    return;
  }

  const result = await options.run();
  if (!result) return;

  if (result.statusCode >= 200 && result.statusCode < 300) {
    await saveIdempotencyRecord(options.database, options.scope, header.key, {
      requestHash,
      statusCode: result.statusCode,
      responseBody: result.body,
      expiresAtMs: Date.now() + (options.ttlMs ?? DEFAULT_TTL_MS),
    });
  }
  options.reply.code(result.statusCode).send(result.body);
}

export function clearMemoryIdempotencyStoreForTests(): void {
  memoryFallbackStore.clear();
}
