import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FolderPlus, ImagePlus, Upload } from 'lucide-react';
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
import {
  ADMIN_DIRECTORY_CHANGED_EVENT,
  adminApiGateway,
} from '@/lib/admin-api-gateway.js';

export type CloudCreateKind = 'folder' | 'album';

export interface CloudCreateActionMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (kind: CloudCreateKind) => void;
}

/**
 * 轻量级新建动作菜单（对照 inside-new.jpg）：
 * 收敛提供「上传素材」「创建相册」「创建文件夹」「取消」，将本地文件上传集中到此处与「所有照片」页。
 */
export function CloudCreateActionMenu({
  open,
  onOpenChange,
  onSelect,
}: CloudCreateActionMenuProps) {
  const { t } = useI18n();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  async function handleQuickUpload(fileList: FileList | null) {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0 || uploading) return;
    setUploading(true);
    let succeeded = 0;
    let failed = 0;
    try {
      for (const file of files) {
        try {
          const isVideo = file.type.toLowerCase().startsWith('video/');
          const results = isVideo
            ? await adminApiGateway.uploadVideoMediaFile(
                file,
                () => undefined,
                async () => undefined,
              )
            : await adminApiGateway.uploadMediaFile(file, () => undefined);
          const normalized = Array.isArray(results) ? results : [results];
          succeeded += normalized.filter((item) => Boolean(item?.id)).length;
        } catch {
          failed += 1;
        }
      }
      if (succeeded > 0) {
        adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(ADMIN_DIRECTORY_CHANGED_EVENT));
        }
      }
      if (failed > 0 && succeeded > 0) {
        showToast(
          t('admin.albumDetail.uploadPartial', { succeeded, failed }),
          { variant: 'error' },
        );
      } else if (succeeded > 0) {
        showToast(t('admin.allPhotos.uploadSuccess', { count: succeeded }));
      } else {
        showToast(t('admin.albumDetail.uploadFailed'), { variant: 'error' });
      }
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <input
        ref={uploadInputRef}
        accept="image/*,video/mp4"
        className="sr-only"
        data-testid="cloud-create-upload-input"
        multiple
        type="file"
        onChange={(event) => {
          const files = event.target.files;
          void handleQuickUpload(files);
          event.currentTarget.value = '';
        }}
      />
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent aria-label={t('admin.create.menuAria')}>
          <DrawerHeader className="sr-only">
            <DrawerTitle>{t('admin.create.menuAria')}</DrawerTitle>
            <DrawerDescription>{t('admin.create.menuDesc')}</DrawerDescription>
          </DrawerHeader>
          <div
            className="flex flex-col divide-y divide-border pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            data-testid="cloud-create-action-menu"
          >
            <button
              className="flex w-full items-center justify-center gap-2 rounded-none border-0 bg-card px-4 py-3.5 text-base font-medium text-foreground shadow-none transition-colors hover:bg-muted/50"
              data-testid="cloud-create-option-upload"
              disabled={uploading}
              type="button"
              onClick={() => {
                uploadInputRef.current?.click();
                onOpenChange(false);
              }}
            >
              <Upload aria-hidden="true" className="size-4 text-primary" strokeWidth={2} />
              <span>
                {uploading
                  ? t('admin.albumDetail.uploadingShort')
                  : t('admin.create.uploadMedia')}
              </span>
            </button>

            <button
              className="flex w-full items-center justify-center gap-2 rounded-none border-0 bg-card px-4 py-3.5 text-base font-medium text-foreground shadow-none transition-colors hover:bg-muted/50"
              data-testid="cloud-create-option-album"
              type="button"
              onClick={() => {
                onOpenChange(false);
                onSelect('album');
              }}
            >
              <ImagePlus aria-hidden="true" className="size-4 text-primary" strokeWidth={2} />
              <span>{t('admin.create.createAlbum')}</span>
            </button>

            <button
              className="flex w-full items-center justify-center gap-2 rounded-none border-0 bg-card px-4 py-3.5 text-base font-medium text-foreground shadow-none transition-colors hover:bg-muted/50"
              data-testid="cloud-create-option-folder"
              type="button"
              onClick={() => {
                onOpenChange(false);
                onSelect('folder');
              }}
            >
              <FolderPlus aria-hidden="true" className="size-4 text-primary" strokeWidth={2} />
              <span>{t('admin.create.createFolder')}</span>
            </button>

            <button
              className="flex w-full items-center justify-center rounded-none border-t-4 border-border bg-card px-4 py-3.5 text-base font-medium text-muted-foreground shadow-none transition-colors hover:bg-muted/50"
              data-testid="cloud-create-option-cancel"
              type="button"
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel')}
            </button>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}

export interface CloudCreateNameDialogProps {
  kind: CloudCreateKind | null;
  parentId?: string | null;
  onClose: () => void;
  onCreated?: (result: { kind: CloudCreateKind; id: string; name: string }) => void;
}

/**
 * 单字段居中命名弹窗（对照 folder-new.jpg）：
 * 标题「输入文件夹名称」/「输入相册名称」、单行输入框、底部等宽双按钮（左「取消」/ 右「创建」）。
 */
export function CloudCreateNameDialog({
  kind,
  parentId = null,
  onClose,
  onCreated,
}: CloudCreateNameDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (kind) {
      setName('');
      setError(null);
      setSubmitting(false);
    }
  }, [kind]);

  const title =
    kind === 'folder'
      ? t('admin.create.folderDialogTitle')
      : t('admin.create.albumDialogTitle');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!kind) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('admin.create.nameRequired'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (kind === 'folder') {
        const created = await adminApiGateway.createFolder({
          name: trimmed,
          parentId,
        });
        showToast(t('admin.create.folderCreated'));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(ADMIN_DIRECTORY_CHANGED_EVENT));
        }
        onCreated?.({ kind: 'folder', id: created.id, name: trimmed });
      } else {
        const created = await adminApiGateway.createAlbum({
          title: trimmed,
          folderId: parentId,
        });
        showToast(t('admin.create.albumCreated'));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(ADMIN_DIRECTORY_CHANGED_EVENT));
        }
        onCreated?.({ kind: 'album', id: created.id, name: trimmed });
      }
      onClose();
    } catch (submitError) {
      const message =
        submitError instanceof Error
          ? submitError.message
          : t('admin.create.failed');
      setError(message);
      showToast(message, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="w-[min(calc(100vw-32px),360px)] overflow-hidden p-0"
        data-testid="cloud-create-name-dialog"
      >
        <DialogHeader className="border-b-0 px-5 pt-5 pb-2" hideClose>
          <DialogTitle className="text-center text-base font-semibold">
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col" onSubmit={handleSubmit}>
          <div className="px-5 pt-1 pb-4">
            <Input
              aria-label={title}
              autoFocus
              data-testid="cloud-create-name-input"
              disabled={submitting}
              maxLength={120}
              placeholder={t('admin.create.namePlaceholder')}
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
            />
            {error ? (
              <p
                className="mt-2 mb-0 text-xs font-medium text-destructive"
                role="alert"
              >
                {error}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 border-t border-border">
            <Button
              className="h-11 rounded-none border-0 border-r border-border shadow-none"
              data-testid="cloud-create-cancel-btn"
              disabled={submitting}
              type="button"
              variant="ghost"
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              className="h-11 rounded-none border-0 shadow-none"
              data-testid="cloud-create-submit-btn"
              disabled={submitting || name.trim().length === 0}
              type="submit"
              variant="default"
            >
              {submitting ? t('common.saving') : t('admin.create.submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
