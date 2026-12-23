import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';

import { Button } from './components/ui/button.js';
import { CloseButton } from './components/ui/close-button.js';
import { useI18n } from './design-system.js';
import { readRoleItem, writeRoleItem } from './lib/role-storage.js';
import styles from './pwa.module.css';

// Chrome/Edge 触发的原生物理安装事件接口定义
interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  prompt: () => Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// 按角色隔离（ac:user:pwa-install-dismissed / ac:admin:pwa-install-dismissed），两端独立计算 7 天静默期
const DISMISS_STORAGE_NAME = 'pwa-install-dismissed';
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

function isIosSafari(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  // 排除 iOS 上已处于独立窗口或其内置它壳（如 Chrome CriOS / Firefox FxiOS 不支持 Safari 添加主屏）
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

function isInstallDismissedRecently(): boolean {
  const raw = readRoleItem(DISMISS_STORAGE_NAME);
  if (!raw) return false;
  const until = Number(raw);
  return Number.isFinite(until) && until > Date.now();
}

function saveInstallDismissed(): void {
  writeRoleItem(DISMISS_STORAGE_NAME, String(Date.now() + DISMISS_TTL_MS));
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener(
    'load',
    () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' });
    },
    { once: true },
  );
}

export function PwaStatus() {
  const { t } = useI18n();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(
    null,
  );
  const [showIosGuide, setShowIosGuide] = useState(false);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  useEffect(() => {
    if (isStandaloneMode() || isInstallDismissedRecently()) return;

    if (isIosSafari()) {
      setShowIosGuide(true);
    }

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };

    const clearPrompt = () => {
      setInstallPrompt(null);
      setShowIosGuide(false);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', clearPrompt);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', clearPrompt);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome !== 'accepted') {
      saveInstallDismissed();
    }
    setInstallPrompt(null);
  };

  const handleDismiss = () => {
    saveInstallDismissed();
    setInstallPrompt(null);
    setShowIosGuide(false);
  };

  if (!online) {
    return (
      <aside aria-live="polite" className={styles.notice}>
        <div>{t('common.offlineNotice')}</div>
      </aside>
    );
  }

  if (installPrompt || showIosGuide) {
    return (
      <aside
        aria-live="polite"
        className={styles.notice}
        data-testid="pwa-install-banner"
      >
        <div className={styles.installCard}>
          <img
            alt=""
            className={styles.installIcon}
            height={32}
            src="/icons/icon-192.png"
            width={32}
          />
          <div className={styles.installMeta}>
            <div className={styles.installTitle}>{t('pwa.installTitle')}</div>
            <div className={styles.installDesc}>
              {installPrompt ? t('pwa.installDesc') : t('pwa.iosGuide')}
            </div>
          </div>
          {installPrompt ? (
            <Button
              data-testid="pwa-install-btn"
              size="sm"
              type="button"
              onClick={() => void handleInstallClick()}
            >
              <Download aria-hidden="true" />
              {t('pwa.installBtn')}
            </Button>
          ) : null}
          <CloseButton
            label={t('pwa.dismissInstall')}
            size="sm"
            surface="subtle"
            onClick={handleDismiss}
          />
        </div>
      </aside>
    );
  }

  return null;
}
