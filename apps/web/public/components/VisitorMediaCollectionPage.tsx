import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Grid3x3, Home, LayoutGrid, Trash2 } from 'lucide-react';
import { APP_ROUTES, appPaths } from '@album-cloud/contracts';
import {
  CloudPhotoGrid,
  type CloudPhotoItem,
} from '@/components/cloud-media-grid.js';
import { MobileInlineEmpty } from '@/components/mobile-inline-empty.js';
import { useTopBarHierarchy } from '@/components/mobile-top-bar.js';
import { Button } from '@/components/ui/button.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n, usePublicSettings } from '@/design-system.js';
import { ApiClientError } from '@/lib/api-client.js';
import { triggerBlobDownload } from '@/lib/file-sharing.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import {
  resolveInitialGridDensity,
  writeVisitorGridDensity,
  type VisitorGridDensity,
} from '@/lib/visitor-cloud-storage.js';
import { useBatchSelection } from '@/state/useBatchSelection.js';
import sharedStyles from '@/components/cloud-shared.module.css';
import styles from '../pages/PublicCloudPages.module.css';

export interface VisitorMediaCollectionEntry {
  mediaId: string;
  albumSlug: string;
  albumTitle: string;
  thumbUrl: string;
  mediaKind?: 'image' | 'video';
}

export interface VisitorMediaCollectionPageProps<
  T extends VisitorMediaCollectionEntry,
> {
  testIdPrefix: string;
  breadcrumbId: string;
  fromRoute: string;
  titleKey: string;
  countKey: string;
  emptyKey: string;
  endNoticeKey: string;
  removedToastKey: string;
  clearConfirmTitleKey: string;
  clearConfirmDescKey: string;
  clearedToastKey: string;
  enableSelectAll?: boolean;
  enableBatchDownload?: boolean;
  readItems: () => T[];
  removeItem: (mediaId: string) => T[];
  clearItems: () => void;
  getCaption: (entry: T, locale: string, timeZone: string) => string;
}

/**
 * 访客端本地媒体集合通用页（收藏 / 浏览历史共用）：
 * 统一承载密度切换、批量多选、删除/清空、可选批量下载与回跳大图页。
 */
export function VisitorMediaCollectionPage<
  T extends VisitorMediaCollectionEntry,
