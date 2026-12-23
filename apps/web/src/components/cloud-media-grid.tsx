import { Link } from 'react-router-dom';
import {
  Check,
  Folder,
  Image as ImageIcon,
  Lock,
  Pin,
  Play,
} from 'lucide-react';
import { useI18n } from '@/design-system.js';
import { distributeMasonryColumns } from './cloud-masonry.js';
import styles from './cloud-shared.module.css';

/** 判断资源是否为近期新上传（默认 72 小时内），用于展示「新」角标。 */
export function isRecentUpload(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
  windowHours: number = 72,
): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  const diff = nowMs - ts;
  return diff >= 0 && diff <= windowHours * 3_600_000;
}

export interface FolderCountSummary {
  subfolderCount?: number | null;
  albumCount?: number | null;
}

type TranslateFn = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** 统一格式化文件夹内子目录与相册数量（供目录树右侧元信息与卡片副标题复用，兼容单复数）。 */
export function formatFolderCounts(
  counts: FolderCountSummary,
  t: TranslateFn,
): string {
  const subfolders = Math.max(0, Number(counts.subfolderCount ?? 0));
  const albums = Math.max(0, Number(counts.albumCount ?? 0));
  const parts: string[] = [];

  if (subfolders > 0) {
    parts.push(
      t(
        subfolders === 1
          ? 'cloud.folderSubfoldersOne'
          : 'cloud.folderSubfoldersMany',
        { count: subfolders },
      ),
    );
  }
  if (albums > 0) {
    parts.push(
      t(albums === 1 ? 'cloud.folderAlbumsOne' : 'cloud.folderAlbumsMany', {
        count: albums,
      }),
    );
  }

  return parts.join(' · ');
}

/** 统一格式化文件夹卡片副标题，始终保留「文件夹」类型标识避免与相册混淆。 */
export function formatFolderSubtitle(
  counts: FolderCountSummary,
  t: TranslateFn,
): string {
  const details = formatFolderCounts(counts, t);
  if (!details) return t('cloud.folderLabel');
  return t('cloud.folderSummary', { details });
}

export interface CloudContainerItem {
  id: string;
  kind: 'folder' | 'album';
  title: string;
  subtitle: string;
  coverUrl?: string | null;
  to?: string;
  pinned?: boolean;
  isPrivate?: boolean;
  isNew?: boolean;
}

export interface CloudContainerGridProps {
  items: readonly CloudContainerItem[];
  density?: 'large' | 'medium';
  batchMode?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (item: CloudContainerItem) => void;
  onItemClick?: (item: CloudContainerItem) => void;
}

/**
 * 2 列正方形圆角卡片容器网格（F2-002 / F2-003 / F2-011）：
 * 上 1:1 圆角封面 + 下左对齐粗体名称与次级统计；支持批量模式右上角复选框。
 */
