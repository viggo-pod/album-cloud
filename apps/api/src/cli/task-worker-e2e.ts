import 'dotenv/config';
import { startTaskWorker } from './task-worker.js';
import {
  createE2EFakeTranslationAdapter,
  createE2EFakeWebPushAdapter,
} from './e2e-stubs.js';

// E2E 专用任务 Worker 入口：隔离承载 Fake Web Push 与翻译桩
const isTestRuntime = process.env.NODE_ENV === 'test';

void startTaskWorker({
  ...(isTestRuntime && process.env.E2E_FAKE_TRANSLATION === '1'
    ? { translationAdapter: createE2EFakeTranslationAdapter() }
    : {}),
  ...(isTestRuntime && process.env.E2E_FAKE_WEB_PUSH === '1'
    ? { webPushAdapter: createE2EFakeWebPushAdapter() }
    : {}),
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
