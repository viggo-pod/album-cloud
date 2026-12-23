// 运行时观测指标收集器（纯内存轻量计数，严禁落盘 Cookie/IP/PII 或营销埋点）

export interface ClientErrorSummary {
  scope: 'public' | 'admin';
  message: string;
  pathname?: string;
  recordedAt: string;
}

export interface RuntimeMetricsSnapshot {
  httpResponses: {
    total: number;
    status2xx: number;
    status3xx: number;
    status4xx: number;
    status5xx: number;
  };
  rateLimits: {
    total: number;
    byScope: Record<string, number>;
  };
  clientErrors: {
    total: number;
    byScope: Record<'public' | 'admin', number>;
    recent: ClientErrorSummary[];
  };
}

const MAX_RECENT_CLIENT_ERRORS = 20;

const state: {
  httpResponses: RuntimeMetricsSnapshot['httpResponses'];
  rateLimitsTotal: number;
  rateLimitsByScope: Record<string, number>;
  clientErrorsTotal: number;
  clientErrorsByScope: Record<'public' | 'admin', number>;
  recentClientErrors: ClientErrorSummary[];
} = {
  httpResponses: {
    total: 0,
    status2xx: 0,
    status3xx: 0,
    status4xx: 0,
    status5xx: 0,
  },
  rateLimitsTotal: 0,
  rateLimitsByScope: {},
  clientErrorsTotal: 0,
  clientErrorsByScope: { public: 0, admin: 0 },
  recentClientErrors: [],
};

/** 统计单次 HTTP 响应状态码分布。 */
export function recordHttpResponse(statusCode: number): void {
  state.httpResponses.total += 1;
  if (statusCode >= 500) {
    state.httpResponses.status5xx += 1;
  } else if (statusCode >= 400) {
    state.httpResponses.status4xx += 1;
  } else if (statusCode >= 300) {
    state.httpResponses.status3xx += 1;
  } else if (statusCode >= 200) {
    state.httpResponses.status2xx += 1;
  }
}

/** 统计接口限流（429）触发次数。 */
export function recordRateLimitHit(scope: string): void {
  state.rateLimitsTotal += 1;
  state.rateLimitsByScope[scope] = (state.rateLimitsByScope[scope] ?? 0) + 1;
}

/** 记录前端 ErrorBoundary 上报的脱敏异常摘要（仅保留最近 20 条）。 */
export function recordClientError(entry: {
  scope: 'public' | 'admin';
  message: string;
  pathname?: string;
}): void {
  state.clientErrorsTotal += 1;
  state.clientErrorsByScope[entry.scope] += 1;
  state.recentClientErrors.unshift({
    scope: entry.scope,
    message: entry.message,
    ...(entry.pathname ? { pathname: entry.pathname } : {}),
    recordedAt: new Date().toISOString(),
  });
  if (state.recentClientErrors.length > MAX_RECENT_CLIENT_ERRORS) {
    state.recentClientErrors.length = MAX_RECENT_CLIENT_ERRORS;
  }
}

/** 读取当前进程的运行时观测快照。 */
export function getRuntimeMetricsSnapshot(): RuntimeMetricsSnapshot {
  return {
    httpResponses: { ...state.httpResponses },
    rateLimits: {
      total: state.rateLimitsTotal,
      byScope: { ...state.rateLimitsByScope },
    },
    clientErrors: {
      total: state.clientErrorsTotal,
      byScope: { ...state.clientErrorsByScope },
      recent: state.recentClientErrors.map((item) => ({ ...item })),
    },
  };
}

/** 仅供测试清理运行时指标。 */
export function resetRuntimeMetrics(): void {
  state.httpResponses = {
    total: 0,
    status2xx: 0,
    status3xx: 0,
    status4xx: 0,
    status5xx: 0,
  };
  state.rateLimitsTotal = 0;
  state.rateLimitsByScope = {};
  state.clientErrorsTotal = 0;
  state.clientErrorsByScope = { public: 0, admin: 0 };
  state.recentClientErrors = [];
}
