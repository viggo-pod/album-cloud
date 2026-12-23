import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(
  new URL('../apps/api/package.json', import.meta.url),
);
const { generateVAPIDKeys } = require('web-push');
const vapidKeys = generateVAPIDKeys();

const projectName = process.env.COMPOSE_PROJECT_NAME ?? 'album-cloud-e2e';
const httpPort = process.env.HTTP_PORT ?? '18085';
const adminEmail = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@example.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? 'e2e-password-12345';
const baseEnvironment = {
  ...process.env,
  ADMIN_EMAIL: process.env.ADMIN_EMAIL ?? adminEmail,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? adminPassword,
  APP_ORIGIN: process.env.APP_ORIGIN ?? `http://127.0.0.1:${httpPort}`,
  PUBLIC_BASE_URL:
    process.env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${httpPort}`,
  ADMIN_ENTRY_CODE: process.env.ADMIN_ENTRY_CODE ?? 'e2eAdm',
  HTTP_PORT: httpPort,
  POSTGRES_DB: process.env.POSTGRES_DB ?? 'album_cloud_e2e',
  POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD ?? 'e2e-only-password',
  POSTGRES_USER: process.env.POSTGRES_USER ?? 'app',
  SESSION_SECRET:
    process.env.SESSION_SECRET ??
    'e2e-session-secret-must-be-at-least-32-characters',
  COOKIE_SECURE: process.env.COOKIE_SECURE ?? 'false',
  MAX_UPLOAD_BYTES: process.env.MAX_UPLOAD_BYTES ?? '20971520',
  TASK_LEASE_MS: process.env.TASK_LEASE_MS ?? '250',
  NODE_ENV: process.env.NODE_ENV ?? 'test',
  SITE_NAME: process.env.SITE_NAME ?? 'E2E Album',
  INFRA_PROVIDER_NAME: process.env.INFRA_PROVIDER_NAME ?? 'Cloudflare',
  STORAGE_PROVIDER_NAME:
    process.env.STORAGE_PROVIDER_NAME ?? 'Cloudflare R2',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
  E2E_FAKE_WEB_PUSH: '1',
  E2E_FAKE_TRANSLATION: '1',
  E2E_FAKE_WEB_PUSH_FAIL_ONCE: process.env.E2E_FAKE_WEB_PUSH_FAIL_ONCE ?? '1',
  VAPID_PUBLIC_KEY: vapidKeys.publicKey,
  VAPID_PRIVATE_KEY: vapidKeys.privateKey,
  VAPID_SUBJECT: 'mailto:e2e@example.test',
  PUSH_SUBSCRIPTION_ENCRYPTION_KEY: randomBytes(32).toString('base64url'),
};

function compose(args) {
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--project-name',
      projectName,
      '--file',
      'deploy/compose.yaml',
      '--file',
      'deploy/compose.e2e.yaml',
      ...args,
    ],
    { env: baseEnvironment, stdio: 'inherit' },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}

async function waitForReady() {
  const url = `http://127.0.0.1:${httpPort}/health/ready`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // 服务启动期间连接失败是预期状态。
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`E2E stack did not become ready at ${url}`);
}

const command = process.argv[2] ?? 'up';
if (command === 'down') {
  compose(['down', '--remove-orphans', '--volumes']);
} else if (command === 'up') {
  compose(['up', '--build', '--detach', 'db', 'api', 'web']);
  compose(['run', '--rm', 'api', 'node', 'dist/db/migrate.js']);
  compose([
    'run',
    '--rm',
    '-e',
    `E2E_ADMIN_EMAIL=${adminEmail}`,
    '-e',
    `E2E_ADMIN_PASSWORD=${adminPassword}`,
    '-e',
    'E2E_SEED=1',
    '-e',
    `E2E_DATABASE_NAME=${baseEnvironment.POSTGRES_DB}`,
    'api',
    'node',
    'dist/cli/seed-e2e.js',
  ]);
  if (process.env.E2E_START_TASK_WORKER === '1') {
    compose(['up', '--build', '--detach', 'task-worker']);
  }
  compose(['up', '--detach', 'lifecycle']);
  await waitForReady();
  console.log(`E2E stack is ready at http://127.0.0.1:${httpPort}`);
} else {
  throw new Error(`Unknown E2E Compose command: ${command}`);
}
