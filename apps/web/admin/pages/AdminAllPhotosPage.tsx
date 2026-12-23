import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Download,
  FolderPlus,
  Grid2x2,
  Grid3x3,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CloudBatchBar,
  type CloudBatchAction,
} from '@/components/cloud-batch-bar.js';
import {
  CloudPhotoGrid,
  isRecentUpload,
  type CloudPhotoItem,
} from '@/components/cloud-media-grid.js';
import { MobileInlineEmpty } from '@/components/mobile-inline-empty.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { Button } from '@/components/ui/button.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '@/design-system.js';
import { useBatchSelection } from '@/state/useBatchSelection.js';
import {
  adminApiGateway,
  type AdminAllMediaItemDto,
  type AdminDirectoryAlbumDto,
} from '@/lib/admin-api-gateway.js';
import { triggerBlobDownload } from '@/lib/file-sharing.js';
import { useAdminMediaUpload } from '../components/useAdminMediaUpload.js';
import styles from './AdminAllPhotosPage.module.css';

export type AllPhotosFilter = 'all' | 'unassigned' | 'video';

/** 按筛选标签过滤全部图片素材（全部 / 未归类 / 视频）。 */
export function filterAllMediaItems(
  items: readonly AdminAllMediaItemDto[],
  filter: AllPhotosFilter,
): AdminAllMediaItemDto[] {
  if (filter === 'video') {
    return items.filter((item) => item.kind === 'video');
  }
  if (filter === 'unassigned') {
    return items.filter((item) => (item.albumCount ?? 0) === 0);
  }
  return [...items];
}

/** 将所有照片接口条目映射为 CloudPhotoGrid 所需的纯图网格项。 */
export function mapAllMediaToCloudPhotos(
  items: readonly AdminAllMediaItemDto[],
): CloudPhotoItem[] {
  return items
    .filter((item) => item.processingStatus === 'ready')
    .map((item) => ({
      id: item.id,
      thumbUrl:
        item.urls?.thumbnail ||
        adminApiGateway.paths.mediaPreview(item.id, 'thumbnail'),
      alt: item.originalName,
      mediaKind: item.kind === 'video' ? 'video' : 'image',
      isNew: isRecentUpload(item.createdAt),
    }));
}

/**
 * 商家端「所有照片」页（V2-S4-03）：
 * 对齐 my-all-picture.jpg 与 my-all-picture-upload.jpg，提供 3 列/2 列纯图网格、灯箱大图预览、
 * 底部「批量编辑」（全选 / 添加到相册 / 移入回收站 / 完成）与「上传」菜单（照片/视频/批量上传）。
 */
