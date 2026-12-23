import { Link } from 'react-router-dom';
import {
  ArrowDownUp,
  ChevronRight,
  Clock,
  FileText,
  Heart,
  MessageCircle,
  ShieldCheck,
} from 'lucide-react';
import { appPaths } from '@album-cloud/contracts';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { PushPreferences } from '@/components/push-preferences.js';
import { useI18n, usePublicSettings } from '@/design-system.js';
import { LegalFilingNumbers } from '../pages/shared.js';
import styles from '../pages/PublicCloudPages.module.css';

export interface VisitorMoreDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showContactMerchant?: boolean;
  onOpenContactMerchant?: () => void;
  sortOrder?: 'desc' | 'asc';
  onToggleSortOrder?: () => void;
}

/**
 * 访客端顶部「更多」菜单抽屉（F2-011 / F2-012）：
 * 收纳非阻塞 Web Push「订阅提醒」开关、本地「我的收藏」「浏览历史」「联系商家」入口，
 * 以及《服务条款》《隐私政策》与备案号展示，严格零登录/注册/注销/个人云相册 UI。
 */
export function VisitorMoreDrawer({
  open,
  onOpenChange,
  showContactMerchant = false,
  onOpenContactMerchant,
  sortOrder,
  onToggleSortOrder,
}: VisitorMoreDrawerProps) {
  const { t } = useI18n();
  const { legalCompliance } = usePublicSettings();
  const hasFilingNumbers = Boolean(
    legalCompliance.icpFilingNumber?.trim() ||
      legalCompliance.policeFilingNumber?.trim(),
  );

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        aria-label={t('public.cloud.moreMenuTitle')}
        data-testid="visitor-more-drawer"
      >
        <DrawerHeader>
          <DrawerTitle>{t('public.cloud.moreMenuTitle')}</DrawerTitle>
          <DrawerDescription>{t('public.cloud.moreMenuDesc')}</DrawerDescription>
        </DrawerHeader>

        <div className={styles.moreDrawerBody}>
          <div className={styles.moreSectionCard} data-testid="visitor-more-push-card">
            <PushPreferences />
          </div>

          <div className={styles.moreSectionCard}>
            <nav aria-label={t('public.cloud.moreMenuTitle')} className={styles.moreNavList}>
              <Link
                className={styles.moreNavItem}
                data-testid="visitor-more-favorites-link"
                to={appPaths.favorites()}
                onClick={() => onOpenChange(false)}
              >
                <span className={styles.moreNavLabel}>
                  <Heart aria-hidden="true" className="size-4 text-primary" />
                  <span>{t('public.cloud.myFavorites')}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>

              <Link
                className={styles.moreNavItem}
                data-testid="visitor-more-history-link"
                to={appPaths.history()}
                onClick={() => onOpenChange(false)}
              >
                <span className={styles.moreNavLabel}>
                  <Clock aria-hidden="true" className="size-4 text-primary" />
                  <span>{t('public.cloud.viewHistory')}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>

              {sortOrder && onToggleSortOrder ? (
                <button
                  className={styles.moreNavItem}
                  data-slot="more-nav-item"
                  data-testid="visitor-more-sort-btn"
                  type="button"
                  onClick={() => {
                    onToggleSortOrder();
                    onOpenChange(false);
                  }}
                >
                  <span className={styles.moreNavLabel}>
                    <ArrowDownUp aria-hidden="true" className="size-4 text-primary" />
                    <span>{t('public.cloud.sortOrderLabel')}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {sortOrder === 'desc'
                      ? t('public.cloud.sortOrderDesc')
                      : t('public.cloud.sortOrderAsc')}
                  </span>
                </button>
              ) : null}

              {showContactMerchant && onOpenContactMerchant ? (
                <button
                  className={styles.moreNavItem}
                  data-slot="more-nav-item"
                  data-testid="visitor-more-contact-btn"
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenContactMerchant();
                  }}
                >
                  <span className={styles.moreNavLabel}>
                    <MessageCircle aria-hidden="true" className="size-4 text-primary" />
                    <span>{t('cloud.contactDrawerTitle')}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                </button>
              ) : null}
            </nav>
          </div>

          <div className={styles.moreSectionCard} data-testid="visitor-more-legal-card">
            <nav aria-label={t('store.terms')} className={styles.moreNavList}>
              <Link
                className={styles.moreNavItem}
                data-testid="visitor-more-terms-link"
                to={appPaths.terms()}
                onClick={() => onOpenChange(false)}
              >
                <span className={styles.moreNavLabel}>
                  <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
                  <span>{t('store.terms')}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>

              <Link
                className={styles.moreNavItem}
                data-testid="visitor-more-privacy-link"
                to={appPaths.privacy()}
                onClick={() => onOpenChange(false)}
              >
                <span className={styles.moreNavLabel}>
                  <ShieldCheck aria-hidden="true" className="size-4 text-muted-foreground" />
                  <span>{t('store.privacy')}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>
            </nav>

            {hasFilingNumbers ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                <LegalFilingNumbers
                  icpFilingNumber={legalCompliance.icpFilingNumber}
                  policeFilingNumber={legalCompliance.policeFilingNumber}
                />
              </div>
            ) : null}
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
