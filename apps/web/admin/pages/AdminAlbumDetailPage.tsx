import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  APP_ROUTES,
  appPaths,
  resolveLocalizedText,
  type AlbumMediaBatchAction,
} from '@album-cloud/contracts';
import {
  Copy,
  Download,
  FolderInput,
  ImagePlus,
  Trash2,
} from 'lucide-react';
import {
  CloudBatchBar,
  type CloudBatchAction,
} from '@/components/cloud-batch-bar.js';
import { CloudErrorState } from '@/components/cloud-error-state.js';
import sharedStyles from '@/components/cloud-shared.module.css';
import {
  CloudPhotoGrid,
  isRecentUpload,
  type CloudPhotoDateGroup,
  type CloudPhotoItem,
} from '@/components/cloud-media-grid.js';
import {
  CloudShareDrawer,
  type CloudShareTarget,
} from '@/components/cloud-share-drawer.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import {
  useTopBarHierarchy,
  type TopBarBreadcrumbItem,
} from '@/components/mobile-top-bar.js';
import { Button } from '@/components/ui/button.js';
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
  type AdminAlbumDetailDto,
  type AdminAlbumItemDto,
  type AdminAllMediaItemDto,
  type AdminDirectoryAlbumDto,
} from '@/lib/admin-api-gateway.js';
import { triggerBlobDownload } from '@/lib/file-sharing.js';
import { CloudContainerActionBar } from '../components/CloudContainerActionBar.js';
import { MediaLibraryPickerDialog } from '../components/MediaLibraryPickerDialog.js';
import {
  CloudContainerSettingsDrawer,
  type AlbumAnalyticsSummary,
} from '../components/CloudContainerSettingsDrawer.js';
import styles from './AdminAlbumDetailPage.module.css';

export function computeAlbumAnalytics(
  album: AdminAlbumDetailDto | null,
  nowMs: number = Date.now(),
): AlbumAnalyticsSummary | null {
  if (!album) return null;
  let imageCount = 0;
  let videoCount = 0;
  let totalBytes = 0;
  let recent7dCount = 0;
  const sevenDaysMs = 7 * 24 * 3_600_000;
  for (const item of album.items ?? []) {
    if (item.mediaKind === 'video') {
      videoCount += 1;
    } else {
      imageCount += 1;
    }
    totalBytes += Number(item.mediaByteSize ?? 0);
    const ts = Date.parse(item.createdAt || item.mediaCreatedAt || '');
    if (!Number.isNaN(ts) && nowMs - ts >= 0 && nowMs - ts <= sevenDaysMs) {
      recent7dCount += 1;
    }
  }
  return { imageCount, videoCount, totalBytes, recent7dCount };
}

export function buildAdminAlbumPhotoGroups(
  album: AdminAlbumDetailDto | null,
): CloudPhotoDateGroup[] {
  if (!album) return [];
  return album.dateGroups.map((group) => ({
    dateLabel: group.date,
    items: group.items.map((item) => ({
      id: item.mediaId,
      thumbUrl: adminApiGateway.paths.mediaPreview(item.mediaId, 'thumbnail'),
      alt: item.caption || item.mediaName,
      mediaKind: item.mediaKind,
      isNew: isRecentUpload(item.createdAt || item.mediaCreatedAt),
    })),
  }));
}

/**
 * 商家端相册详情页（/<admin>/albums/:id，F2-004 / F2-005 / F2-006）：
 * - 对照 album-has-picture.jpg：按日期分组 2 列纯图网格 + 底部固定 4 项操作条（设置 / 批量编辑 / 分享 / 上传，无邀请按钮）；
 * - 原生多选上传（image/*,video/mp4）直传并自动挂载当前相册；
 * - 底部批量编辑支持移动、复制、移出相册或移入回收站；
 * - 统一相册设置抽屉与两步删除流。
 */