export function AdminAllPhotosPage() {
  const { t } = useI18n();
  const confirm = useConfirm();

  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<AdminAllMediaItemDto[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [columns, setColumns] = useState<2 | 3>(3);
  const [activeFilter, setActiveFilter] = useState<AllPhotosFilter>('all');

  const [batchBusy, setBatchBusy] = useState(false);

  const mixedInputRef = useRef<HTMLInputElement | null>(null);

  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const [albums, setAlbums] = useState<AdminDirectoryAlbumDto[]>([]);
  const [albumsLoading, setAlbumsLoading] = useState(false);

  const [lightboxItem, setLightboxItem] = useState<{
    src: string;
    alt: string;
    mediaKind?: 'image' | 'video';
    poster?: string | null;
  } | null>(null);

  const PAGE_SIZE = 200;

  const loadMedia = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const page = await adminApiGateway.listAllMediaPage(
          { limit: PAGE_SIZE, offset: 0, sort: 'newest' },
          { signal },
        );
        if (!signal?.aborted) {
          setItems(page.items);
          setHasMore(page.hasMore);
        }
      } catch (error) {
        if (!signal?.aborted) {
          showToast(
            error instanceof Error
              ? error.message
              : t('admin.allPhotos.loadFailed'),
            { variant: 'error' },
          );
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const page = await adminApiGateway.listAllMediaPage({
        limit: PAGE_SIZE,
        offset: items.length,
        sort: 'newest',
      });
      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = page.items.filter((item) => !seen.has(item.id));
        return [...prev, ...next];
      });
      setHasMore(page.hasMore);
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.allPhotos.loadFailed'),
        { variant: 'error' },
      );
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, items.length, loadingMore, t]);

  const handleAfterAllPhotosUpload = useCallback(async () => {
    await loadMedia();
  }, [loadMedia]);

  const { progress: uploadingProgress, uploadFiles: runAllPhotosUpload } =
    useAdminMediaUpload({
      t,
      successKey: 'admin.allPhotos.uploadSuccess',
      onAfterUpload: handleAfterAllPhotosUpload,
    });

  useEffect(() => {
    const controller = new AbortController();
    void loadMedia(controller.signal);
    return () => controller.abort();
  }, [loadMedia]);

  const filteredItems = useMemo(
    () => filterAllMediaItems(items, activeFilter),
    [items, activeFilter],
  );
  const photoItems = useMemo(
    () => mapAllMediaToCloudPhotos(filteredItems),
    [filteredItems],
  );
  const photoIds = useMemo(() => photoItems.map((item) => item.id), [photoItems]);
  const {
    batchMode,
    setBatchMode,
    selectedIds,
    toggleItem,
    toggleSelectAll: handleToggleSelectAll,
    clearSelection,
    exitBatchMode,
  } = useBatchSelection(photoIds);

  const mediaById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  function handleToggleSelect(item: CloudPhotoItem) {
    toggleItem(item.id);
  }

  const handleOpenAddToAlbum = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setAlbumPickerOpen(true);
    setAlbumsLoading(true);
    try {
      const list = await adminApiGateway.listAlbums();
      setAlbums(Array.isArray(list) ? list : []);
    } catch (error) {
      setAlbums([]);
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.directory.loadFailed'),
        { variant: 'error' },
      );
    } finally {
      setAlbumsLoading(false);
    }
  }, [selectedIds.size, t]);

  async function handleConfirmAddToAlbum(targetAlbumId: string) {
    const mediaIds = Array.from(selectedIds);
    if (mediaIds.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await adminApiGateway.batchAllMedia({
        action: 'add_to_album',
        targetAlbumId,
        mediaIds,
      });
      showToast(
        t('admin.allPhotos.addedToAlbumToast', {
          count: res.addedCount ?? res.succeeded.length,
        }),
      );
      setAlbumPickerOpen(false);
      exitBatchMode();
      await loadMedia();
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }

  const handleBatchTrash = useCallback(async () => {
    const mediaIds = Array.from(selectedIds);
    if (mediaIds.length === 0 || batchBusy) return;
    const ok = await confirm({
      title: t('admin.allPhotos.trashConfirmTitle'),
      description: t('admin.allPhotos.trashConfirmDesc', {
        count: mediaIds.length,
      }),
      confirmLabel: t('common.delete'),
      variant: 'destructive',
    });
    if (!ok) return;

    setBatchBusy(true);
    try {
      const res = await adminApiGateway.batchAllMedia({
        action: 'trash',
        mediaIds,
      });
      showToast(
        t('admin.albumDetail.batchTrashed', { count: res.succeeded.length }),
      );
      exitBatchMode();
      await loadMedia();
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }, [batchBusy, confirm, exitBatchMode, loadMedia, selectedIds, t]);

  function handleUploadFiles(fileList: FileList | null) {
    void runAllPhotosUpload(fileList);
  }

  const handleBatchDownloadZip = useCallback(async () => {
    const mediaIds = Array.from(selectedIds);
    if (mediaIds.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const blob = await adminApiGateway.downloadAllMediaZip(mediaIds);
      triggerBlobDownload(blob, 'all-photos-export.zip');
      showToast(t('admin.albumDetail.batchDownloadDone', { count: mediaIds.length }));
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }, [batchBusy, selectedIds, t]);

  const batchActions: CloudBatchAction[] = useMemo(
    () => [
      {
        id: 'download-zip',
        label: t('admin.albumDetail.batchDownloadZip'),
        icon: <Download aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy,
        onClick: () => void handleBatchDownloadZip(),
      },
      {
        id: 'add-to-album',
        label: t('admin.allPhotos.addToAlbum'),
        icon: <FolderPlus aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy,
        onClick: () => void handleOpenAddToAlbum(),
      },
      {
        id: 'trash',
        label: t('common.delete'),
        icon: <Trash2 aria-hidden="true" className="size-3.5" />,
        variant: 'destructive',
        disabled: batchBusy,
        onClick: () => void handleBatchTrash(),
      },
    ],
    [batchBusy, handleBatchDownloadZip, handleBatchTrash, handleOpenAddToAlbum, t],
  );

  return (
    <section className={styles.page} data-testid="admin-all-photos-page">
      {/* 顶部工具栏：照片计数 + 密度切换（标题与返回由 MobileAppShell 统一承载） */}
      <header className={styles.headerBar}>
        <div className={styles.headerLeft}>
          <span className={styles.countPill}>{photoItems.length}</span>
        </div>

        <Button
          aria-label={t('admin.allPhotos.toggleDensity')}
          size="sm"
          type="button"
          variant="outline"
          onClick={() => setColumns((prev) => (prev === 3 ? 2 : 3))}
        >
          {columns === 3 ? (
            <Grid2x2 aria-hidden="true" className="size-4" />
          ) : (
            <Grid3x3 aria-hidden="true" className="size-4" />
          )}
          <span>
            {columns === 3
              ? t('admin.albumDetail.gridDensityMedium')
              : t('admin.albumDetail.gridDensitySmall')}
          </span>
        </Button>
      </header>

      {/* 快捷筛选标签：全部 / 未归类 / 视频 */}
      <div
        className={styles.filterTabs}
        data-testid="all-photos-filter-tabs"
        role="tablist"
      >
        {(
          [
            { id: 'all', label: t('admin.allPhotos.filterAll') },
            { id: 'unassigned', label: t('admin.allPhotos.filterUnassigned') },
            { id: 'video', label: t('admin.allPhotos.filterVideo') },
          ] as const
        ).map((tab) => {
          const active = activeFilter === tab.id;
          return (
            <button
              key={tab.id}
              aria-selected={active}
              className={`${styles.filterTabBtn} ${
                active ? styles.filterTabBtnActive : ''
              }`}
              data-testid={`all-photos-filter-${tab.id}`}
              role="tab"
              type="button"
              onClick={() => {
                setActiveFilter(tab.id);
                clearSelection();
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {uploadingProgress ? (
        <div className={styles.uploadBanner} role="status">
          <span>
            {t('admin.albumDetail.uploadingProgress', {
              current: uploadingProgress.current,
              total: uploadingProgress.total,
            })}
          </span>
        </div>
      ) : null}

      {loading ? (
        <MobileInlineLoading label={t('common.loading')} variant="cards" />
      ) : photoItems.length === 0 ? (
        <MobileInlineEmpty
          description={
            activeFilter === 'all'
              ? t('admin.allPhotos.emptySubtitle')
              : t('admin.allPhotos.filterEmpty')
          }
          title={
            activeFilter === 'all'
              ? t('admin.allPhotos.emptyTitle')
              : t('admin.allPhotos.filterEmpty')
          }
        />
      ) : (
        <>
          <CloudPhotoGrid
            batchMode={batchMode}
            columns={columns}
            items={photoItems}
            selectedIds={selectedIds}
            onItemClick={(item) => {
              const found = mediaById.get(item.id);
              const isVideo = (found?.kind ?? item.mediaKind) === 'video';
              setLightboxItem({
                src: isVideo
                  ? found?.urls?.original ||
                    adminApiGateway.paths.mediaPreview(item.id, 'original')
                  : found?.urls?.medium ||
                    adminApiGateway.paths.mediaPreview(item.id, 'medium'),
                alt: found?.originalName || item.alt || '',
                mediaKind: isVideo ? 'video' : 'image',
                poster: isVideo
                  ? found?.urls?.thumbnail ||
                    adminApiGateway.paths.mediaPreview(item.id, 'thumbnail')
                  : null,
              });
            }}
            onToggleSelect={handleToggleSelect}
          />
          {hasMore ? (
            <div className="flex justify-center py-4">
              <Button
                data-testid="admin-all-photos-load-more"
                disabled={loadingMore}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? t('common.loadingMore') : t('common.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {/* 隐藏的原生文件选择器（直唤系统多选照片/MP4视频，对齐 F2-009） */}
      <input
        ref={mixedInputRef}
        accept="image/*,video/mp4"
        className="sr-only"
        multiple
        type="file"
        onChange={(e) => {
          void handleUploadFiles(e.target.files);
          e.currentTarget.value = '';
        }}
      />

      {/* 底部操作栏：普通模式（批量编辑 + 上传） / 批量模式（CloudBatchBar） */}
      {batchMode ? (
        <CloudBatchBar
          actions={batchActions}
          selectedCount={selectedIds.size}
          totalCount={photoItems.length}
          onDone={exitBatchMode}
          onToggleSelectAll={handleToggleSelectAll}
        />
      ) : (
        <div
          aria-label={t('admin.allPhotos.actionsAria')}
          className={styles.bottomBar}
          data-testid="admin-all-photos-bottom-bar"
          role="region"
        >
          <Button
            data-testid="admin-all-photos-batch-btn"
            disabled={photoItems.length === 0}
            type="button"
            variant="outline"
            onClick={() => setBatchMode(true)}
          >
            <CheckSquare aria-hidden="true" className="size-4" />
            <span>{t('cloud.batchEdit')}</span>
          </Button>
          <Button
            data-testid="admin-all-photos-upload-btn"
            disabled={Boolean(uploadingProgress)}
            type="button"
            onClick={() => mixedInputRef.current?.click()}
          >
            <Upload aria-hidden="true" className="size-4" />
            <span>
              {uploadingProgress
                ? t('admin.albumDetail.uploadingShort')
                : t('admin.albumDetail.actionUpload')}
            </span>
          </Button>
        </div>
      )}

      {/* 目标相册选择弹窗（添加到相册） */}
      <Dialog open={albumPickerOpen} onOpenChange={setAlbumPickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('admin.allPhotos.addToAlbumTitle')}</DialogTitle>
            <DialogDescription>
              {t('admin.albumDetail.pickerDesc', { count: selectedIds.size })}
            </DialogDescription>
          </DialogHeader>
          {albumsLoading ? (
            <MobileInlineLoading label={t('common.loading')} variant="list" />
          ) : albums.length === 0 ? (
            <p className="m-0 py-4 text-center text-sm text-muted-foreground">
              {t('admin.albumDetail.noOtherAlbums')}
            </p>
          ) : (
            <div className={styles.albumPickerList}>
              {albums.map((album) => (
                <button
                  key={album.id}
                  className={styles.albumPickerItem}
                  disabled={batchBusy}
                  type="button"
                  onClick={() => void handleConfirmAddToAlbum(album.id)}
                >
                  <span className="truncate font-medium">{album.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('admin.me.allPhotosCount', { count: album.mediaCount })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 灯箱预览 */}
      <ImageLightbox
        alt={lightboxItem?.alt}
        mediaKind={lightboxItem?.mediaKind}
        open={lightboxItem !== null}
        poster={lightboxItem?.poster}
        src={lightboxItem?.src}
        onOpenChange={(open) => {
          if (!open) setLightboxItem(null);
        }}
      />
    </section>
  );
}

export default AdminAllPhotosPage;
