import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button.js';
import { Switch } from '@/components/ui/switch.js';
import { showToast } from '@/components/ui/toast.js';

import {
  publicApiGateway,
  type PublicPushState,
} from '../lib/public-api-gateway.js';
import {
  ensureBrowserPushSubscription,
  isBrowserPushSupported,
  unsubscribeBrowserPush,
} from '../lib/web-push-client.js';
import { useI18n } from '../design-system.js';

function mergePushState(
  prev: PublicPushState | null,
  next: PublicPushState,
  fallbackKey: string | null = null,
): PublicPushState {
  return {
    ...next,
    publicKey: next.publicKey ?? prev?.publicKey ?? fallbackKey,
  };
}

/** 通用设置中的新品上新浏览器推送胶囊开关：默认开启并持久化到数据库，授权后自动登记 Web Push 凭据。 */
export function PushPreferences() {
  const { locale, t } = useI18n();
  const [state, setState] = useState<PublicPushState | null>(null);
  const [busy, setBusy] = useState(false);

  const pushSupported = isBrowserPushSupported();
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    pushSupported && typeof Notification !== 'undefined'
      ? Notification.permission
      : 'denied',
  );
  const mountedRef = useRef(true);
  const toggleSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void publicApiGateway
      .getPushSubscription({ signal: controller.signal })
      .then(async (next) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setState(next);
        // 默认开启且浏览器已授通知权限时，静默补全 push_subscriptions 登记，无需用户反复开关
        if (
          next.available &&
          next.publicKey &&
          next.subscribed &&
          !next.pushRegistered &&
          isBrowserPushSupported() &&
          Notification.permission === 'granted'
        ) {
          try {
            const subscription = await ensureBrowserPushSubscription(next.publicKey);
            if (
              subscription &&
              !controller.signal.aborted &&
              mountedRef.current &&
              toggleSeqRef.current === 0
            ) {
              const synced = await publicApiGateway.setPushSubscription({
                enabled: true,
                locale,
                subscription,
              });
              if (
                !controller.signal.aborted &&
                mountedRef.current &&
                toggleSeqRef.current === 0
              ) {
                setState((prev) => mergePushState(prev, synced, next.publicKey));
              }
            }
          } catch {
            // 浏览器静默订阅失败时不阻断页面正常展示
          }
        }
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        showToast(t('push.loadFailed'), { variant: 'error' });
      });
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
    // 仅在首次挂载时读取当前访客推送状态，避免语言函数引用变化触发重复请求
  }, []);

  async function enable() {
    const seq = ++toggleSeqRef.current;
    setBusy(true);
    const publicKey = state?.available ? state.publicKey : null;
    const alreadyDenied = permission === 'denied';
    // 同步调用栈内发起权限请求以兼容 Safari 用户手势限制，但绝不阻塞开关状态落库
    let permissionPromise: Promise<NotificationPermission> | null = null;
    if (publicKey && isBrowserPushSupported()) {
      try {
        permissionPromise = Promise.resolve(Notification.requestPermission());
      } catch {
        permissionPromise = null;
      }
    }

    try {
      const next = await publicApiGateway.setPushSubscription({
        enabled: true,
        locale,
      });
      if (!mountedRef.current || toggleSeqRef.current !== seq) return;
      setState((prev) => mergePushState(prev, next, publicKey));
      showToast(
        alreadyDenied ? t('push.permissionDisabled') : t('push.enabled'),
      );
    } catch (error) {
      if (mountedRef.current && toggleSeqRef.current === seq) {
        const msg =
          error instanceof Error ? error.message : t('push.enableFailed');
        showToast(msg, { variant: 'error' });
      }
      return;
    } finally {
      if (mountedRef.current && toggleSeqRef.current === seq) {
        setBusy(false);
      }
    }

    if (!permissionPromise || !publicKey) return;
    void permissionPromise
      .then(async (result) => {
        if (!mountedRef.current) return;
        setPermission(result);
        if (toggleSeqRef.current !== seq) return;
        if (result === 'denied') {
          if (!alreadyDenied) {
            showToast(t('push.permissionDisabled'));
          }
          return;
        }
        if (result !== 'granted') return;
        const subscription = await ensureBrowserPushSubscription(publicKey);
        if (
          !subscription ||
          !mountedRef.current ||
          toggleSeqRef.current !== seq
        ) {
          return;
        }
        const synced = await publicApiGateway.setPushSubscription({
          enabled: true,
          locale,
          subscription,
        });
        if (mountedRef.current && toggleSeqRef.current === seq) {
          setState((prev) => mergePushState(prev, synced, publicKey));
        }
      })
      .catch(() => {
        // 浏览器推送凭据登记失败或超时时，保持已落库的开关偏好不回滚
      });
  }

  async function disable() {
    const seq = ++toggleSeqRef.current;
    setBusy(true);
    try {
      const next = await publicApiGateway.setPushSubscription({
        enabled: false,
      });
      if (mountedRef.current && toggleSeqRef.current === seq) {
        setState((prev) => mergePushState(prev, next));
        showToast(t('push.unsubscribed'));
      }
      void unsubscribeBrowserPush().catch(() => {
        // 忽略本地 SW 退订异常
      });
    } catch (error) {
      if (mountedRef.current && toggleSeqRef.current === seq) {
        const msg =
          error instanceof Error ? error.message : t('push.unsubscribeFailed');
        showToast(msg, { variant: 'error' });
      }
    } finally {
      if (mountedRef.current && toggleSeqRef.current === seq) {
        setBusy(false);
      }
    }
  }

  const subscribed = state ? Boolean(state.subscribed) : true;
  const needBrowserGrant =
    Boolean(state?.available) &&
    subscribed &&
    !state?.pushRegistered &&
    pushSupported &&
    permission === 'default';

  let statusHint: string | null = null;
  if (state && !state.available) {
    statusHint = t('push.notConfiguredShort');
  } else if (state?.available && subscribed) {
    if (!pushSupported) {
      statusHint = t('push.unsupported');
    } else if (permission === 'denied') {
      statusHint = t('push.permissionDisabled');
    }
  }

  return (
    <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <label
          className="block cursor-pointer text-sm text-foreground"
          htmlFor="push-alerts-switch"
        >
          {t('push.heading')}
        </label>
        {statusHint ? (
          <p className="m-0 mt-0.5 text-xs text-muted-foreground">
            {statusHint}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {needBrowserGrant ? (
          <Button
            data-testid="push-grant-btn"
            disabled={busy}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void enable()}
          >
            {t('push.enableBtn')}
          </Button>
        ) : null}
        <Switch
          aria-label={t('push.heading')}
          checked={subscribed}
          disabled={busy || !state}
          id="push-alerts-switch"
          onCheckedChange={(checked) => {
            if (checked) {
              void enable();
            } else {
              void disable();
            }
          }}
        />
      </div>
    </div>
  );
}
