import { useEffect, useRef, useState } from 'react';
import { Copy, Download, QrCode } from 'lucide-react';
import {
  appPaths,
  resolveLocalizedText,
  resolveSharePosterTemplateId,
  resolveStoreQrTemplateId,
} from '@album-cloud/contracts';
import { CloseButton } from '@/components/ui/close-button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { showToast } from '@/components/ui/toast.js';
import {
  useI18n,
  usePublicSettings,
  useTheme,
} from '@/design-system.js';
import { copyShareText, downloadFiles } from '@/lib/file-sharing.js';
import { createPublicShortLink } from '@/lib/short-links.js';
import {
  buildPosterTemplateLabels,
  renderSharePosterToCanvas,
} from '@/lib/styled-poster.js';
import {
  renderStoreQrDataUrl,
  resolvePreviewQrOrigin,
} from '@/lib/styled-qr.js';
import styles from './cloud-shared.module.css';

export interface CloudShareTarget {
  title: string;
  targetType: 'album' | 'folder';
  targetKey: string;
  shareUrl?: string | null;
  shortCode?: string | null;
  coverUrl?: string | null;
  itemCountLabel?: string | null;
}

export interface CloudShareDrawerProps {
  target: CloudShareTarget | null;
  onClose: () => void;
}

/**
 * 商客共用海报分享抽屉（F2-007）：
 * 对照 share1.jpg 空间分布（上半区实时海报预览卡 + 下半区圆角操作抽屉与全宽取消钮），
 * 严格沿用 v1 design-system.css 与商家端配置的海报/二维码模板，零微信小程序卡片与付费墙。
 */
