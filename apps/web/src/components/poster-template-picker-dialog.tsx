import useEmblaCarousel from 'embla-carousel-react';
import { ChevronLeft, ChevronRight, Eye, Languages, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  normalizeLocalizedTextMap,
  resolveLocalizedText,
  type LocalizedTextMap,
  type LocalizedTextValue,
} from '@album-cloud/contracts';

import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { Input } from '@/components/ui/input.js';
import { showToast } from '@/components/ui/toast.js';
import { i18n, useI18n } from '@/design-system.js';
import {
  buildPosterTemplateLabels,
  renderSharePosterToCanvas,
  resolveSharePosterTemplateId,
  SHARE_POSTER_TEMPLATES,
  type SharePosterTemplateId,
  type SharePosterTemplateMeta,
} from '@/lib/styled-poster.js';
import { resolvePreviewQrOrigin } from '@/lib/styled-qr.js';

const POSTER_COPY_DEBOUNCE_MS = 280;
// 译文生成超时（与服务端 translateBatch 30s 对齐）
const POSTER_COPY_TRANSLATE_TIMEOUT_MS = 30_000;

export interface RenderedPosterSignature {
  baseSignature: string;
  fullSignature: string;
}

/** 按当前激活索引向两侧展开，筛选未生成、基础品牌变更或当前页文案已过期的待渲染模板。 */
export function selectPosterTemplatesToRender(opts: {
  templates: readonly SharePosterTemplateMeta[];
  activeIndex: number;
  previews: Partial<Record<SharePosterTemplateId, string>>;
  renderedSignatures: Partial<Record<SharePosterTemplateId, RenderedPosterSignature>>;
  baseSignature: string;
  fullSignature: string;
}): SharePosterTemplateMeta[] {
  const {
    templates,
    activeIndex,
    previews,
    renderedSignatures,
    baseSignature,
    fullSignature,
  } = opts;
  const total = templates.length;
  if (total === 0) return [];

  const safeActiveIndex = Math.max(0, Math.min(total - 1, activeIndex));
  const orderedIndices: number[] = [];
  for (let offset = 0; offset < total; offset++) {
    const forward = (safeActiveIndex + offset) % total;
    if (!orderedIndices.includes(forward)) orderedIndices.push(forward);
    const backward = (safeActiveIndex - offset + total) % total;
    if (!orderedIndices.includes(backward)) orderedIndices.push(backward);
  }

  const queue: SharePosterTemplateMeta[] = [];
  for (const idx of orderedIndices) {
    const tpl = templates[idx];
    if (!tpl) continue;
    const hasPreview = Boolean(previews[tpl.id]);
    const rendered = renderedSignatures[tpl.id];
    const isBaseStale =
      !hasPreview || !rendered || rendered.baseSignature !== baseSignature;
    // 文案变更仅立即刷新当前激活模板，其余已缓存模板延后到切换命中时再原地补绘
    const isActiveTextStale =
      idx === safeActiveIndex && (!rendered || rendered.fullSignature !== fullSignature);
    if (isBaseStale || isActiveTextStale) {
      queue.push(tpl);
    }
  }
  return queue;
}

interface PosterTemplatePickerDialogProps {
  open: boolean;
  value: SharePosterTemplateId;
  storeName: string;
  subtitle: LocalizedTextValue | null;
  footerText: LocalizedTextValue | null;
  editableCopy?: boolean;
  logoUrl?: string | null;
  qrTemplateId?: string | null;
  onOpenChange: (open: boolean) => void;
  onTranslateCopy?: (payload: {
    sourceLocale: CopyLocale;
    targetLocale: CopyLocale;
    subtitle: string | null;
    footerText: string | null;
    signal?: AbortSignal;
  }) => Promise<{
    targetLocale: CopyLocale;
    subtitle: string | null;
    footerText: string | null;
  }>;
  onApply: (payload: {
    templateId: SharePosterTemplateId;
    subtitle: LocalizedTextMap | null;
    footerText: LocalizedTextMap | null;
    copyDirty: boolean;
  }) => void | Promise<void>;
}