export function AdminAlbumDetailPage() {
  const { id: albumIdParam } = useParams<{ id?: string }>();
  const albumId = albumIdParam?.trim() || '';
  const navigate = useNavigate();

  const { locale, t } = useI18n();
  const { setHierarchy } = useTopBarHierarchy();

  const [album, setAlbum] = useState<AdminAlbumDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [attachingMedia, setAttachingMedia] = useState(false);

  // 灯箱预览状态
  const [lightboxItem, setLightboxItem] = useState<AdminAlbumItemDto | null>(null);

  // 批量编辑状态
  const albumMediaIds = useMemo(
    () => (album?.items ?? []).map((item) => item.mediaId),
    [album?.items],
  );
  const {
    batchMode,
    setBatchMode,
    selectedIds: selectedMediaIds,
    toggleItem,
    toggleSelectAll: handleToggleSelectAll,
    exitBatchMode,
  } = useBatchSelection(albumMediaIds);
  const [batchBusy, setBatchBusy] = useState(false);

  // 移动 / 复制目标相册选择器状态
  const [albumPickerMode, setAlbumPickerMode] = useState<'move' | 'copy' | null>(
    null,
  );
  const [targetAlbums, setTargetAlbums] = useState<AdminDirectoryAlbumDto[]>([]);
  const [targetAlbumsLoading, setTargetAlbumsLoading] = useState(false);
  const [selectedTargetAlbumId, setSelectedTargetAlbumId] = useState<string>('');

  // 批量删除方式弹窗状态（仅移出相册 vs 移入回收站）
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  // 设置与分享抽屉状态
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<CloudShareTarget | null>(null);

  const loadAlbum = useCallback(
    async (signal?: AbortSignal) => {
      if (!albumId) return;
      setLoading(true);
      setError(null);
      try {
        const data = await adminApiGateway.getAlbumDetail(albumId, { signal });
        if (signal?.aborted) return;
        setAlbum(data);
      } catch (loadError) {
        if (
          signal?.aborted ||
          (loadError instanceof DOMException && loadError.name === 'AbortError')
        ) {
          return;
        }
        setError(
          loadError instanceof Error
            ? loadError.message
            : t('admin.albumDetail.loadFailed'),
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [albumId, t],
  );

  const existingMediaIds = useMemo(
    () => new Set((album?.items ?? []).map((item) => item.mediaId)),
    [album?.items],
  );

  const handleConfirmPickMedia = useCallback(
    async (picked: AdminAllMediaItemDto[]) => {
      if (!album || picked.length === 0) return;
      setAttachingMedia(true);
      try {
        await adminApiGateway.attachAlbumMedia(
          album.id,
          picked.map((item) => item.id),
        );
        showToast(t('admin.allPhotos.addedToAlbumToast', { count: picked.length }));
        setMediaPickerOpen(false);
        await loadAlbum();
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : t('admin.directory.batchFailed'),
          { variant: 'error' },
        );
      } finally {
        setAttachingMedia(false);
      }
    },
    [album, loadAlbum, t],
  );

  useEffect(() => {
    exitBatchMode();
    const controller = new AbortController();
    void loadAlbum(controller.signal);
    return () => controller.abort();
  }, [exitBatchMode, loadAlbum]);

  // 顶栏动态注入完整路径面包屑（相册 / 父文件夹... / 当前相册名）
  useEffect(() => {
    const crumbs: TopBarBreadcrumbItem[] = [
      { label: t('nav.tabAdminAlbums'), to: APP_ROUTES.adminHome },
    ];
    for (const crumb of album?.breadcrumbs ?? []) {
      crumbs.push({
        label: resolveLocalizedText(crumb.name, locale, crumb.slug),
        to: appPaths.adminFolder(crumb.id),
      });
    }
    crumbs.push({
      label: album?.title || t('nav.albumDetails'),
    });

    setHierarchy({
      breadcrumbs: crumbs,
      isPageHeading: false,
      selectionCount: batchMode ? selectedMediaIds.size : null,
    });
  }, [album, batchMode, locale, selectedMediaIds.size, setHierarchy, t]);

  const photoGroups = useMemo(() => buildAdminAlbumPhotoGroups(album), [album]);

  const itemByMediaId = useMemo(() => {
    const map = new Map<string, AdminAlbumItemDto>();
    for (const item of album?.items ?? []) {
      map.set(item.mediaId, item);
    }
    return map;
  }, [album]);

  const totalPhotoCount = album?.items.length ?? 0;

  function toggleSelect(photo: CloudPhotoItem) {
    toggleItem(photo.id);
  }

  const openAlbumPicker = useCallback(
    async (mode: 'move' | 'copy') => {
      setAlbumPickerMode(mode);
      setSelectedTargetAlbumId('');
      setTargetAlbumsLoading(true);
      try {
        const list = await adminApiGateway.listAlbums();
        setTargetAlbums(list.filter((item) => item.id !== albumId));
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : t('admin.albumDetail.loadFailed'),
          { variant: 'error' },
        );
      } finally {
        setTargetAlbumsLoading(false);
      }
    },
    [albumId, t],
  );

  async function handleConfirmAlbumPicker() {
    if (!album || !albumPickerMode || !selectedTargetAlbumId) return;
    const mediaIds = Array.from(selectedMediaIds);
    if (mediaIds.length === 0) return;

    setBatchBusy(true);
    try {
      const payload: AlbumMediaBatchAction =
        albumPickerMode === 'move'
          ? {
              action: 'move',
              targetAlbumId: selectedTargetAlbumId,
              mediaIds,
            }
          : {
              action: 'copy',
              targetAlbumId: selectedTargetAlbumId,
              mediaIds,
            };
      const result = await adminApiGateway.batchAlbumMedia(album.id, payload);
      showToast(
        albumPickerMode === 'move'
          ? t('admin.albumDetail.batchMoved', { count: result.succeeded.length })
          : t('admin.albumDetail.batchCopied', { count: result.succeeded.length }),
      );
      setAlbumPickerMode(null);
      exitBatchMode();
      await loadAlbum();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchDelete(mode: 'remove_from_album' | 'trash') {
    if (!album) return;
    const mediaIds = Array.from(selectedMediaIds);
    if (mediaIds.length === 0) return;

    setBatchBusy(true);
    try {
      const result = await adminApiGateway.batchAlbumMedia(album.id, {
        action: mode,
        mediaIds,
      });
      showToast(
        mode === 'trash'
          ? t('admin.albumDetail.batchTrashed', { count: result.succeeded.length })
          : t('admin.albumDetail.batchRemoved', { count: result.succeeded.length }),
      );
      setBatchDeleteOpen(false);
      exitBatchMode();
      await loadAlbum();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }

  function handleShareAlbum() {
    if (!album) return;
    const coverId = album.coverMediaId ?? album.items[0]?.mediaId ?? null;
    const coverUrl = coverId
      ? adminApiGateway.paths.mediaPreview(coverId, 'thumbnail')
      : null;
    const countLabel = t('admin.directory.photoCount', {
      count: album.photoCount,
    });

    setShareTarget({
      title: album.title,
      targetType: 'album',
      targetKey: album.slug,
      coverUrl,
      itemCountLabel: countLabel,
    });
  }

  const handleBatchDownloadZip = useCallback(async () => {
    if (!album || selectedMediaIds.size === 0 || batchBusy) return;
    const mediaIds = Array.from(selectedMediaIds);
    setBatchBusy(true);
    try {
      const blob = await adminApiGateway.downloadAlbumMediaZip(album.id, mediaIds);
      triggerBlobDownload(blob, `album-${album.slug}-photos.zip`);
      showToast(t('admin.albumDetail.batchDownloadDone', { count: mediaIds.length }));
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }, [album, batchBusy, selectedMediaIds, t]);

  const batchActions = useMemo<CloudBatchAction[]>(
    () => [
      {
        id: 'download-zip',
        label: t('admin.albumDetail.batchDownloadZip'),
        icon: <Download aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy,
        onClick: (): void => {
          void handleBatchDownloadZip();
        },
      },
      {
        id: 'move',
        label: t('admin.directory.moveTo'),
        icon: <FolderInput aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy,
        onClick: (): void => {
          void openAlbumPicker('move');
        },
      },
      {
        id: 'copy',
        label: t('admin.albumDetail.copyTo'),
        icon: <Copy aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy,
        onClick: (): void => {
          void openAlbumPicker('copy');
        },
      },
      {
        id: 'delete',
        label: t('common.delete'),
        icon: <Trash2 aria-hidden="true" className="size-3.5" />,
        variant: 'destructive',
        disabled: batchBusy,
        onClick: (): void => {
          setBatchDeleteOpen(true);
        },
      },
    ],
    [batchBusy, handleBatchDownloadZip, openAlbumPicker, t],
  );

  return (
    <div className={styles.page} data-testid="admin-album-detail-page">
      {loading && !album ? (
        <MobileInlineLoading label={t('common.loading')} variant="cards" />
      ) : error && !album ? (
        <CloudErrorState
          actionLabel={t('common.retry')}
          buttonSize="default"
          message={error}
          tone="destructive"
          onAction={() => void loadAlbum()}
        />
      ) : totalPhotoCount === 0 ? (
        <section className={styles.emptyState} data-testid="album-empty-state">
          <div aria-hidden="true" className={styles.emptyIconWrap}>
            <ImagePlus className="size-8" strokeWidth={1.6} />
          </div>
          <p className={sharedStyles.emptyTitle}>{t('admin.albumDetail.emptyTitle')}</p>
          <p className={sharedStyles.emptySubtitle}>
            {t('admin.albumDetail.emptySubtitle')}
          </p>
          <Button
            data-testid="album-empty-pick-media-btn"
            disabled={!album || attachingMedia}
            type="button"
            variant="default"
            onClick={() => setMediaPickerOpen(true)}
          >
            <ImagePlus aria-hidden="true" className="size-4" />
            <span>{t('admin.albumDetail.actionPickMedia')}</span>
          </Button>
        </section>
      ) : (
        <CloudPhotoGrid
          batchMode={batchMode}
          columns={2}
          groups={photoGroups}
          selectedIds={selectedMediaIds}
          onItemClick={(photo) => {
            const matched = itemByMediaId.get(photo.id);
            if (matched) setLightboxItem(matched);
          }}
          onToggleSelect={toggleSelect}
        />
      )}

      {/* 底部批量编辑条或固定 4 项操作条（左 设置、批量编辑；右 分享 + 上传；零邀请按钮） */}
      {batchMode ? (
        <CloudBatchBar
          actions={batchActions}
          selectedCount={selectedMediaIds.size}
          totalCount={totalPhotoCount}
          onDone={exitBatchMode}
          onToggleSelectAll={handleToggleSelectAll}
        />
      ) : (
        <CloudContainerActionBar
          ariaLabel={t('admin.albumDetail.actionsAria')}
          batchDisabled={totalPhotoCount === 0}
          batchLabel={t('admin.directory.batchEdit')}
          batchTestId="album-action-batch"
          homeLabel={t('cloud.actionBackHome')}
          homeTestId="album-action-home"
          primaryDisabled={!album || attachingMedia}
          primaryLabel={t('admin.albumDetail.actionPickMedia')}
          primaryTestId="album-action-pick-media"
          settingsDisabled={!album}
          settingsLabel={t('admin.directory.actionSettings')}
          settingsTestId="album-action-settings"
          shareDisabled={!album}
          shareLabel={t('admin.directory.actionShare')}
          shareTestId="album-action-share"
          testId="album-bottom-action-bar"
          onBatch={() => setBatchMode(true)}
          onHome={() => navigate(APP_ROUTES.adminHome)}
          onPrimary={() => setMediaPickerOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onShare={handleShareAlbum}
        />
      )}

      {/* 统一相册设置抽屉 + 两步删除流 */}
      <CloudContainerSettingsDrawer
        initial={
          album
            ? {
                id: album.id,
                name: album.title,
                coverMediaId: album.coverMediaId ?? null,
                isPinned: album.isPinned,
                showContactButton: album.showContactButton,
                watermarkEnabled: album.watermarkEnabled,
                allowDownload: album.allowDownload,
                allowShare: album.allowShare,
                defaultGridDensity: album.defaultGridDensity,
                photoSortOrder: album.photoSortOrder,
                stats: computeAlbumAnalytics(album),
              }
            : null
        }
        kind="album"
        open={settingsOpen}
        onDeleted={() => {
          const backTo = album?.folderId
            ? appPaths.adminFolder(album.folderId)
            : APP_ROUTES.adminHome;
          navigate(backTo, { replace: true });
        }}
        onOpenChange={setSettingsOpen}
        onSaved={() => void loadAlbum()}
      />

      {/* 移动 / 复制目标相册选择器 */}
      <Dialog
        open={albumPickerMode !== null}
        onOpenChange={(open) => !open && setAlbumPickerMode(null)}
      >
        <DialogContent data-testid="album-target-picker-dialog">
          <DialogHeader>
            <DialogTitle>
              {albumPickerMode === 'move'
                ? t('admin.albumDetail.movePickerTitle')
                : t('admin.albumDetail.copyPickerTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('admin.albumDetail.pickerDesc', {
                count: selectedMediaIds.size,
              })}
            </DialogDescription>
          </DialogHeader>

          <div className={sharedStyles.pickerList}>
            {targetAlbumsLoading ? (
              <p className="m-0 px-2 py-3 text-xs text-muted-foreground">
                {t('common.loading')}
              </p>
            ) : targetAlbums.length === 0 ? (
              <p className="m-0 px-2 py-3 text-xs text-muted-foreground">
                {t('admin.albumDetail.noOtherAlbums')}
              </p>
            ) : (
              targetAlbums.map((item) => (
                <button
                  key={item.id}
                  className={`${sharedStyles.pickerRow} ${
                    selectedTargetAlbumId === item.id
                      ? sharedStyles.pickerRowSelected
                      : ''
                  }`}
                  data-testid={`target-album-${item.id}`}
                  disabled={batchBusy}
                  type="button"
                  onClick={() => setSelectedTargetAlbumId(item.id)}
                >
                  <span className="truncate">{item.title}</span>
                </button>
              ))
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            <Button
              disabled={batchBusy}
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setAlbumPickerMode(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              data-testid="album-picker-confirm-btn"
              disabled={batchBusy || !selectedTargetAlbumId}
              size="sm"
              type="button"
              variant="default"
              onClick={() => void handleConfirmAlbumPicker()}
            >
              {batchBusy ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 批量删除方式确认弹窗（移出相册 vs 移入回收站） */}
      <Dialog open={batchDeleteOpen} onOpenChange={setBatchDeleteOpen}>
        <DialogContent
          className="w-[min(calc(100vw-32px),380px)]"
          data-testid="album-batch-delete-dialog"
        >
          <DialogHeader>
            <DialogTitle>{t('admin.albumDetail.batchDeleteTitle')}</DialogTitle>
            <DialogDescription>
              {t('admin.albumDetail.batchDeleteDesc', {
                count: selectedMediaIds.size,
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 px-4 py-4">
            <Button
              data-testid="batch-remove-from-album-btn"
              disabled={batchBusy}
              type="button"
              variant="outline"
              onClick={() => void handleBatchDelete('remove_from_album')}
            >
              {t('admin.albumDetail.batchRemoveOnlyOption')}
            </Button>
            <Button
              data-testid="batch-trash-media-btn"
              disabled={batchBusy}
              type="button"
              variant="destructive"
              onClick={() => void handleBatchDelete('trash')}
            >
              {t('admin.albumDetail.batchTrashOption')}
            </Button>
            <Button
              disabled={batchBusy}
              type="button"
              variant="ghost"
              onClick={() => setBatchDeleteOpen(false)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 从素材库选择弹窗（收敛上传入口至新建菜单与所有照片） */}
      <MediaLibraryPickerDialog
        excludeIds={existingMediaIds}
        multiple
        open={mediaPickerOpen}
        submitting={attachingMedia}
        onConfirm={handleConfirmPickMedia}
        onOpenChange={setMediaPickerOpen}
      />

      {/* 商客共用海报分享抽屉 */}
      <CloudShareDrawer
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />

      {/* 照片/视频灯箱预览 */}
      <ImageLightbox
        alt={lightboxItem?.caption || lightboxItem?.mediaName || ''}
        mediaKind={lightboxItem?.mediaKind === 'video' ? 'video' : 'image'}
        open={lightboxItem !== null}
        poster={
          lightboxItem?.mediaKind === 'video'
            ? adminApiGateway.paths.mediaPreview(lightboxItem.mediaId, 'thumbnail')
            : undefined
        }
        src={
          lightboxItem
            ? adminApiGateway.paths.mediaPreview(
                lightboxItem.mediaId,
                lightboxItem.mediaKind === 'video' ? 'original' : 'medium',
              )
            : ''
        }
        title={lightboxItem?.caption || lightboxItem?.mediaName || ''}
        onOpenChange={(open) => {
          if (!open) setLightboxItem(null);
        }}
      />
    </div>
  );
}

export default AdminAlbumDetailPage;