>({
  testIdPrefix,
  breadcrumbId,
  titleKey,
  countKey,
  emptyKey,
  endNoticeKey,
  removedToastKey,
  clearConfirmTitleKey,
  clearConfirmDescKey,
  clearedToastKey,
  enableSelectAll = false,
  enableBatchDownload = false,
  readItems,
  removeItem,
  clearItems,
  getCaption,
}: VisitorMediaCollectionPageProps<T>) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { locale, t, timeZone } = useI18n();
  const { storeName } = usePublicSettings();
  const { setHierarchy } = useTopBarHierarchy();

  const [entries, setEntries] = useState<T[]>(() => readItems());
  const [density, setDensity] = useState<VisitorGridDensity>(() =>
    resolveInitialGridDensity(null),
  );
  const [downloading, setDownloading] = useState(false);

  const entryIds = useMemo(() => entries.map((item) => item.mediaId), [entries]);
  const {
    batchMode: editMode,
    setBatchMode: setEditMode,
    selectedIds,
    toggleItem,
    toggleSelectAll,
    clearSelection,
    exitBatchMode,
  } = useBatchSelection(entryIds);

  useEffect(() => {
    setEntries(readItems());
  }, [readItems]);

  const effectiveStoreName = storeName.trim() || t('nav.rootDirectory');

  useEffect(() => {
    setHierarchy({
      breadcrumbs: [
        { id: 'root', label: effectiveStoreName, to: APP_ROUTES.home },
        { id: breadcrumbId, label: t(titleKey) },
      ],
      isPageHeading: false,
      selectionCount: editMode ? selectedIds.size : null,
    });
  }, [breadcrumbId, editMode, effectiveStoreName, selectedIds.size, setHierarchy, t, titleKey]);

  const entryById = useMemo(() => {
    const map = new Map<string, T>();
    for (const entry of entries) {
      map.set(entry.mediaId, entry);
    }
    return map;
  }, [entries]);

  const photoItems = useMemo<CloudPhotoItem[]>(
    () =>
      entries.map((entry) => ({
        id: entry.mediaId,
        thumbUrl: entry.thumbUrl,
        alt: entry.albumTitle,
        mediaKind: entry.mediaKind,
        caption: getCaption(entry, locale, timeZone),
      })),
    [entries, getCaption, locale, timeZone],
  );

  const handleToggleSelect = (item: CloudPhotoItem) => {
    toggleItem(item.id);
  };

  const handleRemoveSelected = () => {
    if (selectedIds.size === 0) return;
    let next = entries;
    for (const id of selectedIds) {
      next = removeItem(id);
    }
    setEntries(next);
    if (next.length === 0) {
      exitBatchMode();
    } else {
      clearSelection();
    }
    showToast(t(removedToastKey));
  };

  const handleBatchDownload = async () => {
    if (!enableBatchDownload || downloading || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    setDownloading(true);
    let succeeded = 0;
    let failed = 0;
    const brokenIds: string[] = [];
    try {
      for (const id of ids) {
        try {
          const blob = await publicApiGateway.downloadMedia(id);
          triggerBlobDownload(blob, `${id}.jpg`);
          succeeded += 1;
        } catch (err) {
          if (err instanceof ApiClientError && err.status === 404) {
            brokenIds.push(id);
          }
          failed += 1;
        }
      }
      if (brokenIds.length > 0) {
        let next = entries;
        for (const brokenId of brokenIds) {
          next = removeItem(brokenId);
        }
        setEntries(next);
        showToast(t('public.cloud.cleanBrokenFavorites', { count: brokenIds.length }));
      }
      if (failed > 0 && succeeded > 0) {
        showToast(
          t('public.cloud.batchDownloadPartial', { succeeded, failed }),
          { variant: 'error' },
        );
      } else if (succeeded > 0) {
        showToast(t('public.cloud.batchDownloadDone', { count: succeeded }));
      } else if (brokenIds.length === 0) {
        showToast(t('public.cloud.photoDownloadFailed'), { variant: 'error' });
      }
      clearSelection();
    } finally {
      setDownloading(false);
    }
  };

  const handleClearAll = async () => {
    if (entries.length === 0) return;
    const ok = await confirm({
      title: t(clearConfirmTitleKey),
      description: t(clearConfirmDescKey, { count: entries.length }),
      confirmLabel: t('public.cloud.clearAll'),
      variant: 'destructive',
    });
    if (!ok) return;
    clearItems();
    setEntries([]);
    exitBatchMode();
    showToast(t(clearedToastKey));
  };

  const columns: 2 | 3 = density === 'small' ? 3 : 2;

  return (
    <main
      className={`${styles.page} ${styles.pageWithBottomBar}`}
      data-testid={`${testIdPrefix}-page`}
    >
      <header className={styles.headerBar}>
        <div className={styles.headerMeta}>
          <h1 className={styles.headerTitle}>{t(titleKey)}</h1>
          <p className={styles.headerSubtitle}>
            {t(countKey, { count: entries.length })}
          </p>
        </div>

        {entries.length > 0 ? (
          <div className="flex items-center gap-2">
            <button
              aria-label={
                density === 'small'
                  ? t('public.cloud.switchToMediumGrid')
                  : t('public.cloud.switchToSmallGrid')
              }
              aria-pressed={density === 'medium'}
              className={styles.densityToggleBtn}
              data-testid={`${testIdPrefix}-density-toggle`}
              type="button"
              onClick={() => {
                const next: VisitorGridDensity = density === 'small' ? 'medium' : 'small';
                setDensity(next);
                writeVisitorGridDensity(next);
              }}
            >
              {density === 'small' ? (
                <Grid3x3 aria-hidden="true" className="size-4" strokeWidth={2} />
              ) : (
                <LayoutGrid aria-hidden="true" className="size-4" strokeWidth={2} />
              )}
            </button>
            <button
              className={styles.editActionBtn}
              data-testid={`${testIdPrefix}-edit-btn`}
              type="button"
              onClick={() => {
                if (editMode) {
                  exitBatchMode();
                } else {
                  setEditMode(true);
                  clearSelection();
                }
              }}
            >
              {editMode ? t('batch.done') : t('common.edit')}
            </button>
          </div>
        ) : null}
      </header>

      {entries.length === 0 ? (
        <MobileInlineEmpty title={t(emptyKey)} />
      ) : (
        <>
          <CloudPhotoGrid
            batchMode={editMode}
            columns={columns}
            items={photoItems}
            selectedIds={selectedIds}
            onItemClick={(item) => {
              const entry = entryById.get(item.id);
              if (entry) {
                navigate(`${appPaths.album(entry.albumSlug)}?photo=${encodeURIComponent(entry.mediaId)}`);
              }
            }}
            onToggleSelect={handleToggleSelect}
          />
          <p className={styles.listEndNotice} data-testid={`${testIdPrefix}-end-notice`}>
            {t(endNoticeKey)}
          </p>
        </>
      )}

      <div
        className={styles.bottomBar}
        data-testid={editMode ? `${testIdPrefix}-edit-bar` : `${testIdPrefix}-bottom-bar`}
      >
        <div className={styles.bottomBarLeft}>
          <button
            className={`${sharedStyles.containerIconAction} ${styles.bottomHomeBtn}`}
            data-slot="public-bottom-home"
            data-testid={`${testIdPrefix}-home-btn`}
            type="button"
            onClick={() => navigate(APP_ROUTES.home)}
          >
            <Home aria-hidden="true" className="size-5" strokeWidth={1.8} />
            <span>{t('cloud.actionBackHome')}</span>
          </button>
          {editMode ? (
            <>
            {enableSelectAll ? (
              <Button
                data-testid={`${testIdPrefix}-select-all-btn`}
                size="sm"
                type="button"
                variant="ghost"
                onClick={toggleSelectAll}
              >
                {selectedIds.size >= entries.length && entries.length > 0
                  ? t('batch.deselectAll')
                  : t('batch.selectAll')}
              </Button>
            ) : null}
            <Button
              data-testid={`${testIdPrefix}-clear-btn`}
              size="sm"
              type="button"
              variant="outline"
              onClick={() => void handleClearAll()}
            >
              {t('public.cloud.clearAll')}
            </Button>
            </>
          ) : null}
        </div>
        {editMode ? (
          <div className={styles.bottomBarRight}>
            {enableBatchDownload ? (
              <Button
                data-testid={`${testIdPrefix}-download-btn`}
                disabled={selectedIds.size === 0 || downloading}
                size="sm"
                type="button"
                variant="secondary"
                onClick={() => void handleBatchDownload()}
              >
                <Download aria-hidden="true" className="size-4" />
                <span>{t('public.cloud.batchDownload')}</span>
              </Button>
            ) : null}
            <Button
              data-testid={`${testIdPrefix}-remove-btn`}
              disabled={selectedIds.size === 0 || downloading}
              size="sm"
              type="button"
              variant="destructive"
              onClick={handleRemoveSelected}
            >
              <Trash2 aria-hidden="true" className="size-4" />
              <span>{t('public.cloud.removeSelected', { count: selectedIds.size })}</span>
            </Button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
