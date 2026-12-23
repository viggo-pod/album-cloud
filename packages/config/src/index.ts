import { z } from 'zod';

const optionalStringSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);
const optionalSecretSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);
const optionalUrlSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.url({ protocol: /^https?$/ }).optional(),
);

const PLACEHOLDER_OR_LOCAL_EXACT_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'example.com',
  'example.org',
  'example.net',
  'example.test',
]);

/** 判断主机名是否为本机环回、.local 内网或示例域名（生产环境严禁使用）。 */
export function isPlaceholderOrLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return true;
  if (PLACEHOLDER_OR_LOCAL_EXACT_HOSTS.has(normalized)) return true;
  return (
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.example') ||
    normalized.endsWith('.example.com') ||
    normalized.endsWith('.example.test') ||
    normalized.endsWith('.example.org') ||
    normalized.endsWith('.example.net')
  );
}

const FEISHU_WEBHOOK_HOSTS = new Set([
  'open.feishu.cn',
  'open.larksuite.com',
  'open.larkoffice.com',
]);

/** 校验飞书/Lark 官方自定义机器人 Webhook 地址，阻断任意外链 SSRF。 */
export function isAllowedFeishuWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      FEISHU_WEBHOOK_HOSTS.has(parsed.hostname.toLowerCase()) &&
      parsed.pathname.startsWith('/open-apis/bot/v2/hook/') &&
      parsed.pathname.length > '/open-apis/bot/v2/hook/'.length
    );
  } catch {
    return false;
  }
}

