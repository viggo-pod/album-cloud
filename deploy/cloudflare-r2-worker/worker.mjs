// Cloudflare Worker：单一私有 R2 Bucket 公开媒体变体边缘隔离网关
// 严格禁止原图（original.*）与私密前缀直出；支持 HTTP Range/206、私域聊天预览放行、搜索引擎拦截与防盗链校验

const PUBLIC_MEDIA_KEY_PATTERN =
  /^public\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(thumbnail\.webp|medium\.webp|poster\.webp|video\.mp4)$/;

const CHAT_PREVIEW_UA_PATTERN =
  /(WhatsApp|Line|facebookexternalhit|Facebot|Twitterbot|Slackbot|Discordbot|Applebot|MicroMessenger|WeChat|QQ\/|LinkedInBot|Viber|KakaoTalk|SkypeUriPreview|iMessage)/i;

const BLOCKED_SEARCH_BOT_PATTERN =
  /(Googlebot|Bingbot|Baiduspider|YandexBot|Sogou|360Spider|Bytespider|PetalBot|DuckDuckBot|Slurp|SemrushBot|AhrefsBot|MJ12bot|DotBot|BLEXBot|GPTBot|ClaudeBot|CCBot|PerplexityBot|DataForSeoBot)/i;

/** 仅放行 `public/media/<uuid>/(thumbnail|medium|poster).webp|video.mp4`，彻底阻断原图与路径穿越。 */
export function parsePublicMediaKey(pathname) {
  if (typeof pathname !== 'string' || !pathname) return null;
  if (pathname.includes('\\') || pathname.includes('..')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\\') || decoded.includes('..')) return null;
  const trimmed = decoded.replace(/^\/+/, '');
  return PUBLIC_MEDIA_KEY_PATTERN.test(trimmed) ? trimmed : null;
}

export function isAllowedPrivatePreviewUa(userAgent) {
  if (!userAgent) return false;
  return CHAT_PREVIEW_UA_PATTERN.test(userAgent);
}

export function isBlockedSearchBot(userAgent) {
  if (!userAgent) return false;
  if (isAllowedPrivatePreviewUa(userAgent)) return false;
  return BLOCKED_SEARCH_BOT_PATTERN.test(userAgent);
}

/** 可选防盗链校验：配置 `ALLOWED_REFERER_HOSTS` 后拦截非白名单外站引用，同时放行空 Referer 与私域预览爬虫。 */
export function isAllowedReferer(referer, allowedHostsRaw, userAgent) {
  if (isAllowedPrivatePreviewUa(userAgent)) return true;
  if (!allowedHostsRaw || !String(allowedHostsRaw).trim()) return true;
  if (!referer) return true;
  const allowedHosts = String(allowedHostsRaw)
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  if (allowedHosts.length === 0) return true;
  try {
    const refererHost = new URL(referer).hostname.toLowerCase();
    return allowedHosts.some(
      (allowed) =>
        refererHost === allowed || refererHost.endsWith(`.${allowed}`),
    );
  } catch {
    return false;
  }
}

export function parseSingleByteRange(rangeHeader, totalSize) {
  if (rangeHeader === null || rangeHeader === undefined) return { kind: 'none' };
  const trimmed = String(rangeHeader).trim();
  if (!trimmed) return { kind: 'none' };
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'ignore' };
  const spec = trimmed.slice(6).trim();
  if (!spec) return { kind: 'unsatisfiable' };
  if (spec.includes(',')) return { kind: 'ignore' };
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { kind: 'unsatisfiable' };
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) return { kind: 'unsatisfiable' };
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' };
    }
    return {
      kind: 'range',
      start: Math.max(0, totalSize - suffixLength),
      end: totalSize - 1,
    };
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

function defaultContentTypeForKey(key) {
  return key.endsWith('.mp4') ? 'video/mp4' : 'image/webp';
}

function applySecurityHeaders(headers) {
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
}

function buildObjectHeaders(key, meta, cacheControl) {
  const headers = new Headers();
  applySecurityHeaders(headers);
  headers.set(
    'Content-Type',
    meta.httpMetadata?.contentType || defaultContentTypeForKey(key),
  );
  headers.set('Cache-Control', cacheControl);
  if (meta.httpEtag) {
    headers.set('ETag', meta.httpEtag);
  }
  return headers;
}

export async function handlePublicMediaRequest(request, env, ctx, options = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const headers = new Headers({
      Allow: 'GET, HEAD',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    });
    return new Response(null, { status: 405, headers });
  }

  const userAgent = request.headers.get('user-agent') || '';
  if (isBlockedSearchBot(userAgent)) {
    return new Response('Forbidden', {
      status: 403,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const referer = request.headers.get('referer') || '';
  if (!isAllowedReferer(referer, env?.ALLOWED_REFERER_HOSTS, userAgent)) {
    return new Response('Forbidden', {
      status: 403,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const url = new URL(request.url);
  const key = parsePublicMediaKey(url.pathname);
  if (!key) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (!env?.MEDIA_BUCKET) {
    return new Response('Storage binding missing', { status: 500 });
  }

  const cacheControl = 'public, max-age=31536000, immutable';
  const rangeHeader = request.headers.get('range');

  if (request.method === 'HEAD') {
    const head = await env.MEDIA_BUCKET.head(key);
    if (!head) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const headers = buildObjectHeaders(key, head, cacheControl);
    headers.set('Content-Length', String(head.size));
    return new Response(null, { status: 200, headers });
  }

  if (rangeHeader) {
    const head = await env.MEDIA_BUCKET.head(key);
    if (!head) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const parsedRange = parseSingleByteRange(rangeHeader, head.size);
    if (parsedRange.kind === 'unsatisfiable') {
      const headers = new Headers();
      applySecurityHeaders(headers);
      headers.set('Content-Range', `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (parsedRange.kind === 'range') {
      const length = parsedRange.end - parsedRange.start + 1;
      const sliced = await env.MEDIA_BUCKET.get(key, {
        range: { offset: parsedRange.start, length },
      });
      if (!sliced) {
        return new Response('Not Found', {
          status: 404,
          headers: {
            'X-Robots-Tag': 'noindex, nofollow',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      const headers = buildObjectHeaders(key, sliced, cacheControl);
      headers.set(
        'Content-Range',
        `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`,
      );
      headers.set('Content-Length', String(length));
      return new Response(sliced.body, { status: 206, headers });
    }
  }

  const edgeCache =
    options.cache ??
    (typeof globalThis.caches !== 'undefined' && globalThis.caches?.default
      ? globalThis.caches.default
      : null);
  const cacheRequest = new Request(`${url.origin}/${key}`, { method: 'GET' });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheRequest);
    if (cached) return cached;
  }

  const object = await env.MEDIA_BUCKET.get(key);
  if (!object) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  const headers = buildObjectHeaders(key, object, cacheControl);
  headers.set('Content-Length', String(object.size));
  const response = new Response(object.body, { status: 200, headers });
  if (edgeCache) {
    const writePromise = edgeCache.put(cacheRequest, response.clone());
    if (ctx?.waitUntil) {
      ctx.waitUntil(writePromise);
    } else {
      await writePromise;
    }
  }
  return response;
}

export default {
  async fetch(request, env, ctx) {
    return handlePublicMediaRequest(request, env, ctx);
  },
};
