import styles from './mobile-inline-empty.module.css';

export function MobileInlineEmpty({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <section aria-label={title} className={styles.empty}>
      <span aria-hidden="true" className={styles.icon}>
        ◇
      </span>
      <h2>{title}</h2>
      {description ? <p>{description}</p> : null}
    </section>
  );
}
