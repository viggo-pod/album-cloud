import styles from './mobile-inline-loading.module.css';

export type MobileSkeletonVariant = 'cards' | 'list' | 'dashboard' | 'form';

export function MobileInlineLoading({
  label,
  variant = 'cards',
}: {
  label: string;
  variant?: MobileSkeletonVariant;
}) {
  return (
    <div aria-busy="true" aria-label={label} className={styles.loading} role="status">
      {variant === 'dashboard' ? (
        <>
          <div aria-hidden="true" className={styles.skeletonMetrics}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className={styles.skeletonMetricTile}>
                <span className={styles.lineShort} />
                <span className={styles.line} />
              </div>
            ))}
          </div>
          <div aria-hidden="true" className={styles.skeletonQuickGrid}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <span key={i} className={styles.pill} />
            ))}
          </div>
        </>
      ) : variant === 'list' ? (
        <div aria-hidden="true" className={styles.skeletonList}>
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.skeletonRow}>
              <span className={styles.line} />
              <span className={styles.lineShort} />
              <div className={styles.skeletonRowActions}>
                <span className={styles.pillSmall} />
                <span className={styles.pillSmall} />
              </div>
            </div>
          ))}
        </div>
      ) : variant === 'form' ? (
        <div aria-hidden="true" className={styles.skeletonForm}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={styles.skeletonField}>
              <span className={styles.lineShort} />
              <span className={styles.inputBox} />
            </div>
          ))}
          <span className={styles.pill} />
        </div>
      ) : (
        <div aria-hidden="true" className={styles.skeletonGrid}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={styles.skeletonCard}>
              <span className={styles.thumb} />
              <span className={styles.line} />
              <span className={styles.lineShort} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