export function CloudShareDrawer({ target, onClose }: CloudShareDrawerProps) {
  const { locale, t } = useI18n();
  const {
    storeName,
    storeLogoUrl,
    sharePosterSubtitle,
    sharePosterFooterText,
  } = usePublicSettings();
  const { shareTemplatePrefs } = useTheme();

  const [posterDataUrl, setPosterDataUrl] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [generatedShortPath, setGeneratedShortPath] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const origin = resolvePreviewQrOrigin();
  const canonicalPath = target
    ? target.targetType === 'folder'
      ? appPaths.folder(target.targetKey)
      : appPaths.album(target.targetKey)
    : '';

  useEffect(() => {
    if (!target || target.shareUrl?.trim() || target.shortCode || !canonicalPath) {
      setGeneratedShortPath(null);
      return;
    }
    let active = true;
    setGeneratedShortPath(null);
    void createPublicShortLink(target.targetType, target.targetKey, canonicalPath)
      .then((res) => {
        if (!active) return;
        setGeneratedShortPath(res.path);
      })
      .catch(() => {
        if (active) setGeneratedShortPath(null);
      });
    return () => {
      active = false;
    };
  }, [canonicalPath, target]);

  const resolvedShareUrl = target
    ? target.shareUrl?.trim() ||
      (target.shortCode
        ? `${origin}${appPaths.shortLink(target.shortCode)}`
        : generatedShortPath
          ? `${origin}${generatedShortPath}`
          : `${origin}${canonicalPath}`)
    : '';

  const effectiveStoreName = storeName.trim() || t('store.title');
  const effectiveTemplateId = resolveSharePosterTemplateId(
    shareTemplatePrefs.sharePosterTemplate,
  );
  const effectiveQrTemplateId = resolveStoreQrTemplateId(
    shareTemplatePrefs.storeQrTemplate,
  );
  const effectiveSubtitle = resolveLocalizedText(
    sharePosterSubtitle,
    locale,
    target?.itemCountLabel?.trim() || t('settings.sharePosterSubtitleDefault'),
  );
  const effectiveFooterText = resolveLocalizedText(
    sharePosterFooterText,
    locale,
    t('settings.sharePosterFooterDefault'),
  );

  useEffect(() => {
    if (!target || !resolvedShareUrl || typeof document === 'undefined') {
      setPosterDataUrl('');
      setQrDataUrl('');
      setQrDialogOpen(false);
      return;
    }

    let active = true;
    const canvas = canvasRef.current ?? document.createElement('canvas');
    canvasRef.current = canvas;

    void renderSharePosterToCanvas(canvas, {
      templateId: effectiveTemplateId,
      qrTemplateId: effectiveQrTemplateId,
      storeName: effectiveStoreName,
      subtitle: effectiveSubtitle,
      footerText: effectiveFooterText,
      albumTitle: target.title,
      coverUrl: target.coverUrl,
      logoUrl: storeLogoUrl,
      qrUrl: resolvedShareUrl,
      labels: buildPosterTemplateLabels(t),
    })
      .then(() => {
        if (!active) return;
        try {
          setPosterDataUrl(canvas.toDataURL('image/png'));
        } catch {
          setPosterDataUrl('');
        }
      })
      .catch(() => {
        if (active) setPosterDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [
    effectiveFooterText,
    effectiveQrTemplateId,
    effectiveStoreName,
    effectiveSubtitle,
    effectiveTemplateId,
    resolvedShareUrl,
    storeLogoUrl,
    t,
    target,
  ]);

  useEffect(() => {
    if (!target || qrDialogOpen || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, qrDialogOpen, target]);

  if (!target) return null;

  async function handleCopyLink() {
    const copied = await copyShareText(resolvedShareUrl);
    if (copied) {
      showToast(t('cloud.shareLinkCopied'));
    } else {
      showToast(t('common.actionFailed'), { variant: 'error' });
    }
  }

  async function handleDownloadPoster() {
    if (!posterDataUrl || !target) return;
    const safeName = target.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'poster';
    await downloadFiles([{ name: `${safeName}-poster.png`, url: posterDataUrl }]);
    showToast(t('cloud.sharePosterSaved'));
  }

  async function handleOpenQr() {
    if (!target || !resolvedShareUrl) return;
    setQrDialogOpen(true);
    if (qrDataUrl) return;
    try {
      const nextQr = await renderStoreQrDataUrl({
        url: resolvedShareUrl,
        storeName: effectiveStoreName,
        subtitle: target.title,
        logoUrl: storeLogoUrl,
        templateId: effectiveQrTemplateId,
      });
      setQrDataUrl(nextQr);
    } catch {
      setQrDataUrl('');
    }
  }

  return (
    <>
      <div
        aria-label={t('cloud.shareDrawerTitle', { title: target.title })}
        aria-modal="true"
        className={styles.shareOverlay}
        data-testid="cloud-share-drawer"
        role="dialog"
      >
        <div
          className={styles.sharePreviewStage}
          role="presentation"
          onClick={onClose}
        >
          <div
            className={styles.sharePreviewCard}
            data-testid="cloud-share-preview-card"
            onClick={(event) => event.stopPropagation()}
          >
            {posterDataUrl ? (
              <img
                alt={target.title}
                className={styles.sharePreviewImg}
                src={posterDataUrl}
              />
            ) : (
              <div className={styles.sharePreviewFallback}>
                <strong className="text-sm font-semibold text-foreground">
                  {target.title}
                </strong>
                <span className="text-xs">{t('cloud.sharePosterGenerating')}</span>
              </div>
            )}
          </div>
        </div>

        <div className={styles.shareSheet} data-testid="cloud-share-sheet">
          <div className={styles.shareSheetHeader}>
            <h2 className={styles.shareSheetTitle}>
              {t('cloud.shareDrawerTitle', { title: target.title })}
            </h2>
            <CloseButton size="sm" surface="subtle" onClick={onClose} />
          </div>

          <div className={styles.shareActionGrid}>
            <button
              className={styles.shareActionBtn}
              data-slot="cloud-share-action"
              data-testid="cloud-share-copy-link"
              type="button"
              onClick={() => void handleCopyLink()}
            >
              <span className={styles.shareActionIcon}>
                <Copy aria-hidden="true" className="size-4" />
              </span>
              <span>{t('cloud.shareCopyLink')}</span>
            </button>

            <button
              className={styles.shareActionBtn}
              data-slot="cloud-share-action"
              data-testid="cloud-share-download-poster"
              disabled={!posterDataUrl}
              type="button"
              onClick={() => void handleDownloadPoster()}
            >
              <span className={styles.shareActionIcon}>
                <Download aria-hidden="true" className="size-4" />
              </span>
              <span>{t('cloud.shareDownloadPoster')}</span>
            </button>

            <button
              className={styles.shareActionBtn}
              data-slot="cloud-share-action"
              data-testid="cloud-share-view-qr"
              type="button"
              onClick={() => void handleOpenQr()}
            >
              <span className={styles.shareActionIcon}>
                <QrCode aria-hidden="true" className="size-4" />
              </span>
              <span>{t('cloud.shareViewQr')}</span>
            </button>
          </div>

          <button
            className={styles.shareCancelBtn}
            data-slot="cloud-share-cancel"
            data-testid="cloud-share-cancel"
            type="button"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>

      <Dialog open={qrDialogOpen} onOpenChange={setQrDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('cloud.shareQrTitle')}</DialogTitle>
            <DialogDescription>{target.title}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center gap-3 py-2">
            {qrDataUrl ? (
              <img
                alt={target.title}
                className="w-60 max-w-full rounded-lg border border-border bg-[var(--ac-qr-surface)] p-2"
                src={qrDataUrl}
              />
            ) : (
              <div className="flex size-52 items-center justify-center rounded-lg border border-border bg-muted text-xs text-muted-foreground">
                {t('common.loading')}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
