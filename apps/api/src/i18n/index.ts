import type { FastifyReply, FastifyRequest } from 'fastify';
import { enUsApiMessages, type ApiMessageKey } from './locales/en-US.js';
import { zhCnApiMessages } from './locales/zh-CN.js';

export type { ApiMessageKey };
export type ApiLocale = 'zh-CN' | 'en-US';
export type ApiMessageParams = Record<string, string | number | boolean>;

const MESSAGE_CATALOGS: Record<ApiLocale, Record<ApiMessageKey, string>> = {
  'en-US': enUsApiMessages,
  'zh-CN': zhCnApiMessages,
};

/** 规范化语言标签：简繁中文归并为 zh-CN，英语或其他非中文标签归并为 en-US。 */
export function normalizeApiLocale(
  languageTag: string | null | undefined,
): ApiLocale | null {
  const normalized = languageTag?.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized || normalized === '*') return null;
  if (
    normalized === 'zh' ||
    normalized.startsWith('zh-') ||
    normalized === 'cmn' ||
    normalized.startsWith('cmn-')
  ) {
    return 'zh-CN';
  }
  if (normalized === 'en' || normalized.startsWith('en-')) {
    return 'en-US';
  }
  return null;
}

/** 按 ?lang= -> Accept-Language 请求头 -> 兜底语种 解析当前 API 请求语言。 */
export function resolveRequestLocale(
  request?:
    | Pick<FastifyRequest, 'headers' | 'query'>
    | {
        headers?: Record<string, string | string[] | undefined>;
        query?: unknown;
      }
    | null,
  fallbackLocale?: ApiLocale | null,
): ApiLocale {
  const queryLang =
    request?.query &&
    typeof request.query === 'object' &&
    'lang' in request.query &&
    typeof (request.query as { lang?: unknown }).lang === 'string'
      ? normalizeApiLocale((request.query as { lang: string }).lang)
      : null;
  if (queryLang) return queryLang;

  const rawHeader = request?.headers?.['accept-language'];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof headerValue === 'string' && headerValue.trim()) {
    // 按 q 权重降序并保留同权重声明顺序，同时忽略 q=0 显式拒绝的语言标签
    const candidates = headerValue
      .split(',')
      .map((part, index) => {
        const segments = part.split(';');
        const tag = segments[0]?.trim() ?? '';
        let q = 1;
        for (const param of segments.slice(1)) {
          const trimmedParam = param.trim().toLowerCase();
          if (trimmedParam.startsWith('q=')) {
            const rawQ = trimmedParam.slice(2).trim();
            const parsedQ = Number(rawQ);
            if (
              rawQ.length > 0 &&
              Number.isFinite(parsedQ) &&
              parsedQ >= 0 &&
              parsedQ <= 1
            ) {
              q = parsedQ;
            }
          }
        }
        return { tag, q, index };
      })
      .filter((entry) => entry.tag.length > 0 && entry.q > 0)
      .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

    for (const candidate of candidates) {
      const matched = normalizeApiLocale(candidate.tag);
      if (matched) return matched;
    }
  }

  if (fallbackLocale === 'zh-CN' || fallbackLocale === 'en-US') {
    return fallbackLocale;
  }
  return 'en-US';
}

/** 按指定语言与参数插值读取后端 API 文案。 */
export function tApi(
  locale: ApiLocale,
  key: ApiMessageKey,
  params?: ApiMessageParams,
): string {
  const catalog = MESSAGE_CATALOGS[locale];
  let template = String(key);
  if (catalog && Object.hasOwn(catalog, key)) {
    template = catalog[key];
  } else if (Object.hasOwn(enUsApiMessages, key)) {
    template = enUsApiMessages[key];
  }
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

export interface LocalizedErrorInput {
  status: number;
  code: string;
  messageKey: ApiMessageKey;
  params?: ApiMessageParams;
  locale?: ApiLocale;
  fallbackLocale?: ApiLocale | null;
  requestId?: string;
  details?: unknown;
  extra?: Record<string, unknown>;
}

/** 构造统一、向后兼容的多语言错误响应载荷（附带 messageKey 与本地化 message）。 */
export function buildApiErrorBody(options: {
  code: string;
  messageKey: ApiMessageKey;
  params?: ApiMessageParams;
  locale: ApiLocale;
  requestId?: string;
  details?: unknown;
  extra?: Record<string, unknown>;
}) {
  return {
    error: {
      code: options.code,
      message: tApi(options.locale, options.messageKey, options.params),
      messageKey: options.messageKey,
      ...(options.params ? { messageParams: options.params } : {}),
      ...(options.details !== undefined ? { details: options.details } : {}),
      ...(options.extra ?? {}),
      ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
    },
  };
}

/** 统一发送多语言 HTTP 错误响应，避免各业务模块重复定义 sendError。 */
export function sendLocalizedError(
  reply: FastifyReply,
  options: LocalizedErrorInput,
): void {
  const locale =
    options.locale ??
    resolveRequestLocale(reply.request, options.fallbackLocale);
  reply.code(options.status).send(
    buildApiErrorBody({
      code: options.code,
      messageKey: options.messageKey,
      params: options.params,
      locale,
      requestId: options.requestId ?? reply.request?.id,
      details: options.details,
      extra: options.extra,
    }),
  );
}

/** 携带 i18n 词条键的领域异常，供深层服务向路由层抛出可翻译错误。 */
export class LocalizedAppError extends Error {
  readonly messageKey: ApiMessageKey;
  readonly messageParams?: ApiMessageParams;

  constructor(
    messageKey: ApiMessageKey,
    params?: ApiMessageParams,
    fallbackMessage?: string,
  ) {
    super(fallbackMessage ?? tApi('en-US', messageKey, params));
    this.name = 'LocalizedAppError';
    this.messageKey = messageKey;
    this.messageParams = params;
  }
}

export function extractLocalizedErrorMeta(error: unknown): {
  messageKey?: ApiMessageKey;
  messageParams?: ApiMessageParams;
} {
  if (error instanceof LocalizedAppError) {
    return {
      messageKey: error.messageKey,
      messageParams: error.messageParams,
    };
  }
  if (error && typeof error === 'object' && 'messageKey' in error) {
    const candidateKey = (error as { messageKey?: unknown }).messageKey;
    if (
      typeof candidateKey === 'string' &&
      Object.hasOwn(enUsApiMessages, candidateKey)
    ) {
      const rawParams = (error as { messageParams?: unknown }).messageParams;
      return {
        messageKey: candidateKey as ApiMessageKey,
        messageParams:
          rawParams && typeof rawParams === 'object'
            ? (rawParams as ApiMessageParams)
            : undefined,
      };
    }
  }
  return {};
}