export const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    APP_ORIGIN: z.url(),
    ALLOWED_ORIGINS: optionalStringSchema,
    ADMIN_ENTRY_CODE: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^[0-9a-zA-Z]{6}$/)
        .optional(),
    ),
    PUBLIC_BASE_URL: z.url(),
    API_HOST: z.string().min(1).default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    SESSION_SECRET: z.string().min(32),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true'),
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    MEDIA_ROOT: z.string().min(1),
    S3_ENDPOINT: optionalUrlSchema,
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: optionalStringSchema,
    S3_ACCESS_KEY_ID: optionalStringSchema,
    S3_SECRET_ACCESS_KEY: optionalStringSchema,
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    R2_PUBLIC_WORKER_ORIGIN: optionalUrlSchema,
    R2_PRESIGNED_URL_TTL_SECONDS: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.coerce.number().int().min(60).max(180).default(120),
    ),
    CLOUDFLARE_ZONE_ID: optionalStringSchema,
    CLOUDFLARE_PURGE_TOKEN: optionalSecretSchema,
    FEISHU_WEBHOOK_URL: optionalUrlSchema,
    FEISHU_WEBHOOK_SECRET: optionalSecretSchema,
    GDRIVE_BACKUP_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    GDRIVE_FOLDER_ID: optionalStringSchema,
    GDRIVE_SERVICE_ACCOUNT_JSON_BASE64: optionalSecretSchema,
    GDRIVE_SERVICE_ACCOUNT_KEY_FILE: optionalStringSchema,
    GDRIVE_OAUTH_CLIENT_ID: optionalStringSchema,
    GDRIVE_OAUTH_CLIENT_SECRET: optionalSecretSchema,
    GDRIVE_OAUTH_REFRESH_TOKEN: optionalSecretSchema,
    MAX_UPLOAD_BYTES: z.coerce.number().int().positive(),
    TASK_LEASE_MS: z.coerce.number().int().min(100).default(30_000),
    TRANSLATION_PROVIDER: z.enum(['google', 'azure']).default('google'),
    GOOGLE_TRANSLATE_API_KEY: optionalSecretSchema,
    TRANSLATION_MONTHLY_CHAR_LIMIT: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(10_000_000)
      .default(450_000),
    TRANSLATION_API_URL: optionalUrlSchema,
    TRANSLATION_API_KEY: optionalStringSchema,
    TRANSLATION_API_REGION: optionalStringSchema,
    SITE_NAME: z.string().min(1),
    INFRA_PROVIDER_NAME: z.string().trim().min(1).default('Cloudflare'),
    STORAGE_PROVIDER_NAME: z.string().trim().min(1).default('Cloudflare R2'),
    VAPID_PUBLIC_KEY: optionalStringSchema,
    VAPID_PRIVATE_KEY: optionalStringSchema,
    VAPID_SUBJECT: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/)
        .optional(),
    ),
    PUSH_SUBSCRIPTION_ENCRYPTION_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{43}$/)
        .optional(),
    ),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']),
  })
  .superRefine((value, context) => {
    if (
      Boolean(value.CLOUDFLARE_ZONE_ID) !== Boolean(value.CLOUDFLARE_PURGE_TOKEN)
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN must be configured together',
        path: ['CLOUDFLARE_PURGE_TOKEN'],
      });
    }
    if (
      value.NODE_ENV === 'production' &&
      value.STORAGE_DRIVER === 's3' &&
      value.S3_ENDPOINT
    ) {
      const endpointUrl = new URL(value.S3_ENDPOINT);
      if (
        endpointUrl.protocol !== 'https:' ||
        isPlaceholderOrLocalHostname(endpointUrl.hostname)
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'Production S3_ENDPOINT must use HTTPS and a non-local hostname',
          path: ['S3_ENDPOINT'],
        });
      }
    }
    if (value.NODE_ENV === 'production' && value.R2_PUBLIC_WORKER_ORIGIN) {
      const workerUrl = new URL(value.R2_PUBLIC_WORKER_ORIGIN);
      if (
        workerUrl.protocol !== 'https:' ||
        isPlaceholderOrLocalHostname(workerUrl.hostname)
      ) {
        context.addIssue({
          code: 'custom',
          message:
            'Production R2_PUBLIC_WORKER_ORIGIN must use HTTPS and a non-local hostname',
          path: ['R2_PUBLIC_WORKER_ORIGIN'],
        });
      }
    }
    if (value.TRANSLATION_API_REGION && !value.TRANSLATION_API_KEY) {
      context.addIssue({
        code: 'custom',
        message: 'TRANSLATION_API_REGION requires TRANSLATION_API_KEY',
        path: ['TRANSLATION_API_KEY'],
      });
    }
    const pushConfig = [
      value.VAPID_PUBLIC_KEY,
      value.VAPID_PRIVATE_KEY,
      value.VAPID_SUBJECT,
      value.PUSH_SUBSCRIPTION_ENCRYPTION_KEY,
    ];
    if (pushConfig.some(Boolean) && pushConfig.some((field) => !field)) {
      context.addIssue({
        code: 'custom',
        message:
          'VAPID keys, VAPID subject and push subscription encryption key must be configured together',
        path: ['VAPID_PUBLIC_KEY'],
      });
    }
    if (
      value.NODE_ENV === 'production' &&
      isPlaceholderOrLocalHostname(new URL(value.APP_ORIGIN).hostname)
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'Production APP_ORIGIN cannot use localhost, loopback, or example hosts',
        path: ['APP_ORIGIN'],
      });
    }
    if (
      value.NODE_ENV === 'production' &&
      isPlaceholderOrLocalHostname(new URL(value.PUBLIC_BASE_URL).hostname)
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'Production PUBLIC_BASE_URL cannot use localhost, loopback, or example hosts',
        path: ['PUBLIC_BASE_URL'],
      });
    }
    if (value.NODE_ENV === 'production' && value.VAPID_SUBJECT) {
      let subjectHost: string | null = null;
      if (value.VAPID_SUBJECT.startsWith('mailto:')) {
        subjectHost = value.VAPID_SUBJECT.split('@')[1] ?? '';
      } else {
        try {
          subjectHost = new URL(value.VAPID_SUBJECT).hostname;
        } catch {
          context.addIssue({
            code: 'custom',
            message: 'Invalid VAPID_SUBJECT URL',
            path: ['VAPID_SUBJECT'],
          });
        }
      }
      if (subjectHost !== null && isPlaceholderOrLocalHostname(subjectHost)) {
        context.addIssue({
          code: 'custom',
          message:
            'Production VAPID_SUBJECT cannot use local or example domains',
          path: ['VAPID_SUBJECT'],
        });
      }
    }
    if (
      value.NODE_ENV === 'production' &&
      value.TRANSLATION_API_URL &&
      new URL(value.TRANSLATION_API_URL).protocol !== 'https:'
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Production translation provider must use HTTPS',
        path: ['TRANSLATION_API_URL'],
      });
    }
    const s3Fields = [
      value.S3_BUCKET,
      value.S3_ACCESS_KEY_ID,
      value.S3_SECRET_ACCESS_KEY,
    ];
    if (value.STORAGE_DRIVER === 's3' && s3Fields.some((field) => !field)) {
      context.addIssue({
        code: 'custom',
        message:
          'S3 storage requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY',
        path: ['STORAGE_DRIVER'],
      });
    }
    if (
      value.FEISHU_WEBHOOK_URL &&
      !isAllowedFeishuWebhookUrl(value.FEISHU_WEBHOOK_URL)
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'FEISHU_WEBHOOK_URL must use an official Feishu/Lark HTTPS webhook URL',
        path: ['FEISHU_WEBHOOK_URL'],
      });
    }
    if (value.FEISHU_WEBHOOK_SECRET && !value.FEISHU_WEBHOOK_URL) {
      context.addIssue({
        code: 'custom',
        message: 'FEISHU_WEBHOOK_SECRET requires FEISHU_WEBHOOK_URL',
        path: ['FEISHU_WEBHOOK_SECRET'],
      });
    }
    const hasGdriveSa = Boolean(
      value.GDRIVE_SERVICE_ACCOUNT_JSON_BASE64 ||
        value.GDRIVE_SERVICE_ACCOUNT_KEY_FILE,
    );
    const oauthFields = [
      value.GDRIVE_OAUTH_CLIENT_ID,
      value.GDRIVE_OAUTH_CLIENT_SECRET,
      value.GDRIVE_OAUTH_REFRESH_TOKEN,
    ];
    const hasGdriveFullOauth = oauthFields.every(Boolean);
    if (oauthFields.some(Boolean) && !hasGdriveFullOauth) {
      context.addIssue({
        code: 'custom',
        message:
          'GDRIVE_OAUTH_CLIENT_ID, GDRIVE_OAUTH_CLIENT_SECRET, and GDRIVE_OAUTH_REFRESH_TOKEN must be configured together',
        path: ['GDRIVE_OAUTH_CLIENT_ID'],
      });
    }
    if (
      value.GDRIVE_BACKUP_ENABLED &&
      (!value.GDRIVE_FOLDER_ID || (!hasGdriveSa && !hasGdriveFullOauth))
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'GDRIVE_BACKUP_ENABLED requires GDRIVE_FOLDER_ID and Service Account or OAuth credentials',
        path: ['GDRIVE_BACKUP_ENABLED'],
      });
    }
  });

