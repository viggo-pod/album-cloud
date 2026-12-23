// 独立按需加载的 Cookie 与隐私合规横幅组件，避免耦合首屏 social 主包
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button.js';
import { CloseButton } from '@/components/ui/close-button.js';
import { useI18n } from '../design-system.js';
import { isAdminPathname } from '@album-cloud/contracts';
import styles from '../../public/features/social.module.css';

export const COOKIE_PREF_KEY = 'ac_cookie_consent_v1';

export function CookieConsentBanner() {
  const { pathname } = useLocation();
  const { t } = useI18n();
  const [visible, setVisible] = useState(() => {
    try {
      return !localStorage.getItem(COOKIE_PREF_KEY);
    } catch {
      return true;
    }
  });
  const [analyticsAccepted, setAnalyticsAccepted] = useState(false);

  useEffect(() => {
    const onReset = () => {
      setAnalyticsAccepted(false);
      setVisible(true);
    };
    window.addEventListener('album-cloud:cookie-reset', onReset);
    return () =>
      window.removeEventListener('album-cloud:cookie-reset', onReset);
  }, []);

  if (!visible || isAdminPathname(pathname)) {
    return null;
  }

  function save(analytics: boolean) {
    try {
      localStorage.setItem(
        COOKIE_PREF_KEY,
        JSON.stringify({
          essential: true,
          analytics,
          updatedAt: new Date().toISOString(),
        }),
      );
    } catch {
      // 无痕模式或配额限制时忽略
    }
    setVisible(false);
  }

  return (
    <aside
      aria-label={t('cookie.regionLabel')}
      className={styles.cookieBanner}
    >
      <div className={styles.cookieHeader}>
        <strong className={styles.cookieTitle}>
          {t('cookie.title')}
        </strong>
        <CloseButton
          label={t('cookie.close')}
          size="sm"
          surface="subtle"
          onClick={() => save(false)}
        />
      </div>
      <p className={styles.cookieBody}>
        {t('cookie.body')}
      </p>
      <label className={styles.cookieCheck}>
        <input
          checked={analyticsAccepted}
          className="size-4 shrink-0 accent-primary"
          type="checkbox"
          onChange={(e) => setAnalyticsAccepted(e.target.checked)}
        />
        <span>
          {t('cookie.allowAnalytics')}
        </span>
      </label>
      <div className="flex flex-wrap gap-1.5">
        <Button className="px-2.5 text-xs" size="sm" type="button" variant="outline" onClick={() => save(false)}>
          {t('cookie.rejectNonEssential')}
        </Button>
        <Button
          className="px-2.5 text-xs"
          size="sm"
          type="button"
          variant="secondary"
          onClick={() => save(analyticsAccepted)}
        >
          {t('cookie.savePreferences')}
        </Button>
        <Button className="px-2.5 text-xs" size="sm" type="button" onClick={() => save(true)}>
          {t('cookie.acceptAll')}
        </Button>
      </div>
    </aside>
  );
}

export default CookieConsentBanner;
