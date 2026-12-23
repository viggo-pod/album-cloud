import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { APP_ROUTES, type AlbumDeleteMode } from '@album-cloud/contracts';
import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { Input } from '@/components/ui/input.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '@/design-system.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { formatBytesCompact } from '@/lib/format-bytes.js';
import { MediaLibraryPickerDialog } from './MediaLibraryPickerDialog.js';
import styles from './CloudContainerSettingsDrawer.module.css';

export interface AlbumAnalyticsSummary {
  imageCount: number;
  videoCount: number;
  totalBytes: number;
  recent7dCount: number;
}

export { formatBytesCompact };

export interface CloudContainerSettingsInitial {
  id: string;
  name: string;
  coverMediaId?: string | null;
  isPinned: boolean;
  showContactButton: boolean;
  watermarkEnabled: boolean;
  allowDownload: boolean;
  allowShare: boolean;
  defaultGridDensity?: 'small' | 'medium';
  photoSortOrder?: 'desc' | 'asc';
  stats?: AlbumAnalyticsSummary | null;
}

export interface CloudContainerSettingsDrawerProps {
  kind: 'album' | 'folder';
  open: boolean;
  initial: CloudContainerSettingsInitial | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  onDeleted: () => void;
}

type PendingDeleteChoice =
  | { kind: 'album'; mode: AlbumDeleteMode }
  | { kind: 'folder' };

/**
 * 统一相册/文件夹设置抽屉 + 两步删除流（F2-006）：
 * - 对照 album-setting.jpg 分组排布：联系商家按钮、开启水印保护、名称、置顶、禁止下载/分享、视图密度与排序（v2 无安全设置/可见范围入口）；
 * - 对照 album-setting-delete-album.jpg 与 album-setting-delete-confirm.jpg 实现两步删除（先选模式，再弹窗二次确认）。
 */