export type Environment = z.infer<typeof environmentSchema>;

/** 判断飞书机器人 Webhook 是否已配置合法官方地址。 */
export function isFeishuWebhookConfigured(
  env: Pick<Environment, 'FEISHU_WEBHOOK_URL'>,
): boolean {
  return Boolean(
    env.FEISHU_WEBHOOK_URL && isAllowedFeishuWebhookUrl(env.FEISHU_WEBHOOK_URL),
  );
}

/** 判断 Google Drive 云端备份通道是否已启用并配置完整凭据。 */
export function isGdriveBackupConfigured(
  env: Pick<
    Environment,
    | 'GDRIVE_BACKUP_ENABLED'
    | 'GDRIVE_FOLDER_ID'
    | 'GDRIVE_SERVICE_ACCOUNT_JSON_BASE64'
    | 'GDRIVE_SERVICE_ACCOUNT_KEY_FILE'
    | 'GDRIVE_OAUTH_CLIENT_ID'
    | 'GDRIVE_OAUTH_CLIENT_SECRET'
    | 'GDRIVE_OAUTH_REFRESH_TOKEN'
  >,
): boolean {
  if (!env.GDRIVE_BACKUP_ENABLED || !env.GDRIVE_FOLDER_ID) return false;
  const hasSa = Boolean(
    env.GDRIVE_SERVICE_ACCOUNT_JSON_BASE64 ||
      env.GDRIVE_SERVICE_ACCOUNT_KEY_FILE,
  );
  const hasOauth = Boolean(
    env.GDRIVE_OAUTH_CLIENT_ID &&
      env.GDRIVE_OAUTH_CLIENT_SECRET &&
      env.GDRIVE_OAUTH_REFRESH_TOKEN,
  );
  return hasSa || hasOauth;
}

/** 判断 Cloudflare 边缘缓存清理 API 凭据是否已成对配置。 */
export function isCloudflarePurgeConfigured(
  env: Pick<Environment, 'CLOUDFLARE_ZONE_ID' | 'CLOUDFLARE_PURGE_TOKEN'>,
): boolean {
  return Boolean(env.CLOUDFLARE_ZONE_ID && env.CLOUDFLARE_PURGE_TOKEN);
}

/** 判断当前环境是否启用 S3/R2 存储并配置了公开媒体 Worker 边缘域名。 */
export function isR2PublicWorkerConfigured(
  env: Pick<Environment, 'STORAGE_DRIVER' | 'R2_PUBLIC_WORKER_ORIGIN'>,
): boolean {
  return Boolean(env.STORAGE_DRIVER === 's3' && env.R2_PUBLIC_WORKER_ORIGIN);
}

export function parseEnvironment(
  input: Record<string, string | undefined>,
): Environment {
  return environmentSchema.parse(input);
}

const productionApiCredentialsSchema = z.object({
  ADMIN_EMAIL: z
    .string()
    .trim()
    .email()
    .refine(
      (email) => !isPlaceholderOrLocalHostname(email.split('@')[1] ?? ''),
      'Production ADMIN_EMAIL cannot use local or example domains',
    ),
  ADMIN_PASSWORD: z.string().min(12),
  ADMIN_ENTRY_CODE: z
    .string()
    .regex(/^[0-9a-zA-Z]{6}$/, 'ADMIN_ENTRY_CODE must be a 6-character Base62 code'),
});

/** 校验生产 API 入口必需的管理员凭据与 6 位随机后台路径前缀（缺少或使用示例域名时启动即快速失败）。 */
export function assertProductionApiCredentials(
  input: Record<string, string | undefined>,
): void {
  productionApiCredentialsSchema.parse(input);
}
