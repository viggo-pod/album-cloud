import type { FastifyReply, FastifyRequest } from 'fastify';

import type { StorageAdapter } from './storage.js';

export type ParsedHttpByteRange =
  | { kind: 'none' }
  | { kind: 'ignore' }
  | { kind: 'unsatisfiable' }
  | { kind: 'range'; start: number; end: number };

/** 解析单段 HTTP `Range: bytes=...` 请求头；多段范围与非 bytes 单位按 RFC 9110 回退 200 全量返回。 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ParsedHttpByteRange {
  if (rangeHeader === undefined) {
    return { kind: 'none' };
  }
  const trimmed = rangeHeader.trim();
  if (!trimmed) {
    return { kind: 'none' };
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('bytes=')) {
    return { kind: 'ignore' };
  }
  const spec = trimmed.slice(6).trim();
  if (!spec) {
    return { kind: 'unsatisfiable' };
  }
  // 暂不拼装 multipart/byteranges，多段请求按 HTTP 规范忽略 Range 返回完整实体
  if (spec.includes(',')) {
    return { kind: 'ignore' };
  }
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { kind: 'unsatisfiable' };
  }
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) {
    return { kind: 'unsatisfiable' };
  }
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' };
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { kind: 'range', start, end: totalSize - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' };
  }
  if (!rawEnd) {
    return { kind: 'range', start, end: totalSize - 1 };
  }
  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: 'unsatisfiable' };
  }
  return {
    kind: 'range',
    start,
    end: Math.min(requestedEnd, totalSize - 1),
  };
}

/** 结合 StorageAdapter.stat 与 openReadRange 输出标准 HTTP 200 / 206 / 416 响应（本地模式视频拖拽与 iOS Safari 播放必需）。 */
export async function serveStorageObjectWithRange(
  request: FastifyRequest,
  reply: FastifyReply,
  input: {
    storage: StorageAdapter;
    key: string;
    contentType: string;
    cacheControl: string;
  },
): Promise<boolean> {
  const objectStat = await input.storage.stat(input.key);
  if (!objectStat) {
    return false;
  }
  const rawRangeHeader = request.headers.range;
  const rangeHeader = Array.isArray(rawRangeHeader)
    ? rawRangeHeader[0]
    : rawRangeHeader;
  const parsed = parseHttpByteRange(rangeHeader, objectStat.size);

  reply
    .header('accept-ranges', 'bytes')
    .header('cache-control', input.cacheControl)
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox");

  if (parsed.kind === 'unsatisfiable') {
    reply
      .code(416)
      .header('content-range', `bytes */${objectStat.size}`)
      .send();
    return true;
  }

  reply.type(input.contentType);

  if (parsed.kind === 'range') {
    const length = parsed.end - parsed.start + 1;
    reply
      .code(206)
      .header('content-range', `bytes ${parsed.start}-${parsed.end}/${objectStat.size}`)
      .header('content-length', String(length))
      .send(input.storage.openReadRange(input.key, parsed.start, parsed.end));
    return true;
  }

  reply
    .code(200)
    .header('content-length', String(objectStat.size))
    .send(input.storage.openRead(input.key));
  return true;
}
