import 'dotenv/config';
import { startApiServer } from '../server.js';
import { createE2EFakeTranslationAdapter } from './e2e-stubs.js';

// E2E 专用 API 入口：仅当显式开启测试桩时注入模拟翻译适配器
const useFakeTranslation =
  process.env.NODE_ENV === 'test' && process.env.E2E_FAKE_TRANSLATION === '1';

void startApiServer(
  useFakeTranslation
    ? { translationAdapter: createE2EFakeTranslationAdapter() }
    : undefined,
).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
