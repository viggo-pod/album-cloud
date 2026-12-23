import useEmblaCarousel from 'embla-carousel-react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { useI18n } from '@/design-system.js';
import {
  renderStoreQrDataUrl,
  resolvePreviewQrOrigin,
  resolveStoreQrTemplateId,
  STORE_QR_TEMPLATES,
  type StoreQrTemplateId,
} from '@/lib/styled-qr.js';

interface QrTemplatePickerDialogProps {
  open: boolean;
  value: StoreQrTemplateId;
  storeName: string;
  logoUrl?: string | null;
  onOpenChange: (open: boolean) => void;
  onApply: (templateId: StoreQrTemplateId) => void;
}

/** 店铺二维码模板左右滑屏选择弹窗：仅展示二维码样式预览与序号，不显示模板名称，仅应用模板 ID。 */
export function QrTemplatePickerDialog({
  open,
  value,
  storeName,
  logoUrl,
  onOpenChange,
  onApply,
}: QrTemplatePickerDialogProps) {
  const { t } = useI18n();
  const initialIndex = Math.max(
    0,
    STORE_QR_TEMPLATES.findIndex((tpl) => tpl.id === resolveStoreQrTemplateId(value)),
  );
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [zoomedPreviewUrl, setZoomedPreviewUrl] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Partial<Record<StoreQrTemplateId, string>>>({});
  const previewsRef = useRef<Partial<Record<StoreQrTemplateId, string>>>({});
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    startIndex: initialIndex,
  });

  useEffect(() => {
    if (!open) {
      setZoomedPreviewUrl(null);
      return;
    }
    const targetIdx = Math.max(
      0,
      STORE_QR_TEMPLATES.findIndex((tpl) => tpl.id === resolveStoreQrTemplateId(value)),
    );
    setActiveIndex(targetIdx);
    emblaApi?.scrollTo(targetIdx, true);
  }, [emblaApi, open, value]);

  useEffect(() => {
    if (!emblaApi) return;
    const onSelect = () => {
      setActiveIndex(emblaApi.selectedScrollSnap());
    };
    emblaApi.on('select', onSelect);
    emblaApi.on('reInit', onSelect);
    return () => {
      emblaApi.off('select', onSelect);
      emblaApi.off('reInit', onSelect);
    };
  }, [emblaApi]);

  useEffect(() => {
    previewsRef.current = {};
    setPreviews({});
  }, [logoUrl, storeName, t]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const total = STORE_QR_TEMPLATES.length;
    const orderedIndices: number[] = [];
    for (let offset = 0; offset < total; offset++) {
      const forward = (activeIndex + offset) % total;
      if (!orderedIndices.includes(forward)) orderedIndices.push(forward);
      const backward = (activeIndex - offset + total) % total;
      if (!orderedIndices.includes(backward)) orderedIndices.push(backward);
    }

    const storeOrigin = resolvePreviewQrOrigin();
    if (!storeOrigin) return;

    void (async () => {
      for (const idx of orderedIndices) {
        if (!active) return;
        const tpl = STORE_QR_TEMPLATES[idx];
        if (!tpl || previewsRef.current[tpl.id]) continue;
        const dataUrl = await renderStoreQrDataUrl({
          templateId: tpl.id,
          url: storeOrigin,
          storeName: storeName.trim(),
          fallbackStoreName: t('store.title'),
          subtitle: t(tpl.tagKey),
          logoUrl,
        });
        if (!active || !dataUrl) continue;
        previewsRef.current[tpl.id] = dataUrl;
        setPreviews((prev) => ({ ...prev, [tpl.id]: dataUrl }));
      }
    })();

    return () => {
      active = false;
    };
  }, [activeIndex, logoUrl, open, storeName, t]);

  const activeTemplateId = resolveStoreQrTemplateId(
    STORE_QR_TEMPLATES[activeIndex]?.id ?? value,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] w-[min(94vw,32rem)] shadow-[var(--ac-shadow-md)]">
        <DialogHeader>
          <DialogTitle className="text-base">
            {t('settings.storeQrTemplate')}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
          <DialogDescription className="sr-only">
            {t('settings.storeQrTemplate')}
          </DialogDescription>

          <div className="relative px-10">
            <div ref={emblaRef} className="overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted/25">
              <div className="flex">
                {STORE_QR_TEMPLATES.map((tpl) => {
                  const previewUrl = previews[tpl.id];
                  return (
                    <div
                      key={tpl.id}
                      className="flex min-w-0 flex-[0_0_100%] flex-col items-center justify-center p-2.5"
                      data-testid={`qr-template-slide-${tpl.id}`}
                    >
                      <div className="aspect-[600/650] w-full max-w-[14.5rem] max-h-[42vh] overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-background shadow-[var(--ac-shadow-xs)]">
                        {previewUrl ? (
                          <button
                            aria-label={t(tpl.labelKey)}
                            className="size-full cursor-zoom-in border-0 bg-transparent p-0"
                            data-slot="qr-zoom-trigger"
                            data-testid={`qr-template-zoom-${tpl.id}`}
                            type="button"
                            onClick={() => setZoomedPreviewUrl(previewUrl)}
                          >
                            <img alt={t(tpl.labelKey)} className="h-full w-full object-contain" src={previewUrl} />
                          </button>
                        ) : (
                          <div aria-hidden="true" className="h-full w-full animate-pulse bg-muted/60" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <Button
              aria-label={t('settings.posterPickerPrev')}
              className="absolute top-1/2 left-0 z-10 size-9 -translate-y-1/2 rounded-full bg-card/95 backdrop-blur-sm"
              size="icon"
              type="button"
              variant="outline"
              onClick={() => emblaApi?.scrollPrev()}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              aria-label={t('settings.posterPickerNext')}
              className="absolute top-1/2 right-0 z-10 size-9 -translate-y-1/2 rounded-full bg-card/95 backdrop-blur-sm"
              size="icon"
              type="button"
              variant="outline"
              onClick={() => emblaApi?.scrollNext()}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>

          <div className="grid grid-cols-6 gap-1.5">
            {STORE_QR_TEMPLATES.map((tpl, idx) => {
              const thumbUrl = previews[tpl.id];
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={tpl.id}
                  aria-label={`#${tpl.order} ${t(tpl.labelKey)}`}
                  aria-pressed={isSelected}
                  className={
                    isSelected
                      ? 'relative aspect-[600/650] w-full overflow-hidden rounded-[var(--ac-panel-radius)] border border-primary p-0 ring-2 ring-primary/30 transition-all'
                      : 'relative aspect-[600/650] w-full overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-0 opacity-65 transition-all hover:opacity-100'
                  }
                  data-slot="qr-thumb"
                  data-testid={`qr-template-dot-${tpl.id}`}
                  type="button"
                  onClick={() => emblaApi?.scrollTo(idx)}
                >
                  {thumbUrl ? (
                    <img alt="" className="size-full object-cover" src={thumbUrl} />
                  ) : (
                    <span className="block size-full animate-pulse bg-muted/60" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {activeIndex + 1} / {STORE_QR_TEMPLATES.length}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="qr-template-apply"
                size="sm"
                type="button"
                onClick={() => {
                  onApply(activeTemplateId);
                  onOpenChange(false);
                }}
              >
                {t('settings.posterPickerApply')}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>

      <ImageLightbox
        imageClassName="aspect-[600/650] h-auto w-auto max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] select-none object-contain"
        open={Boolean(zoomedPreviewUrl)}
        src={zoomedPreviewUrl}
        testId="qr-template-lightbox"
        title={t('settings.storeQrTemplate')}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setZoomedPreviewUrl(null);
        }}
      />
    </Dialog>
  );
}