export type PosterCopyLocale = 'zh-CN' | 'en-US';
type CopyLocale = PosterCopyLocale;

/** 按当前界面 i18n 语言返回海报文案翻译的目标语言。 */
export function resolvePosterCopyTargetLocale(
  currentUiLocale: CopyLocale,
): CopyLocale {
  return currentUiLocale === 'zh-CN' ? 'en-US' : 'zh-CN';
}

/** 将译文接口返回写入对应目标语言槽位；源文案为空时清空该目标槽位，未返回译文时保持旧值。 */
export function mergeTranslatedPosterCopy(opts: {
  draftMap: LocalizedTextMap;
  targetLocale: CopyLocale;
  sourceHasText: boolean;
  translatedText: string | null | undefined;
  maxLength: number;
}): LocalizedTextMap {
  const next: LocalizedTextMap = { ...opts.draftMap };
  if (!opts.sourceHasText) {
    delete next[opts.targetLocale];
    return next;
  }
  const clean = opts.translatedText?.trim().slice(0, opts.maxLength);
  if (clean) {
    next[opts.targetLocale] = clean;
  }
  return next;
}

function toEditableCopyMap(
  val: LocalizedTextValue | null | undefined,
  fallbackLocale: CopyLocale,
  maxLength: number,
): LocalizedTextMap {
  if (val == null) return {};
  if (typeof val === 'string') {
    const trimmed = val.trim().slice(0, maxLength);
    if (!trimmed) return {};
    const inferred: CopyLocale = /[\u4e00-\u9fff]/.test(trimmed)
      ? 'zh-CN'
      : fallbackLocale;
    return { [inferred]: trimmed };
  }
  return normalizeLocalizedTextMap(val, maxLength);
}

function toCopyPayloadOrNull(map: LocalizedTextMap, maxLength: number): LocalizedTextMap | null {
  const clean = normalizeLocalizedTextMap(map, maxLength);
  return Object.keys(clean).length > 0 ? clean : null;
}

/** 构造保存/提交的海报文案载荷：当当前界面语言两项文案全部清空时，双语一并置空还原默认。 */
export function resolvePosterCopyForApply(opts: {
  editableCopy: boolean;
  hasSourceText: boolean;
  draftSubtitleMap: LocalizedTextMap;
  draftFooterMap: LocalizedTextMap;
}): {
  subtitle: LocalizedTextMap | null;
  footerText: LocalizedTextMap | null;
} {
  if (!opts.editableCopy || !opts.hasSourceText) {
    return { subtitle: null, footerText: null };
  }
  return {
    subtitle: toCopyPayloadOrNull(opts.draftSubtitleMap, 120),
    footerText: toCopyPayloadOrNull(opts.draftFooterMap, 240),
  };
}

function serializeCopyMaps(sub: LocalizedTextMap, foot: LocalizedTextMap): string {
  return JSON.stringify([
    sub['zh-CN'] ?? '',
    sub['en-US'] ?? '',
    sub['es-ES'] ?? '',
    foot['zh-CN'] ?? '',
    foot['en-US'] ?? '',
    foot['es-ES'] ?? '',
  ]);
}

