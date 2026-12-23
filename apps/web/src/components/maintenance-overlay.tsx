import { useEffect, useState } from 'react';
import { Wrench } from 'lucide-react';

import { useI18n } from '../design-system.js';
import {
  API_MAINTENANCE_EVENT,
  installMaintenanceFetchInterceptor,
} from '../lib/api-client.js';

// 全局 502 系统维护全屏蒙版：当任意 API 请求返回 502 时立即锁屏提示
export function MaintenanceOverlay() {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    installMaintenanceFetchInterceptor();
    const handleMaintenance = () => {
      setVisible(true);
    };
    window.addEventListener(API_MAINTENANCE_EVENT, handleMaintenance);
    return () => {
      window.removeEventListener(API_MAINTENANCE_EVENT, handleMaintenance);
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      aria-modal="true"
      className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-background/95 px-6 text-center backdrop-blur-sm"
      data-testid="maintenance-overlay"
      role="alertdialog"
    >
      <div className="flex max-w-sm flex-col items-center gap-4 rounded-[var(--ac-panel-radius)] border border-border bg-card p-8 shadow-[var(--ac-shadow-md)]">
        <div className="flex h-14 w-14 items-center justify-center rounded-[var(--ac-pill-radius)] bg-[var(--ac-status-warning-bg)] text-[var(--ac-status-warning)]">
          <Wrench className="h-7 w-7" />
        </div>
        <div className="space-y-2">
          <h2 className="m-0 text-lg font-semibold text-foreground">
            {t('common.maintenance.title')}
          </h2>
          <p className="m-0 text-sm text-muted-foreground">
            {t('common.maintenance.desc')}
          </p>
        </div>
        <button
          className="inline-flex h-10 items-center justify-center rounded-[var(--ac-pill-radius)] bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          onClick={() => window.location.reload()}
          type="button"
        >
          {t('common.maintenance.refresh')}
        </button>
      </div>
    </div>
  );
}
