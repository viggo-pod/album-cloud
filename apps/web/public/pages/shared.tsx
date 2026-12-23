import { ArrowLeft, Package } from 'lucide-react';
import { Link } from 'react-router-dom';
import { APP_ROUTES } from '@album-cloud/contracts';

import { MobileAppShell } from '@/components/mobile-app-shell.js';
import { Button } from '@/components/ui/button.js';
import { Card } from '@/components/ui/card.js';
import { useI18n } from '@/design-system.js';
import styles from '../features/public.module.css';

export function PublicMobileLoadingState({
  label,
  variant = 'album',
}: {
  label: string;
  variant?: 'album' | 'product' | 'order' | 'share';
}) {
  if (variant === 'product') {
    return (
      <div aria-busy="true" aria-label={label} className={styles.loadingState} role="status">
        <span aria-hidden="true" className={styles.skeletonButtonPill} />
        <span aria-hidden="true" className={styles.loadingImage} />
        <span aria-hidden="true" className={styles.loadingLine} />
        <span aria-hidden="true" className={styles.loadingLineShort} />
        <div aria-hidden="true" className={styles.skeletonDetailActions}>
          <span className={styles.skeletonButtonPill} />
          <span className={styles.skeletonButtonPill} />
        </div>
      </div>
    );
  }
  if (variant === 'order' || variant === 'share') {
    return (
      <div aria-busy="true" aria-label={label} className={styles.card} role="status">
        <span aria-hidden="true" className={styles.skeletonButtonPill} />
        <span aria-hidden="true" className={styles.loadingLine} />
        <span aria-hidden="true" className={styles.loadingLineShort} />
        <span aria-hidden="true" className={styles.loadingLine} />
      </div>
    );
  }
  return (
    <div aria-busy="true" aria-label={label} className={styles.loadingState} role="status">
      <span aria-hidden="true" className={styles.skeletonButtonPill} />
      <span aria-hidden="true" className={styles.loadingLine} />
      <span aria-hidden="true" className={styles.loadingLineShort} />
      <section aria-hidden="true" className={styles.catalogLoading}>
        {[0, 1].map((index) => (
          <div className={styles.catalogLoadingCard} key={index}>
            <span className={styles.catalogLoadingImage} />
            <span className={styles.catalogLoadingLine} />
            <span className={styles.catalogLoadingLineShort} />
          </div>
        ))}
      </section>
    </div>
  );
}

export function PublicMobileShell() {
  return <MobileAppShell mode="public" />;
}

export function ErrorState({ message }: { message: string }) {
  const { t } = useI18n();
  return (
    <main className={`${styles.page} @container`}>
      <Card
        className="mx-auto mt-4 flex max-w-md flex-col items-center gap-3 p-7 text-center"
        role="alert"
      >
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Package className="size-6" />
        </div>
        <h1 className="ac-display-heading m-0 text-xl text-foreground">
          {t('common.contentUnavailable')}
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{message}</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button asChild size="sm">
            <Link to={APP_ROUTES.home}>
              <ArrowLeft className="size-4" />
              {t('common.backToStore')}
            </Link>
          </Button>
        </div>
      </Card>
    </main>
  );
}

export function LegalFilingNumbers({
  icpFilingNumber,
  policeFilingNumber,
}: {
  icpFilingNumber?: string | null;
  policeFilingNumber?: string | null;
}) {
  const icp = icpFilingNumber?.trim() || null;
  const police = policeFilingNumber?.trim() || null;
  if (!icp && !police) return null;
  return (
    <>
      {icp ? <span data-testid="legal-icp-filing">{icp}</span> : null}
      {police ? <span data-testid="legal-police-filing">{police}</span> : null}
    </>
  );
}
