import { useCallback, useEffect, useState } from 'react';
import { Check, Film } from 'lucide-react';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '@/design-system.js';
import {
  adminApiGateway,
  type AdminAllMediaItemDto,
} from '@/lib/admin-api-gateway.js';

export interface MediaLibraryPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  multiple?: boolean;
  imagesOnly?: boolean;
  excludeIds?: ReadonlySet<string>;
  submitting?: boolean;
  onConfirm: (items: AdminAllMediaItemDto[]) => void | Promise<void>;
}

/**
 * 商家端统一「从素材库选择」弹窗：
 * 承载相册添加素材（多选）、相册/文件夹封面与店铺头像/联系二维码选择（单选图片），
 * 严禁内嵌本地文件上传，引导用户在底部「新建 → 上传素材」或「所有照片」集中上传。
 */
export function MediaLibraryPickerDialog({
  open,
  onOpenChange,
  multiple = false,
  imagesOnly = false,
  excludeIds,
  submitting = false,
  onConfirm,
}: MediaLibraryPickerDialogProps) {
  const { t } = useI18n();
  const PICKER_PAGE_SIZE = 200;
  const [items, setItems] = useState<AdminAllMediaItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    try {
      const page = await adminApiGateway.listAllMediaPage({
        limit: PICKER_PAGE_SIZE,
        offset: 0,
        sort: 'newest',
        kind: imagesOnly ? 'image' : undefined,
      });
      const filtered = page.items.filter((item) => {
        if (imagesOnly && item.kind === 'video') return false;
        if (excludeIds?.has(item.id)) return false;
        return true;
      });
      setItems(filtered);
      setNextOffset(page.items.length);
      setHasMore(page.hasMore);
    } catch (error) {
      setItems([]);
      setNextOffset(0);
      setHasMore(false);
      showToast(
        error instanceof Error
          ? error.message
          : t('admin.allPhotos.loadFailed'),
        { variant: 'error' },
      );
    } finally {
      setLoading(false);
    }
  }, [excludeIds, imagesOnly, t]);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const page = await adminApiGateway.listAllMediaPage({
        limit: PICKER_PAGE_SIZE,
        offset: nextOffset,
        sort: 'newest',
        kind: imagesOnly ? 'image' : undefined,
      });
      const filtered = page.items.filter((item) => {
        if (imagesOnly && item.kind === 'video') return false;
        if (excludeIds?.has(item.id)) return false;
        return true;
      });
      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...filtered.filter((item) => !seen.has(item.id))];
      });
      setNextOffset((prev) => prev + page.items.length);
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
  }, [excludeIds, hasMore, imagesOnly, loadingMore, nextOffset, t]);

  useEffect(() => {
    if (!open) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set());
    void loadLibrary();
  }, [loadLibrary, open]);

  function toggleSelection(id: string) {
    if (!multiple) {
      setSelectedIds(new Set([id]));
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  async function handleConfirm() {
    if (selectedIds.size === 0 || submitting) return;
    const picked = items.filter((item) => selectedIds.has(item.id));
    if (picked.length === 0) return;
    await onConfirm(picked);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent
        className="flex max-h-[82dvh] w-[min(calc(100vw-24px),460px)] flex-col overflow-hidden p-0"
        data-testid="media-library-picker-dialog"
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
          <DialogTitle>
            {multiple
              ? t('admin.mediaPicker.titleMultiple')
              : t('admin.mediaPicker.titleSingle')}
          </DialogTitle>
          <DialogDescription>
            {multiple
              ? t('admin.mediaPicker.descMultiple')
              : t('admin.mediaPicker.descSingle')}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {loading ? (
            <MobileInlineLoading label={t('common.loading')} variant="cards" />
          ) : items.length === 0 ? (
            <div
              className="flex flex-col items-center gap-1.5 px-3 py-8 text-center"
              data-testid="media-library-picker-empty"
            >
              <p className="m-0 text-sm font-medium text-foreground">
                {t('admin.mediaPicker.emptyTitle')}
              </p>
              <p className="m-0 text-xs text-muted-foreground">
                {t('admin.mediaPicker.emptyHint')}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {items.map((item) => {
                const selected = selectedIds.has(item.id);
                const thumbUrl =
                  item.urls?.thumbnail ||
                  item.urls?.medium ||
                  adminApiGateway.paths.mediaPreview(item.id, 'thumbnail');
                return (
                  <button
                    key={item.id}
                    aria-pressed={selected}
                    className={`relative aspect-square overflow-hidden rounded-[var(--ac-panel-radius)] border p-0 transition-all ${
                      selected
                        ? 'border-primary ring-2 ring-primary'
                        : 'border-border'
                    }`}
                    data-testid={`media-picker-item-${item.id}`}
                    disabled={submitting}
                    type="button"
                    onClick={() => toggleSelection(item.id)}
                  >
                    <img
                      alt={item.originalName || ''}
                      className="block size-full object-cover"
                      loading="lazy"
                      src={thumbUrl}
                    />
                    {item.kind === 'video' ? (
                      <span className="absolute right-1 bottom-1 inline-flex items-center rounded bg-[var(--ac-dark-pill-bg)] p-0.5 text-[var(--ac-dark-pill-fg)]">
                        <Film aria-hidden="true" className="size-3" />
                      </span>
                    ) : null}
                    {selected ? (
                      <span className="absolute top-1 right-1 inline-grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm">
                        <Check aria-hidden="true" className="size-3" strokeWidth={2.6} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
          {!loading && hasMore ? (
            <div className="flex justify-center pt-3">
              <Button
                data-testid="media-picker-load-more"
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
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-3">
          <Button
            disabled={submitting}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button
            data-testid="media-picker-confirm-btn"
            disabled={submitting || selectedIds.size === 0}
            size="sm"
            type="button"
            variant="default"
            onClick={() => void handleConfirm()}
          >
            {submitting
              ? t('common.saving')
              : multiple
                ? t('admin.mediaPicker.confirmAdd', { count: selectedIds.size })
                : t('admin.mediaPicker.confirmSelect')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