export function CloudContainerSettingsDrawer({
  kind,
  open,
  initial,
  onOpenChange,
  onSaved,
  onDeleted,
}: CloudContainerSettingsDrawerProps) {
  const { t } = useI18n();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [coverMediaId, setCoverMediaId] = useState<string | null>(null);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [showContactButton, setShowContactButton] = useState(true);
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [allowDownload, setAllowDownload] = useState(true);
  const [allowShare, setAllowShare] = useState(true);
  const [defaultGridDensity, setDefaultGridDensity] = useState<'small' | 'medium'>(
    'small',
  );
  const [photoSortOrder, setPhotoSortOrder] = useState<'desc' | 'asc'>('desc');
  const [saving, setSaving] = useState(false);

  // 两步删除流状态：Step 1 底部动作菜单 -> Step 2 居中二次确认弹窗
  const [deleteStep1Open, setDeleteStep1Open] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteChoice | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) {
      setDeleteStep1Open(false);
      setPendingDelete(null);
      return;
    }
    if (!initial) return;
    setName(initial.name);
    setCoverMediaId(initial.coverMediaId ?? null);
    setIsPinned(initial.isPinned);
    setShowContactButton(initial.showContactButton);
    setWatermarkEnabled(initial.watermarkEnabled);
    setAllowDownload(initial.allowDownload);
    setAllowShare(initial.allowShare);
    setDefaultGridDensity(initial.defaultGridDensity ?? 'small');
    setPhotoSortOrder(initial.photoSortOrder ?? 'desc');
    setDeleteStep1Open(false);
    setPendingDelete(null);
  }, [initial, open]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!initial) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      if (kind === 'album') {
        await adminApiGateway.updateAlbum(initial.id, {
          title: trimmed,
          coverMediaId,
          isPinned,
          showContactButton,
          watermarkEnabled,
          allowDownload,
          allowShare,
          defaultGridDensity,
          photoSortOrder,
        });
      } else {
        await adminApiGateway.updateFolder(initial.id, {
          name: trimmed,
          coverMediaId,
          isPinned,
          showContactButton,
          watermarkEnabled,
          allowDownload,
          allowShare,
        });
      }
      showToast(
        kind === 'album'
          ? t('admin.albumDetail.settingsSaved')
          : t('admin.directory.settingsSaved'),
      );
      onOpenChange(false);
      onSaved();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.directory.settingsFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!initial || !pendingDelete) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'album') {
        await adminApiGateway.deleteAlbum(initial.id, pendingDelete.mode);
        showToast(t('admin.albumDetail.deletedToast'));
      } else {
        await adminApiGateway.deleteFolder(initial.id);
        showToast(t('admin.albumDetail.folderDeletedToast'));
      }
      setPendingDelete(null);
      setDeleteStep1Open(false);
      onOpenChange(false);
      onDeleted();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.albumDetail.deleteFailed'),
        { variant: 'error' },
      );
    } finally {
      setDeleting(false);
    }
  }

  const title =
    kind === 'album'
      ? t('admin.albumDetail.settingsTitle')
      : t('admin.directory.settingsTitle');

  const deleteConfirmDescription =
    pendingDelete?.kind === 'album'
      ? pendingDelete.mode === 'with_media'
        ? t('admin.albumDetail.deleteConfirmWithMediaDesc')
        : t('admin.albumDetail.deleteConfirmAlbumOnlyDesc')
      : t('admin.albumDetail.deleteConfirmFolderDesc');

  return (
    <>
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          aria-label={title}
          className="max-h-[88dvh]"
          data-testid="container-settings-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>
              {initial?.name || t('admin.directory.settingsDesc')}
            </DrawerDescription>
          </DrawerHeader>

          <form className={styles.settingsBody} onSubmit={handleSave}>
            {/* 相册数据（对照 album-setting.jpg，纯匿名素材与容量统计） */}
            {kind === 'album' && initial?.stats ? (
              <div
                className={styles.analyticsCard}
                data-testid="album-analytics-card"
              >
                <div className={styles.analyticsHeader}>
                  <span className={styles.analyticsTitle}>
                    {t('admin.albumDetail.analyticsTitle')}
                  </span>
                </div>
                <div className={styles.analyticsGrid}>
                  <div className={styles.analyticsCell}>
                    <span className={styles.analyticsValue}>
                      {initial.stats.imageCount}
                    </span>
                    <span className={styles.analyticsLabel}>
                      {t('admin.albumDetail.analyticsImages')}
                    </span>
                  </div>
                  <div className={styles.analyticsCell}>
                    <span className={styles.analyticsValue}>
                      {initial.stats.videoCount}
                    </span>
                    <span className={styles.analyticsLabel}>
                      {t('admin.albumDetail.analyticsVideos')}
                    </span>
                  </div>
                  <div className={styles.analyticsCell}>
                    <span className={styles.analyticsValue}>
                      {formatBytesCompact(initial.stats.totalBytes)}
                    </span>
                    <span className={styles.analyticsLabel}>
                      {t('admin.albumDetail.analyticsStorage')}
                    </span>
                  </div>
                  <div className={styles.analyticsCell}>
                    <span className={styles.analyticsValue}>
                      {initial.stats.recent7dCount}
                    </span>
                    <span className={styles.analyticsLabel}>
                      {t('admin.albumDetail.analyticsRecent7d')}
                    </span>
                  </div>
                </div>
              </div>
            ) : null}

            {/* 分组 1：联系商家按钮 + 水印保护（对照 album-setting.jpg 顶部两组） */}
            <div className={styles.groupCard}>
              <label className={styles.settingRow}>
                <span className={styles.settingLabel}>
                  {t('admin.albumDetail.showContactToggle')}
                </span>
                <input
                  checked={showContactButton}
                  className={styles.toggleInput}
                  data-testid="setting-toggle-contact"
                  type="checkbox"
                  onChange={(event) => setShowContactButton(event.target.checked)}
                />
              </label>

              <label className={styles.settingRow}>
                <span className={styles.settingLabel}>
                  {t('admin.albumDetail.watermarkToggle')}
                </span>
                <input
                  checked={watermarkEnabled}
                  className={styles.toggleInput}
                  data-testid="setting-toggle-watermark"
                  type="checkbox"
                  onChange={(event) => setWatermarkEnabled(event.target.checked)}
                />
              </label>
            </div>

            {/* 分组 2：名称 + 置顶 */}
            <div className={styles.groupCard}>
              <label className={styles.settingRowStack}>
                <span className={styles.settingLabel}>
                  {kind === 'album'
                    ? t('admin.albumDetail.renameLabel')
                    : t('admin.directory.folderNameLabel')}
                </span>
                <Input
                  data-testid="setting-name-input"
                  maxLength={120}
                  required
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <label className={styles.settingRow}>
                <span className={styles.settingLabel}>
                  {t('admin.albumDetail.pinToggle')}
                </span>
                <input
                  checked={isPinned}
                  className={styles.toggleInput}
                  data-testid="setting-toggle-pin"
                  type="checkbox"
                  onChange={(event) => setIsPinned(event.target.checked)}
                />
              </label>

            </div>

            {/* 分组 3：防下载/防分享开关 + 相册专属视图密度与排序 */}
            <div className={styles.groupCard}>
              <label className={styles.settingRow}>
                <span className={styles.settingLabel}>
                  {t('admin.albumDetail.disallowDownloadToggle')}
                </span>
                <input
                  checked={!allowDownload}
                  className={styles.toggleInput}
                  data-testid="setting-toggle-disallow-download"
                  type="checkbox"
                  onChange={(event) => setAllowDownload(!event.target.checked)}
                />
              </label>

              <label className={styles.settingRow}>
                <span className={styles.settingLabel}>
                  {t('admin.albumDetail.disallowShareToggle')}
                </span>
                <input
                  checked={!allowShare}
                  className={styles.toggleInput}
                  data-testid="setting-toggle-disallow-share"
                  type="checkbox"
                  onChange={(event) => setAllowShare(!event.target.checked)}
                />
              </label>

              {kind === 'album' ? (
                <>
                  <label className={styles.settingRowStack}>
                    <span className={styles.settingLabel}>
                      {t('admin.albumDetail.gridDensityLabel')}
                    </span>
                    <select
                      className={styles.selectInput}
                      data-slot="compact-select"
                      data-testid="setting-density-select"
                      value={defaultGridDensity}
                      onChange={(event) =>
                        setDefaultGridDensity(
                          event.target.value as 'small' | 'medium',
                        )
                      }
                    >
                      <option value="small">
                        {t('admin.albumDetail.gridDensitySmall')}
                      </option>
                      <option value="medium">
                        {t('admin.albumDetail.gridDensityMedium')}
                      </option>
                    </select>
                  </label>

                  <label className={styles.settingRowStack}>
                    <span className={styles.settingLabel}>
                      {t('admin.albumDetail.photoSortLabel')}
                    </span>
                    <select
                      className={styles.selectInput}
                      data-slot="compact-select"
                      data-testid="setting-sort-select"
                      value={photoSortOrder}
                      onChange={(event) =>
                        setPhotoSortOrder(event.target.value as 'desc' | 'asc')
                      }
                    >
                      <option value="desc">
                        {t('admin.albumDetail.photoSortDesc')}
                      </option>
                      <option value="asc">
                        {t('admin.albumDetail.photoSortAsc')}
                      </option>
                    </select>
                  </label>
                </>
              ) : null}
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {coverMediaId ? (
                  <img
                    alt={t('admin.albumDetail.coverLabel')}
                    className="size-10 shrink-0 rounded border border-border object-cover"
                    src={adminApiGateway.paths.mediaPreview(coverMediaId, 'thumbnail')}
                  />
                ) : null}
                <span className="truncate text-xs font-medium text-foreground">
                  {t('admin.albumDetail.coverLabel')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  data-testid="setting-change-cover-btn"
                  disabled={saving}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => setCoverPickerOpen(true)}
                >
                  {t('admin.albumDetail.changeCoverAction')}
                </Button>
                <Button
                  data-testid="setting-edit-watermark-btn"
                  disabled={saving}
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    onOpenChange(false);
                    navigate(`${APP_ROUTES.adminMe}?drawer=watermark`);
                  }}
                >
                  {t('admin.albumDetail.editWatermarkAction')}
                </Button>
              </div>
            </div>

            <div className={styles.saveRow}>
              <Button
                disabled={saving}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="setting-save-btn"
                disabled={saving || name.trim().length === 0}
                size="sm"
                type="submit"
                variant="default"
              >
                {saving ? t('common.saving') : t('common.save')}
              </Button>
            </div>

            {/* 底部危险操作入口（触发两步删除流第 1 步） */}
            <button
              className={styles.dangerTrigger}
              data-testid="setting-delete-trigger"
              disabled={saving || deleting}
              type="button"
              onClick={() => setDeleteStep1Open(true)}
            >
              {kind === 'album'
                ? t('admin.albumDetail.deleteAlbumAction')
                : t('admin.albumDetail.deleteFolderAction')}
            </button>
          </form>
        </DrawerContent>
      </Drawer>

      {/* 两步删除流第 1 步：底部动作菜单（对照 album-setting-delete-album.jpg） */}
      <Drawer open={deleteStep1Open} onOpenChange={setDeleteStep1Open}>
        <DrawerContent
          aria-label={t('admin.albumDetail.deleteStep1Aria')}
          data-testid="delete-step1-menu"
        >
          <DrawerHeader className="sr-only">
            <DrawerTitle>{t('admin.albumDetail.deleteStep1Aria')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.albumDetail.deleteStep1Aria')}
            </DrawerDescription>
          </DrawerHeader>
          <div className="flex flex-col divide-y divide-border pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {kind === 'album' ? (
              <>
                <button
                  className="w-full rounded-none border-0 bg-card px-4 py-3.5 text-center text-sm font-medium text-foreground shadow-none hover:bg-muted/50"
                  data-testid="delete-mode-album-only"
                  type="button"
                  onClick={() => {
                    setDeleteStep1Open(false);
                    setPendingDelete({ kind: 'album', mode: 'album_only' });
                  }}
                >
                  {t('admin.albumDetail.deleteAlbumOnlyOption')}
                </button>
                <button
                  className="w-full rounded-none border-0 bg-card px-4 py-3.5 text-center text-sm font-medium text-destructive shadow-none hover:bg-muted/50"
                  data-testid="delete-mode-with-media"
                  type="button"
                  onClick={() => {
                    setDeleteStep1Open(false);
                    setPendingDelete({ kind: 'album', mode: 'with_media' });
                  }}
                >
                  {t('admin.albumDetail.deleteAlbumWithMediaOption')}
                </button>
              </>
            ) : (
              <button
                className="w-full rounded-none border-0 bg-card px-4 py-3.5 text-center text-sm font-medium text-destructive shadow-none hover:bg-muted/50"
                data-testid="delete-mode-folder"
                type="button"
                onClick={() => {
                  setDeleteStep1Open(false);
                  setPendingDelete({ kind: 'folder' });
                }}
              >
                {t('admin.albumDetail.deleteFolderOption')}
              </button>
            )}

            <button
              className="w-full rounded-none border-t-4 border-border bg-card px-4 py-3.5 text-center text-sm font-medium text-muted-foreground shadow-none hover:bg-muted/50"
              data-testid="delete-step1-cancel"
              type="button"
              onClick={() => setDeleteStep1Open(false)}
            >
              {t('common.cancel')}
            </button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 两步删除流第 2 步：居中二次确认弹窗（对照 album-setting-delete-confirm.jpg） */}
      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleting) setPendingDelete(null);
        }}
      >
        <DialogContent
          className="w-[min(calc(100vw-32px),360px)] overflow-hidden p-0"
          data-testid="delete-step2-dialog"
        >
          <DialogHeader className="border-b-0 px-5 pt-5 pb-2" hideClose>
            <DialogTitle className="text-center text-base font-semibold">
              {t('admin.albumDetail.deleteConfirmTitle')}
            </DialogTitle>
            <DialogDescription className="pt-1 text-center text-xs leading-relaxed">
              {deleteConfirmDescription}
            </DialogDescription>
          </DialogHeader>

          <div className="mt-3 grid grid-cols-2 border-t border-border">
            <Button
              className="h-11 rounded-none border-0 border-r border-border text-destructive shadow-none hover:bg-destructive/10 hover:text-destructive"
              data-testid="delete-step2-confirm"
              disabled={deleting}
              type="button"
              variant="ghost"
              onClick={() => void handleConfirmDelete()}
            >
              {deleting
                ? t('common.saving')
                : t('admin.albumDetail.deleteConfirmBtn')}
            </Button>
            <Button
              className="h-11 rounded-none border-0 shadow-none"
              data-testid="delete-step2-cancel"
              disabled={deleting}
              type="button"
              variant="default"
              onClick={() => setPendingDelete(null)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 封面选择弹窗（从素材库选择单张图片） */}
      <MediaLibraryPickerDialog
        imagesOnly
        open={coverPickerOpen}
        onConfirm={(picked) => {
          const first = picked[0];
          if (first?.id) setCoverMediaId(first.id);
          setCoverPickerOpen(false);
        }}
        onOpenChange={setCoverPickerOpen}
      />
    </>
  );
}
