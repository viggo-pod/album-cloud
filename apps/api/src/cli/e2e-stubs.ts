import {
  type WebPushAdapter,
  WebPushDeliveryError,
} from '../infra/web-push.js';
import type { TranslationAdapter } from '../modules/content-translations.js';

/** 仅限 E2E 测试环境使用的失败注入翻译桩（不进入生产编译产物）。 */
export function createE2EFakeTranslationAdapter(): TranslationAdapter {
  return {
    async translate() {
      throw new Error('E2E fake translation provider failure');
    },
  };
}

/** 仅限 E2E 测试环境使用的 Web Push 模拟桩（支持一次性瞬时失败重试与 410 过期验证）。 */
export function createE2EFakeWebPushAdapter(): WebPushAdapter {
  let failedOnce = false;
  return {
    async send(subscription) {
      if (subscription.endpoint.includes('/e2e-expired-')) {
        console.info('E2E_WEB_PUSH_EXPIRED');
        throw new WebPushDeliveryError(410);
      }
      if (process.env.E2E_FAKE_WEB_PUSH_FAIL_ONCE === '1' && !failedOnce) {
        failedOnce = true;
        console.info('E2E_WEB_PUSH_RETRY');
        throw new Error('E2E fake provider temporary failure');
      }
      console.info('E2E_WEB_PUSH_SENT');
    },
  };
}