export function CloudContainerGrid({
  items,
  density = 'large',
  batchMode = false,
  selectedIds,
  onToggleSelect,
  onItemClick,
}: CloudContainerGridProps) {
  const { t } = useI18n();

  return (
    <div
      className={`${styles.containerGrid} ${
        density === 'medium' ? styles.containerGridMedium : ''
      }`}
      data-density={density}
      data-testid="cloud-container-grid"
    >
      {items.map((item) => {
        const selected = Boolean(selectedIds?.has(item.id));
        const cardClassName = `${styles.containerCard} ${selected ? styles.containerCardSelected : ''}`;

        const inner = (
          <>
            <div className={styles.containerCover}>
              {item.coverUrl ? (
                <img
                  alt={item.title}
                  className={styles.containerCoverImg}
                  loading="lazy"
                  src={item.coverUrl}
                />
              ) : (
                <div className={styles.containerPlaceholder}>
                  {item.kind === 'folder' ? (
                    <Folder aria-hidden="true" className="size-9 opacity-70" strokeWidth={1.6} />
                  ) : (
                    <ImageIcon aria-hidden="true" className="size-8 opacity-65" strokeWidth={1.6} />
                  )}
                </div>
              )}

              {item.pinned || item.isPrivate || item.isNew ? (
                <div className={styles.containerBadges}>
                  {item.pinned ? (
                    <span className={styles.cornerPill}>
                      <Pin aria-hidden="true" className="size-3" />
                      <span>{t('cloud.pinBadge')}</span>
                    </span>
                  ) : null}
                  {item.isNew ? (
                    <span
                      className={styles.newCornerPill}
                      data-testid="cloud-new-badge"
                    >
                      {t('cloud.newBadge')}
                    </span>
                  ) : null}
                  {item.isPrivate ? (
                    <span className={styles.cornerPill}>
                      <Lock aria-hidden="true" className="size-3" />
                      <span>{t('cloud.privateLock')}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {batchMode ? (
                <span
                  aria-hidden="true"
                  className={`${styles.selectCheckbox} ${selected ? styles.selectCheckboxChecked : ''}`}
                  data-testid={`cloud-container-check-${item.id}`}
                >
                  {selected ? <Check className="size-3.5" strokeWidth={2.6} /> : null}
                </span>
              ) : null}
            </div>

            <div className={styles.containerMeta}>
              <span className={styles.containerTitle}>{item.title}</span>
              <span className={styles.containerStats}>
                {item.kind === 'folder' ? (
                  <Folder aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
                ) : null}
                <span className="truncate">{item.subtitle}</span>
              </span>
            </div>
          </>
        );

        if (batchMode || !item.to) {
          return (
            <button
              key={`${item.kind}-${item.id}`}
              aria-label={
                batchMode ? t('cloud.selectItem', { name: item.title }) : item.title
              }
              aria-pressed={batchMode ? selected : undefined}
              className={cardClassName}
              data-kind={item.kind}
              data-slot="cloud-container-card"
              data-testid={`cloud-container-card-${item.id}`}
              type="button"
              onClick={() => {
                if (batchMode) {
                  onToggleSelect?.(item);
                } else {
                  onItemClick?.(item);
                }
              }}
            >
              {inner}
            </button>
          );
        }

        return (
          <Link
            key={`${item.kind}-${item.id}`}
            className={cardClassName}
            data-kind={item.kind}
            data-testid={`cloud-container-card-${item.id}`}
            to={item.to}
            onClick={() => onItemClick?.(item)}
          >
            {inner}
          </Link>
        );
      })}
    </div>
  );
}

export interface CloudPhotoItem {
  id: string;
  thumbUrl: string;
  alt?: string;
  width?: number | null;
  height?: number | null;
  mediaKind?: 'image' | 'video';
  durationLabel?: string | null;
  caption?: string | null;
  isNew?: boolean;
}

export interface CloudPhotoDateGroup {
  dateLabel: string;
  items: readonly CloudPhotoItem[];
}

export interface CloudPhotoGridProps {
  columns: number;
  layout?: 'square' | 'masonry';
  items?: readonly CloudPhotoItem[];
  groups?: readonly CloudPhotoDateGroup[];
  batchMode?: boolean;
  selectedIds?: ReadonlySet<string>;
  flush?: boolean;
  onToggleSelect?: (item: CloudPhotoItem) => void;
  onItemClick?: (item: CloudPhotoItem) => void;
}

/**
 * 2 列（中图）/ 3 列（小图）无文字覆盖纯图正方形网格（F2-004 / F2-009 / F2-012 / F2-014）：
 * 支持按日期分组或平铺展示；支持历史页下标日期时间 caption 与批量模式复选框。
 */
export function CloudPhotoGrid({
  columns,
  layout = 'square',
  items,
  groups,
  batchMode = false,
  selectedIds,
  flush = false,
  onToggleSelect,
  onItemClick,
}: CloudPhotoGridProps) {
  const { t } = useI18n();
  const safeColumns = Math.max(1, Math.floor(columns));
  const isMasonry = layout === 'masonry';
  const gridClass = `${styles.photoGrid} ${
    safeColumns === 2 ? styles.photoGridCols2 : styles.photoGridCols3
  } ${flush ? styles.photoGridFlush : ''}`;
  const masonryGridClass = `${styles.photoMasonryGrid} ${
    safeColumns === 2 ? styles.photoMasonryGridCols2 : ''
  } ${flush ? styles.photoMasonryGridFlush : ''}`;

  const renderTile = (item: CloudPhotoItem, masonryAspectRatio?: string) => {
    const selected = Boolean(selectedIds?.has(item.id));
    const label = item.alt || item.id;

    return (
      <div key={item.id} className={styles.photoTileWrap}>
        <button
          aria-label={batchMode ? t('cloud.selectItem', { name: label }) : label}
          aria-pressed={batchMode ? selected : undefined}
          className={`${styles.photoTile} ${
            masonryAspectRatio ? styles.photoTileMasonry : ''
          } ${flush ? styles.photoTileFlush : ''} ${
            selected ? styles.photoTileSelected : ''
          }`}
          data-slot="cloud-photo-tile"
          data-testid={`cloud-photo-tile-${item.id}`}
          style={masonryAspectRatio ? { aspectRatio: masonryAspectRatio } : undefined}
          type="button"
          onClick={() => {
            if (batchMode) {
              onToggleSelect?.(item);
            } else {
              onItemClick?.(item);
            }
          }}
        >
          <img
            alt={item.alt ?? ''}
            className={styles.photoTileImg}
            decoding="async"
            loading="lazy"
            src={item.thumbUrl}
          />

          {item.isNew ? (
            <span
              className={styles.photoNewCornerBadge}
              data-testid="cloud-photo-new-badge"
            >
              {t('cloud.newBadge')}
            </span>
          ) : null}

          {item.mediaKind === 'video' ? (
            <span className={styles.videoCornerBadge}>
              <Play aria-hidden="true" className="size-2.5 fill-current" />
              <span>{item.durationLabel || t('cloud.videoBadge')}</span>
            </span>
          ) : null}

          {batchMode ? (
            <span
              aria-hidden="true"
              className={`${styles.selectCheckbox} ${selected ? styles.selectCheckboxChecked : ''}`}
              data-testid={`cloud-photo-check-${item.id}`}
            >
              {selected ? <Check className="size-3.5" strokeWidth={2.6} /> : null}
            </span>
          ) : null}
        </button>

        {item.caption ? (
          <span
            className={styles.photoCaption}
            data-testid={`cloud-photo-caption-${item.id}`}
          >
            {item.caption}
          </span>
        ) : null}
      </div>
    );
  };

  const renderPhotoList = (list: readonly CloudPhotoItem[]) => {
    if (isMasonry) {
      const distributed = distributeMasonryColumns(list, safeColumns);
      return (
        <div
          className={masonryGridClass}
          data-columns={safeColumns}
          data-layout="masonry"
        >
          {distributed.map((colEntries, colIdx) => (
            <div
              key={colIdx}
              className={styles.photoMasonryColumn}
              data-testid={`cloud-masonry-col-${colIdx}`}
            >
              {colEntries.map((entry) =>
                renderTile(entry.item, entry.aspectRatio),
              )}
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className={gridClass}>
        {list.map((item) => renderTile(item))}
      </div>
    );
  };

  if (groups && groups.length > 0) {
    return (
      <div
        data-columns={safeColumns}
        data-layout={layout}
        data-testid="cloud-photo-grid-grouped"
      >
        {groups.map((group) => (
          <section
            key={group.dateLabel}
            className={`${styles.photoGroupSection} ${
              flush ? styles.photoGroupSectionFlush : ''
            }`}
          >
            <h2 className={styles.photoGroupHeading}>{group.dateLabel}</h2>
            {renderPhotoList(group.items)}
          </section>
        ))}
      </div>
    );
  }

  if (isMasonry) {
    const distributed = distributeMasonryColumns(items ?? [], safeColumns);
    return (
      <div
        className={masonryGridClass}
        data-columns={safeColumns}
        data-layout="masonry"
        data-testid="cloud-photo-grid"
      >
        {distributed.map((colEntries, colIdx) => (
          <div
            key={colIdx}
            className={styles.photoMasonryColumn}
            data-testid={`cloud-masonry-col-${colIdx}`}
          >
            {colEntries.map((entry) =>
              renderTile(entry.item, entry.aspectRatio),
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className={gridClass}
      data-columns={safeColumns}
      data-layout={layout}
      data-testid="cloud-photo-grid"
    >
      {(items ?? []).map((item) => renderTile(item))}
    </div>
  );
}