/** 分享海报模板左右滑屏选择弹窗：商家端支持双语编辑顶部/底栏文案（含恢复默认与 dirty-check），用户端仅开放模板切换并预览数据库文案。 */
export function PosterTemplatePickerDialog({
  open,
  value,
  storeName,
  subtitle,
  footerText,
  editableCopy = false,
  logoUrl,
  qrTemplateId,
  onOpenChange,
  onTranslateCopy,
  onApply,
}: PosterTemplatePickerDialogProps) {
  const { locale, t } = useI18n();
  const initialIndex = Math.max(
    0,
    SHARE_POSTER_TEMPLATES.findIndex((tpl) => tpl.id === resolveSharePosterTemplateId(value)),
  );
  const currentUiLocale: CopyLocale = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [draftSubtitleMap, setDraftSubtitleMap] = useState<LocalizedTextMap>(() =>
    toEditableCopyMap(subtitle, currentUiLocale, 120),
  );
  const [draftFooterMap, setDraftFooterMap] = useState<LocalizedTextMap>(() =>
    toEditableCopyMap(footerText, currentUiLocale, 240),
  );
  const [previewSubtitleMap, setPreviewSubtitleMap] = useState<LocalizedTextMap>(() =>
    toEditableCopyMap(subtitle, currentUiLocale, 120),
  );
  const [previewFooterMap, setPreviewFooterMap] = useState<LocalizedTextMap>(() =>
    toEditableCopyMap(footerText, currentUiLocale, 240),
  );
  const initialCopySnapshotRef = useRef<string>('');
  const wasOpenRef = useRef(false);
  const hasUserEditedRef = useRef(false);
  const translateAbortRef = useRef<AbortController | null>(null);
  const [isComposing, setIsComposing] = useState(false);
  const [translating, setTranslating] = useState(false);
  // 最近一次翻译成功后的文案快照；用于判断编辑后是否已重新翻译
  const [syncedSnapshot, setSyncedSnapshot] = useState<string | null>(null);
  const [renderingTranslatedPoster, setRenderingTranslatedPoster] = useState(false);
  const [saving, setSaving] = useState(false);
  const [zoomedPreview, setZoomedPreview] = useState<{
    url: string;
    testId: string;
    title: string;
  } | null>(null);
  const [previews, setPreviews] = useState<Partial<Record<SharePosterTemplateId, string>>>({});
  const previewsRef = useRef<Partial<Record<SharePosterTemplateId, string>>>({});
  const renderedSignaturesRef = useRef<
    Partial<Record<SharePosterTemplateId, RenderedPosterSignature>>
  >({});
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    startIndex: initialIndex,
  });

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      hasUserEditedRef.current = false;
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      setZoomedPreview(null);
      setIsComposing(false);
      setTranslating(false);
      setSyncedSnapshot(null);
      setRenderingTranslatedPoster(false);
      setSaving(false);
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    const nextSub = toEditableCopyMap(subtitle, currentUiLocale, 120);
    const nextFoot = toEditableCopyMap(footerText, currentUiLocale, 240);
    if (justOpened) {
      const targetIdx = Math.max(
        0,
        SHARE_POSTER_TEMPLATES.findIndex((tpl) => tpl.id === resolveSharePosterTemplateId(value)),
      );
      hasUserEditedRef.current = false;
      setSyncedSnapshot(null);
      setActiveIndex(targetIdx);
      setIsComposing(false);
      setDraftSubtitleMap(nextSub);
      setDraftFooterMap(nextFoot);
      setPreviewSubtitleMap(nextSub);
      setPreviewFooterMap(nextFoot);
      initialCopySnapshotRef.current = serializeCopyMaps(nextSub, nextFoot);
      emblaApi?.scrollTo(targetIdx, true);
      return;
    }
    // 弹窗刚打开后异步拉回最新库配置时，仅在用户尚未开始编辑时同步草稿
    if (!hasUserEditedRef.current && !translating && !saving) {
      setDraftSubtitleMap(nextSub);
      setDraftFooterMap(nextFoot);
      setPreviewSubtitleMap(nextSub);
      setPreviewFooterMap(nextFoot);
      initialCopySnapshotRef.current = serializeCopyMaps(nextSub, nextFoot);
    }
  }, [currentUiLocale, emblaApi, footerText, open, saving, subtitle, translating, value]);

  useEffect(() => {
    if (!open || !emblaApi) return;
    const targetIdx = Math.max(
      0,
      SHARE_POSTER_TEMPLATES.findIndex((tpl) => tpl.id === resolveSharePosterTemplateId(value)),
    );
    emblaApi.scrollTo(targetIdx, true);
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

  // 仅在可编辑模式下同步输入停顿后的预览文案，避免逐字击键触发重绘
  useEffect(() => {
    if (!open || !editableCopy || isComposing) return;
    if (
      serializeCopyMaps(draftSubtitleMap, draftFooterMap) ===
      serializeCopyMaps(previewSubtitleMap, previewFooterMap)
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setPreviewSubtitleMap(draftSubtitleMap);
      setPreviewFooterMap(draftFooterMap);
    }, POSTER_COPY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [
    draftFooterMap,
    draftSubtitleMap,
    editableCopy,
    isComposing,
    open,
    previewFooterMap,
    previewSubtitleMap,
  ]);

  const flushPreviewCopy = useCallback(() => {
    setIsComposing(false);
    setPreviewSubtitleMap(draftSubtitleMap);
    setPreviewFooterMap(draftFooterMap);
  }, [draftFooterMap, draftSubtitleMap]);

  const previewLocale: CopyLocale = currentUiLocale;
  const labels = useMemo(() => buildPosterTemplateLabels(t), [t]);
  const resolvedStoreName = storeName.trim() || t('store.title');
  const defaultPreviewSubtitle = i18n.t('settings.sharePosterSubtitleDefault', {
    lng: previewLocale,
  });
  const defaultPreviewFooter = i18n.t('settings.sharePosterFooterDefault', {
    lng: previewLocale,
  });
  const effectiveSubtitle = resolveLocalizedText(
    editableCopy ? previewSubtitleMap : subtitle,
    previewLocale,
    defaultPreviewSubtitle,
  );
  const effectiveFooterText = resolveLocalizedText(
    editableCopy ? previewFooterMap : footerText,
    previewLocale,
    defaultPreviewFooter,
  );
  const baseSignature = useMemo(
    () =>
      JSON.stringify([
        logoUrl ?? '',
        qrTemplateId ?? '',
        resolvedStoreName,
        labels,
      ]),
    [labels, logoUrl, qrTemplateId, resolvedStoreName],
  );
  const fullSignature = useMemo(
    () =>
      `${baseSignature}::${JSON.stringify([effectiveSubtitle, effectiveFooterText])}`,
    [baseSignature, effectiveFooterText, effectiveSubtitle],
  );

  // 原地平滑刷新：不预先清空旧图；首次/品牌变更补齐 12 张，文案编辑仅立即重绘当前激活模板
  useEffect(() => {
    if (!open) return;
    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex,
      previews: previewsRef.current,
      renderedSignatures: renderedSignaturesRef.current,
      baseSignature,
      fullSignature,
    });
    if (queue.length === 0) return;

    const storeOrigin = resolvePreviewQrOrigin();
    if (!storeOrigin) return;
    let active = true;

    void (async () => {
      for (let idx = 0; idx < queue.length; idx++) {
        if (!active) return;
        // 当前页即刻渲染；其余背景缩略图让出主线程片刻以保持输入与滑动流畅
        if (idx > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (!active) return;
        }
        const tpl = queue[idx]!;
        const canvas = document.createElement('canvas');
        const dataUrl = await renderSharePosterToCanvas(canvas, {
          templateId: tpl.id,
          qrTemplateId,
          storeName: resolvedStoreName,
          subtitle: effectiveSubtitle,
          footerText: effectiveFooterText,
          albumTitle: resolvedStoreName,
          logoUrl,
          qrUrl: storeOrigin,
          labels,
        });
        if (!active || !dataUrl) continue;
        previewsRef.current[tpl.id] = dataUrl;
        renderedSignaturesRef.current[tpl.id] = { baseSignature, fullSignature };
        setPreviews((prev) =>
          prev[tpl.id] === dataUrl ? prev : { ...prev, [tpl.id]: dataUrl },
        );
      }
    })();

    return () => {
      active = false;
    };
  }, [
    activeIndex,
    baseSignature,
    effectiveFooterText,
    effectiveSubtitle,
    fullSignature,
    labels,
    logoUrl,
    open,
    qrTemplateId,
    resolvedStoreName,
  ]);

  const activeTemplateId = resolveSharePosterTemplateId(
    SHARE_POSTER_TEMPLATES[activeIndex]?.id ?? value,
  );

  const updateDraftField = useCallback(
    (field: 'subtitle' | 'footerText', nextVal: string) => {
      hasUserEditedRef.current = true;
      if (field === 'subtitle') {
        setDraftSubtitleMap((prev) => ({ ...prev, [currentUiLocale]: nextVal }));
      } else {
        setDraftFooterMap((prev) => ({ ...prev, [currentUiLocale]: nextVal }));
      }
    },
    [currentUiLocale],
  );

  // 文案相对初始值有改动、且尚未对当前文案成功翻译时锁定保存；源语言文案全空（清空还原默认）无需翻译
  const currentCopySnapshot = serializeCopyMaps(draftSubtitleMap, draftFooterMap);
  const hasSourceText = Boolean(
    draftSubtitleMap[currentUiLocale]?.trim() || draftFooterMap[currentUiLocale]?.trim(),
  );
  const saveLocked =
    editableCopy &&
    hasSourceText &&
    currentCopySnapshot !== initialCopySnapshotRef.current &&
    currentCopySnapshot !== syncedSnapshot;

  const handleGenerateTranslation = useCallback(async () => {
    if (!onTranslateCopy || translating || saving) return;
    const sourceLocale = currentUiLocale;
    const targetLocale = resolvePosterCopyTargetLocale(sourceLocale);
    const sourceSub = draftSubtitleMap[sourceLocale]?.trim() || null;
    const sourceFoot = draftFooterMap[sourceLocale]?.trim() || null;
    if (!sourceSub && !sourceFoot) {
      showToast(t('settings.posterCopyTranslateEmpty'), { variant: 'error' });
      return;
    }

    translateAbortRef.current?.abort();
    const controller = new AbortController();
    translateAbortRef.current = controller;
    let timedOut = false;
    const timeoutTimer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, POSTER_COPY_TRANSLATE_TIMEOUT_MS);
    setTranslating(true);
    try {
      const translated = await onTranslateCopy({
        sourceLocale,
        targetLocale,
        subtitle: sourceSub,
        footerText: sourceFoot,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        if (timedOut) {
          showToast(t('settings.posterCopyTranslateTimeout'), { variant: 'error' });
        }
        return;
      }
      const resolvedTarget = translated.targetLocale ?? targetLocale;
      const nextSub = mergeTranslatedPosterCopy({
        draftMap: draftSubtitleMap,
        targetLocale: resolvedTarget,
        sourceHasText: Boolean(sourceSub),
        translatedText: translated.subtitle,
        maxLength: 120,
      });
      const nextFoot = mergeTranslatedPosterCopy({
        draftMap: draftFooterMap,
        targetLocale: resolvedTarget,
        sourceHasText: Boolean(sourceFoot),
        translatedText: translated.footerText,
        maxLength: 240,
      });
      setDraftSubtitleMap(nextSub);
      setPreviewSubtitleMap(nextSub);
      setDraftFooterMap(nextFoot);
      setPreviewFooterMap(nextFoot);
      hasUserEditedRef.current = true;
      setSyncedSnapshot(serializeCopyMaps(nextSub, nextFoot));
      showToast(t('settings.posterCopyTranslationReady'));
    } catch (error) {
      if (timedOut) {
        showToast(t('settings.posterCopyTranslateTimeout'), { variant: 'error' });
        return;
      }
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return;
      }
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      window.clearTimeout(timeoutTimer);
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
      }
      setTranslating(false);
    }
  }, [
    currentUiLocale,
    draftFooterMap,
    draftSubtitleMap,
    onTranslateCopy,
    saving,
    t,
    translating,
  ]);

  const handleViewTranslatedPoster = useCallback(async () => {
    if (translating || renderingTranslatedPoster) return;
    const storeOrigin = resolvePreviewQrOrigin();
    if (!storeOrigin) return;
    const targetPosterLocale = resolvePosterCopyTargetLocale(currentUiLocale);
    const targetLabels = buildPosterTemplateLabels((key) =>
      i18n.t(key, { lng: targetPosterLocale }),
    );
    const previewSubMap = hasSourceText ? draftSubtitleMap : {};
    const previewFootMap = hasSourceText ? draftFooterMap : {};
    const targetSub = resolveLocalizedText(
      previewSubMap,
      targetPosterLocale,
      i18n.t('settings.sharePosterSubtitleDefault', {
        lng: targetPosterLocale,
      }),
    );
    const targetFoot = resolveLocalizedText(
      previewFootMap,
      targetPosterLocale,
      i18n.t('settings.sharePosterFooterDefault', {
        lng: targetPosterLocale,
      }),
    );

    setRenderingTranslatedPoster(true);
    try {
      const canvas = document.createElement('canvas');
      const dataUrl = await renderSharePosterToCanvas(canvas, {
        templateId: activeTemplateId,
        qrTemplateId,
        storeName: resolvedStoreName,
        subtitle: targetSub,
        footerText: targetFoot,
        albumTitle: resolvedStoreName,
        logoUrl,
        qrUrl: storeOrigin,
        labels: targetLabels,
      });
      if (dataUrl) {
        setZoomedPreview({
          url: dataUrl,
          testId: 'poster-translated-lightbox',
          title: t('settings.posterCopyTranslatedTitle'),
        });
      }
    } finally {
      setRenderingTranslatedPoster(false);
    }
  }, [
    activeTemplateId,
    currentUiLocale,
    draftFooterMap,
    draftSubtitleMap,
    hasSourceText,
    logoUrl,
    qrTemplateId,
    renderingTranslatedPoster,
    resolvedStoreName,
    t,
    translating,
  ]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] w-[min(94vw,32rem)] shadow-[var(--ac-shadow-md)]">
        <DialogHeader>
          <DialogTitle className="text-base">
            {t('settings.sharePosterTemplate')}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
          <DialogDescription className="sr-only">
            {t('settings.sharePosterTemplate')}
          </DialogDescription>

          <div className="relative px-10">
            <div ref={emblaRef} className="overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted/25">
              <div className="flex">
                {SHARE_POSTER_TEMPLATES.map((tpl) => {
                  const previewUrl = previews[tpl.id];
                  return (
                    <div
                      key={tpl.id}
                      className="flex min-w-0 flex-[0_0_100%] flex-col items-center justify-center p-2.5"
                      data-testid={`poster-template-slide-${tpl.id}`}
                    >
                      <div className="aspect-[750/1220] w-full max-w-[13rem] max-h-[38vh] overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-background shadow-[var(--ac-shadow-xs)]">
                        {previewUrl ? (
                          <button
                            aria-label={t(tpl.labelKey)}
                            className="size-full cursor-zoom-in border-0 bg-transparent p-0"
                            data-slot="poster-zoom-trigger"
                            data-testid={`poster-template-zoom-${tpl.id}`}
                            type="button"
                            onClick={() =>
                              setZoomedPreview({
                                url: previewUrl,
                                testId: 'poster-template-lightbox',
                                title: t('settings.sharePosterTemplate'),
                              })
                            }
                          >
                            <img
                              alt={t(tpl.labelKey)}
                              className="h-full w-full object-contain"
                              src={previewUrl}
                            />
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
            {SHARE_POSTER_TEMPLATES.map((tpl, idx) => {
              const thumbUrl = previews[tpl.id];
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={tpl.id}
                  aria-label={`#${tpl.order} ${t(tpl.labelKey)}`}
                  aria-pressed={isSelected}
                  className={
                    isSelected
                      ? 'relative aspect-[750/1220] w-full overflow-hidden rounded-[var(--ac-panel-radius)] border border-primary p-0 ring-2 ring-primary/30 transition-all'
                      : 'relative aspect-[750/1220] w-full overflow-hidden rounded-[var(--ac-panel-radius)] border border-border p-0 opacity-65 transition-all hover:opacity-100'
                  }
                  data-slot="poster-thumb"
                  data-testid={`poster-template-dot-${tpl.id}`}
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

          {editableCopy ? (
            <div className="grid grid-cols-1 gap-2 border-t border-border/60 pt-2.5">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('settings.sharePosterSubtitle')}
                <Input
                  data-testid="poster-picker-subtitle"
                  disabled={translating || saving}
                  maxLength={120}
                  placeholder={i18n.t('settings.sharePosterSubtitlePlaceholder', {
                    lng: currentUiLocale,
                  })}
                  value={draftSubtitleMap[currentUiLocale] ?? ''}
                  onBlur={flushPreviewCopy}
                  onChange={(event) =>
                    updateDraftField('subtitle', event.target.value)
                  }
                  onCompositionEnd={() => setIsComposing(false)}
                  onCompositionStart={() => setIsComposing(true)}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('settings.sharePosterFooterText')}
                <textarea
                  className="min-h-[56px] w-full rounded-[var(--ac-input-radius)] border border-input bg-background px-3 py-2 text-sm text-foreground outline-none ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  data-testid="poster-picker-footer"
                  disabled={translating || saving}
                  maxLength={240}
                  placeholder={i18n.t('settings.sharePosterFooterPlaceholder', {
                    lng: currentUiLocale,
                  })}
                  value={draftFooterMap[currentUiLocale] ?? ''}
                  onBlur={flushPreviewCopy}
                  onChange={(event) =>
                    updateDraftField('footerText', event.target.value)
                  }
                  onCompositionEnd={() => setIsComposing(false)}
                  onCompositionStart={() => setIsComposing(true)}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {onTranslateCopy ? (
                  <Button
                    data-testid="poster-copy-generate-translation"
                    disabled={translating || saving}
                    size="sm"
                    type="button"
                    variant="secondary"
                    onClick={() => void handleGenerateTranslation()}
                  >
                    {translating ? (
                      <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    ) : (
                      <Languages className="mr-1.5 size-3.5" />
                    )}
                    {translating
                      ? t('settings.posterCopyTranslating')
                      : t('settings.posterCopyGenerateTranslation')}
                  </Button>
                ) : null}
                <Button
                  data-testid="poster-copy-view-translated"
                  disabled={translating || renderingTranslatedPoster || saveLocked}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void handleViewTranslatedPoster()}
                >
                  <Eye className="mr-1.5 size-3.5" />
                  {t('settings.posterCopyViewTranslated')}
                </Button>
              </div>
              <span className="text-[11px] text-muted-foreground">
                {t('settings.posterCopyClearHint')}
              </span>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {activeIndex + 1} / {SHARE_POSTER_TEMPLATES.length}
            </span>
            <div className="flex items-center gap-2">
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
                data-testid="poster-template-apply"
                aria-disabled={saveLocked || undefined}
                className={saveLocked ? 'opacity-50' : undefined}
                disabled={saving || translating}
                size="sm"
                type="button"
                onClick={() => {
                  if (saveLocked) {
                    showToast(t('settings.posterCopySaveLocked'), { variant: 'error' });
                    return;
                  }
                  setSaving(true);
                  const {
                    subtitle: cleanSub,
                    footerText: cleanFoot,
                  } = resolvePosterCopyForApply({
                    editableCopy,
                    hasSourceText,
                    draftSubtitleMap,
                    draftFooterMap,
                  });
                  const copyDirty =
                    editableCopy &&
                    serializeCopyMaps(
                      cleanSub ?? {},
                      cleanFoot ?? {},
                    ) !== initialCopySnapshotRef.current;
                  void Promise.resolve(
                    onApply({
                      templateId: activeTemplateId,
                      subtitle: editableCopy ? cleanSub : null,
                      footerText: editableCopy ? cleanFoot : null,
                      copyDirty,
                    }),
                  )
                    .then(() => {
                      onOpenChange(false);
                    })
                    .catch(() => {
                      // 失败反馈由调用方处理，保留弹窗以便重试
                    })
                    .finally(() => {
                      setSaving(false);
                    });
                }}
              >
                {t('settings.posterPickerApply')}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>

      <ImageLightbox
        imageClassName="aspect-[750/1220] h-auto w-auto max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] select-none object-contain"
        open={Boolean(zoomedPreview)}
        src={zoomedPreview?.url ?? null}
        testId={zoomedPreview?.testId ?? 'poster-template-lightbox'}
        title={zoomedPreview?.title ?? t('settings.sharePosterTemplate')}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setZoomedPreview(null);
        }}
      />
    </Dialog>
  );
}
