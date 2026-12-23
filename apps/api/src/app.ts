import Fastify, { type FastifyInstance } from 'fastify';

import {
  registerApiGateway,
  type ApiGatewayOptions,
} from './gateway.js';

export interface AppOptions extends ApiGatewayOptions {
  logger?: boolean;
  trustProxy?:
    | boolean
    | string
    | string[]
    | ((address: string, hop: number) => boolean);
}

const DEFAULT_MAX_UPLOAD_BYTES = 128 * 1024 * 1024;

export function buildApp(options: AppOptions = {}): FastifyInstance {
  // Fastify 全局请求体上限与站点上传文件大小配置保持一致
  const bodyLimit =
    typeof options.maxUploadBytes === 'number' &&
    Number.isFinite(options.maxUploadBytes) &&
    options.maxUploadBytes > 0
      ? options.maxUploadBytes
      : DEFAULT_MAX_UPLOAD_BYTES;
  const app = Fastify({
    bodyLimit,
    trustProxy: options.trustProxy ?? false,
    logger: options.logger
      ? {
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.remoteAddress',
            'req.rawHeaders',
            'res.headers.set-cookie',
          ],
        }
      : false,
  });

  // 通过统一 API 网关挂载全量后端路由与公共治理钩子
  registerApiGateway(app, options);

  return app;
}
