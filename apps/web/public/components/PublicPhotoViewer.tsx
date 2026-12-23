import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Heart,
  Loader2,
  Maximize2,
  MessageCircle,
  MoreHorizontal,
  Share2,
} from 'lucide-react';
import { appPaths } from '@album-cloud/contracts';
import {
  CloudShareDrawer,
  type CloudShareTarget,
} from '@/components/cloud-share-drawer.js';
import { ContactMerchantDrawer } from '@/components/contact-merchant-drawer.js';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '@/design-system.js';
import { triggerBlobDownload } from '@/lib/file-sharing.js';
import { formatBytesCompact } from '@/lib/format-bytes.js';
import { formatCompactDateTime } from '@/lib/locale-format.js';
import {
  publicApiGateway,
  type PublicCloudAlbumDetail,
  type PublicStoreProfile,
} from '@/lib/public-api-gateway.js';
import {
  isVisitorFavorite,
  readVisitorCachedOriginalIds,
  recordVisitorCachedOriginal,
  recordVisitorViewHistory,
  toggleVisitorFavorite,
} from '@/lib/visitor-cloud-storage.js';
import cloudStyles from '../pages/PublicCloudPages.module.css';
import styles from './PublicPhotoViewer.module.css';

export interface PublicPhotoViewerProps {
  album: PublicCloudAlbumDetail;
  /** 与相册网格当前排序一致的媒体列表 */
  items: PublicCloudAlbumDetail['items'];
  initialMediaId: string;
  storeProfile: PublicStoreProfile | null;
  storeName: string;
  storeLogoUrl: string | null;
  /** 点击图片（未发生拖拽/捏合）时退出大图模式 */
  onClose: () => void;
}

const MAX_SCALE = 5;
const TAP_MOVE_PX = 8;
const TAP_MAX_MS = 350;

interface Transform {
  scale: number;
  x: number;
  y: number;
}

const IDENTITY: Transform = { scale: 1, x: 0, y: 0 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 访客端页内大图查看器（嵌入相册页，不占独立 URL）：
 * - 左右滑动切图（三槽轨道 + 邻图预加载，零网络请求）；
 * - 双指捏合缩放 / 放大后单指平移，缩放内容被舞台裁剪，不会遮挡底部操作栏；
 * - 单击图片退出大图模式。
 */
export function PublicPhotoViewer({
  album,
  items,
  initialMediaId,
  storeProfile,
  storeName,
  storeLogoUrl,
  onClose,
}: PublicPhotoViewerProps) {
  const { locale, t, timeZone } = useI18n();
  const [activeMediaId, setActiveMediaId] = useState(initialMediaId);
  const [favorited, setFavorited] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<CloudShareTarget | null>(null);
  const [viewingOriginalIds, setViewingOriginalIds] = useState<Set<string>>(
    () => readVisitorCachedOriginalIds(),
  );
  const [loadingOriginalId, setLoadingOriginalId] = useState<string | null>(null);
  const [transform, setTransform] = useState<Transform>(IDENTITY);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [animating, setAnimating] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const transformRef = useRef<Transform>(IDENTITY);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef<{
    startX: number;
    startY: number;
    startT: number;
    moved: boolean;
    pinched: boolean;
    axis: 'x' | 'y' | null;
    pinchDist: number;
    pinchScale: number;
    panX: number;
    panY: number;
    baseX: number;
    baseY: number;
  } | null>(null);
  const slideTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const currentIndex = useMemo(() => {
    if (!items.length) return -1;
    const found = items.findIndex((item) => item.mediaId === activeMediaId);
    return found >= 0 ? found : 0;
  }, [activeMediaId, items]);
  const currentItem = currentIndex >= 0 ? (items[currentIndex] ?? null) : null;

  const applyTransform = useCallback((next: Transform) => {
    transformRef.current = next;
    setTransform(next);
  }, []);

  // 打开期间锁定背景滚动
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (slideTimerRef.current) window.clearTimeout(slideTimerRef.current);
    };
  }, []);

  // 切图后重置缩放；写入本地收藏态与带时间戳浏览历史
  useEffect(() => {
    applyTransform(IDENTITY);
  }, [activeMediaId, applyTransform]);

  useEffect(() => {
    if (!currentItem) return;
    setFavorited(isVisitorFavorite(currentItem.mediaId));
    recordVisitorViewHistory({
      mediaId: currentItem.mediaId,
      albumSlug: album.slug,
      albumTitle: album.title,
      thumbUrl:
        currentItem.media.urls.thumbnail ??
        currentItem.media.urls.medium ??
        currentItem.media.urls.original,
      mediaKind: currentItem.media.kind,
    });
  }, [album.slug, album.title, currentItem]);

  // 预加载前后各 2 张图片（若该图片已缓存原图，则预加载原图）
  useEffect(() => {
    if (items.length < 2 || currentIndex < 0) return;
    for (const offset of [1, -1, 2, -2]) {
      const target = items[(currentIndex + offset + items.length) % items.length];
      if (!target || target.media.kind !== 'image') continue;
      const isCachedOrig = viewingOriginalIds.has(target.mediaId);
      const src =
        isCachedOrig && target.media.urls.original
          ? target.media.urls.original
          : (target.media.urls.medium ?? target.media.urls.original);
      if (src) {
        const img = new Image();
        img.src = src;
      }
    }
  }, [currentIndex, items, viewingOriginalIds]);

  const slide = useCallback(
    (dir: -1 | 0 | 1) => {
      const width = stageRef.current?.clientWidth ?? 0;
      if (slideTimerRef.current) window.clearTimeout(slideTimerRef.current);
      setDragging(false);
      setAnimating(true);
      setDragX(-dir * width);
      slideTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        if (dir !== 0 && items.length > 0) {
          const next = items[(currentIndex + dir + items.length) % items.length];
          if (next) setActiveMediaId(next.mediaId);
        }
        setDragX(0);
        setAnimating(false);
      }, 240);
    },
    [currentIndex, items],
  );

  useEffect(() => {
    if (items.length <= 1) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        slide(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        slide(1);
      } else if (event.key === 'Escape' && !contactOpen && !moreOpen && !shareTarget) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contactOpen, items.length, moreOpen, onClose, shareTarget, slide]);

  /** 限制平移范围，保证放大后的图片边缘不会离开舞台过远 */
  const clampTransform = useCallback((next: Transform): Transform => {
    const stage = stageRef.current;
    if (!stage || next.scale <= 1) return IDENTITY;
    const maxX = (stage.clientWidth * (next.scale - 1)) / 2;
    const maxY = (stage.clientHeight * (next.scale - 1)) / 2;
    return {
      scale: next.scale,
      x: clamp(next.x, -maxX, maxX),
      y: clamp(next.y, -maxY, maxY),
    };
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (animating) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pointers = [...pointersRef.current.values()];
    const base = transformRef.current;
    if (pointers.length === 1) {
      gestureRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        startT: Date.now(),
        moved: false,
        pinched: false,
        axis: null,
        pinchDist: 0,
        pinchScale: base.scale,
        panX: event.clientX,
        panY: event.clientY,
        baseX: base.x,
        baseY: base.y,
      };
    } else if (pointers.length === 2 && gestureRef.current) {
      const [a, b] = pointers as [{ x: number; y: number }, { x: number; y: number }];
      gestureRef.current.pinched = true;
      gestureRef.current.moved = true;
      gestureRef.current.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      gestureRef.current.pinchScale = base.scale;
      setDragX(0);
      setDragging(false);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || !pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pointers = [...pointersRef.current.values()];

    if (pointers.length >= 2) {
      const [a, b] = pointers as [{ x: number; y: number }, { x: number; y: number }];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.pinchDist > 0) {
        const scale = clamp((gesture.pinchScale * dist) / gesture.pinchDist, 1, MAX_SCALE);
        applyTransform(clampTransform({ ...transformRef.current, scale }));
      }
      return;
    }

    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) > TAP_MOVE_PX) {
      gesture.moved = true;
    }
    if (transformRef.current.scale > 1) {
      // 放大状态：单指平移
      if (gesture.moved) {
        applyTransform(
          clampTransform({
            scale: transformRef.current.scale,
            x: gesture.baseX + (event.clientX - gesture.panX),
            y: gesture.baseY + (event.clientY - gesture.panY),
          }),
        );
      }
      return;
    }
    if (items.length < 2) return;
    if (!gesture.axis && gesture.moved) {
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (gesture.axis === 'x') setDragging(true);
    }
    if (gesture.axis === 'x') setDragX(dx);
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    pointersRef.current.delete(event.pointerId);
    if (!gesture) return;
    if (pointersRef.current.size > 0) {
      // 捏合结束后剩余手指改为平移基准，避免跳变
      const rest = [...pointersRef.current.values()][0];
      if (rest) {
        gesture.panX = rest.x;
        gesture.panY = rest.y;
        gesture.baseX = transformRef.current.x;
        gesture.baseY = transformRef.current.y;
      }
      return;
    }
    gestureRef.current = null;
    const dx = event.clientX - gesture.startX;
    const elapsed = Date.now() - gesture.startT;

    if (!gesture.moved && !gesture.pinched && event.type !== 'pointercancel') {
      if (elapsed <= TAP_MAX_MS) onClose();
      return;
    }
    if (gesture.axis === 'x' && transformRef.current.scale <= 1) {
      const width = stageRef.current?.clientWidth ?? 1;
      const velocity = Math.abs(dx) / Math.max(1, elapsed);
      slide(Math.abs(dx) > width * 0.2 || velocity > 0.5 ? (dx < 0 ? 1 : -1) : 0);
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    const scale = clamp(
      transformRef.current.scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15),
      1,
      MAX_SCALE,
    );
    applyTransform(clampTransform({ ...transformRef.current, scale }));
  };

  const allowDownload = Boolean(album.allowDownload);
  const allowShare = album.allowShare !== false;
  const showContact = album.showContactButton !== false;

  const handleDownloadOriginal = async () => {
    if (!currentItem || downloading) return;
    if (!allowDownload) {
      showToast(t('public.cloud.photoDownloadDisabled'), { variant: 'error' });
      return;
    }
    setDownloading(true);
    try {
      const blob = await publicApiGateway.downloadMedia(currentItem.mediaId);
      triggerBlobDownload(blob, currentItem.media.originalName || `${currentItem.mediaId}.jpg`);
      showToast(t('public.cloud.photoDownloadStarted'));
    } catch {
      showToast(t('public.cloud.photoDownloadFailed'), { variant: 'error' });
    } finally {
      setDownloading(false);
    }
  };

  const handleToggleFavorite = () => {
    if (!currentItem) return;
    const result = toggleVisitorFavorite({
      mediaId: currentItem.mediaId,
      albumSlug: album.slug,
      albumTitle: album.title,
      thumbUrl:
        currentItem.media.urls.thumbnail ??
        currentItem.media.urls.medium ??
        currentItem.media.urls.original,
      mediaKind: currentItem.media.kind,
    });
    setFavorited(result.saved);
    showToast(
      result.saved ? t('public.cloud.photoFavorited') : t('public.cloud.photoUnfavorited'),
    );
  };

  const handleOpenShare = () => {
    if (!currentItem || !allowShare) return;
    setShareTarget({
      title: album.title,
      targetType: 'album',
      targetKey: album.slug,
      coverUrl:
        currentItem.media.urls.medium ??
        currentItem.media.urls.thumbnail ??
        currentItem.media.urls.original,
      itemCountLabel: t('public.cloud.photoCountTotal', { count: album.photoCount }),
    });
  };

  const hasDistinctOriginal = Boolean(
    currentItem &&
      currentItem.media.kind === 'image' &&
      currentItem.media.urls.original &&
      currentItem.media.urls.medium &&
      currentItem.media.urls.original !== currentItem.media.urls.medium,
  );
  const isViewingOriginal = Boolean(currentItem && viewingOriginalIds.has(currentItem.mediaId));
  const isLoadingOriginal = Boolean(currentItem && loadingOriginalId === currentItem.mediaId);

  const handleToggleOriginal = () => {
    if (!currentItem || !hasDistinctOriginal || isLoadingOriginal || isViewingOriginal) return;
    const targetId = currentItem.mediaId;
    const originalUrl = currentItem.media.urls.original;
    if (!originalUrl) return;
    setLoadingOriginalId(targetId);
    const probe = new Image();
    probe.onload = () => {
      if (!mountedRef.current) return;
      recordVisitorCachedOriginal(targetId);
      if (typeof window !== 'undefined' && 'caches' in window) {
        window.caches
          .open('ac-originals-v1')
          .then((cache) => cache.add(originalUrl))
          .catch(() => undefined);
      }
      setViewingOriginalIds((prev) => new Set(prev).add(targetId));
      setLoadingOriginalId((prev) => (prev === targetId ? null : prev));
    };
    probe.onerror = () => {
      if (!mountedRef.current) return;
      setLoadingOriginalId((prev) => (prev === targetId ? null : prev));
      showToast(t('public.cloud.photoDownloadFailed'), { variant: 'error' });
    };
    probe.src = originalUrl;
  };

  if (!currentItem) return null;

  const uploadedAtLabel = formatCompactDateTime(
    currentItem.mediaCreatedAt ?? currentItem.createdAt,
    locale,
    timeZone,
  );
  const originalSizeLabel = formatBytesCompact(currentItem.media.byteSize, {
    emptyLabel: '',
    zeroKbUnder1Mb: true,
  });
  const displaySrc =
    isViewingOriginal && currentItem.media.urls.original
      ? currentItem.media.urls.original
      : (currentItem.media.urls.medium ?? currentItem.media.urls.original ?? '');

  return (
    <div
      aria-label={album.title}
      aria-modal="true"
      className={styles.viewer}
      data-testid="public-photo-viewer public-photo-detail-page"
      role="dialog"
    >
      <div ref={stageRef} className={styles.stage} data-testid="public-photo-stage">
        {items.length > 1 ? (
          <span className={styles.indexPill} data-testid="public-photo-index">
            {currentIndex + 1} / {items.length}
          </span>
        ) : null}

        <div
          className={styles.gestureLayer}
          data-testid="public-photo-viewport"
          onPointerCancel={handlePointerEnd}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onWheel={handleWheel}
        >
          <div
            className={`${styles.track} ${animating && !dragging ? styles.trackAnimating : ''}`}
            style={{ transform: `translate3d(calc(-33.3333% + ${dragX}px), 0, 0)` }}
          >
            {([-1, 0, 1] as const).map((offset) => {
              const slotItem =
                offset === 0
                  ? currentItem
                  : items[(currentIndex + offset + items.length) % items.length];
              if (!slotItem || (offset !== 0 && items.length < 2)) {
                return <div key={offset} className={styles.slot} />;
              }
              const alt = slotItem.caption || slotItem.media.originalName;
              const isCurrent = offset === 0;
              const isSlotOriginal = viewingOriginalIds.has(slotItem.mediaId);
              const src = isCurrent
                ? displaySrc
                : isSlotOriginal && slotItem.media.urls.original
                  ? slotItem.media.urls.original
                  : (slotItem.media.urls.medium ?? slotItem.media.urls.original ?? '');
              const mediaStyle = isCurrent
                ? {
                    transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
                  }
                : undefined;
              return (
                <div key={offset} className={styles.slot}>
                  {slotItem.media.kind === 'video' && isCurrent ? (
                    <video
                      aria-label={alt}
                      className={styles.media}
                      controls
                      poster={slotItem.media.urls.thumbnail ?? undefined}
                      preload="metadata"
                      src={displaySrc}
                      onPointerDown={(event) => event.stopPropagation()}
                    />
                  ) : (
                    <img
                      alt={alt}
                      className={styles.media}
                      data-testid={isCurrent ? 'public-photo-image' : undefined}
                      draggable={false}
                      src={
                        slotItem.media.kind === 'video'
                          ? (slotItem.media.urls.thumbnail ?? src)
                          : src
                      }
                      style={mediaStyle}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {items.length > 1 ? (
          <>
            <button
              aria-label={t('common.previousMedia')}
              className={`${styles.navArrowBtn} ${styles.navArrowPrev}`}
              data-slot="photo-nav-arrow"
              data-testid="public-photo-prev"
              type="button"
              onClick={() => slide(-1)}
            >
              <ChevronLeft aria-hidden="true" className="size-4" />
            </button>
            <button
              aria-label={t('common.nextMedia')}
              className={`${styles.navArrowBtn} ${styles.navArrowNext}`}
              data-slot="photo-nav-arrow"
              data-testid="public-photo-next"
              type="button"
              onClick={() => slide(1)}
            >
              <ChevronRight aria-hidden="true" className="size-4" />
            </button>
          </>
        ) : null}

        {hasDistinctOriginal ? (
          <button
            aria-label={
              isViewingOriginal
                ? t('public.cloud.originalLoaded')
                : originalSizeLabel
                  ? t('public.cloud.viewOriginalWithSize', { size: originalSizeLabel })
                  : t('public.cloud.viewOriginal')
            }
            aria-pressed={isViewingOriginal}
            className={`${styles.originalToggleBtn} ${
              isViewingOriginal ? styles.originalToggleBtnActive : ''
            }`}
            data-slot="photo-original-toggle"
            data-testid="public-photo-original-toggle"
            disabled={isLoadingOriginal || isViewingOriginal}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              handleToggleOriginal();
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {isLoadingOriginal ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : isViewingOriginal ? (
              <Check aria-hidden="true" className="size-3.5" />
            ) : (
              <Maximize2 aria-hidden="true" className="size-3.5" />
            )}
            <span>
              {isLoadingOriginal
                ? t('public.cloud.loadingOriginal')
                : isViewingOriginal
                  ? t('public.cloud.originalLoaded')
                  : originalSizeLabel
                    ? t('public.cloud.viewOriginalWithSize', { size: originalSizeLabel })
                    : t('public.cloud.viewOriginal')}
            </span>
          </button>
        ) : null}

        {uploadedAtLabel || currentItem.caption ? (
          <div className={styles.captionBar} data-testid="public-photo-caption">
            {currentItem.caption ? (
              <p className={styles.captionText}>{currentItem.caption}</p>
            ) : null}
            {uploadedAtLabel ? (
              <p className={styles.captionSub}>
                {t('public.cloud.photoUploadedAt', { time: uploadedAtLabel })}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <nav
        aria-label={t('public.cloud.photoBottomBarAria')}
        className={styles.actionBar}
        data-testid="public-photo-bottom-bar"
      >
        <button
          aria-busy={downloading}
          className={styles.actionBtn}
          data-slot="photo-bottom-action"
          data-testid="photo-action-download"
          disabled={!allowDownload || downloading}
          type="button"
          onClick={() => void handleDownloadOriginal()}
        >
          {downloading ? (
            <Loader2 aria-hidden="true" className="size-5 shrink-0 animate-spin" />
          ) : (
            <Download aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.8} />
          )}
          <span className={styles.actionLabel}>
            {downloading ? t('public.cloud.photoSaving') : t('public.cloud.actionDownloadOriginal')}
          </span>
        </button>
        <button
          className={styles.actionBtn}
          data-slot="photo-bottom-action"
          data-testid="photo-action-contact"
          disabled={!showContact}
          type="button"
          onClick={() => setContactOpen(true)}
        >
          <MessageCircle aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.8} />
          <span className={styles.actionLabel}>{t('cloud.contactDrawerTitle')}</span>
        </button>
        <button
          className={styles.actionBtn}
          data-slot="photo-bottom-action"
          data-testid="photo-action-share"
          disabled={!allowShare}
          type="button"
          onClick={handleOpenShare}
        >
          <Share2 aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.8} />
          <span className={styles.actionLabel}>{t('public.cloud.shareButton')}</span>
        </button>
        <button
          aria-haspopup="dialog"
          className={styles.actionBtn}
          data-slot="photo-bottom-action"
          data-testid="photo-action-more"
          type="button"
          onClick={() => setMoreOpen(true)}
        >
          <MoreHorizontal aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.8} />
          <span className={styles.actionLabel}>{t('public.cloud.moreButton')}</span>
        </button>
      </nav>

      <Drawer open={moreOpen} onOpenChange={setMoreOpen}>
        <DrawerContent aria-label={t('public.cloud.moreMenuTitle')} data-testid="photo-more-drawer">
          <DrawerHeader>
            <DrawerTitle>{t('public.cloud.moreMenuTitle')}</DrawerTitle>
            <DrawerDescription>{t('public.cloud.moreMenuDesc')}</DrawerDescription>
          </DrawerHeader>
          <div className={cloudStyles.moreDrawerBody}>
            <div className={cloudStyles.moreSectionCard}>
              <nav className={cloudStyles.moreNavList}>
                <button
                  aria-pressed={favorited}
                  className={cloudStyles.moreNavItem}
                  data-slot="more-nav-item"
                  data-testid="photo-more-favorite"
                  type="button"
                  onClick={() => {
                    handleToggleFavorite();
                    setMoreOpen(false);
                  }}
                >
                  <span className={cloudStyles.moreNavLabel}>
                    <Heart
                      aria-hidden="true"
                      className={`size-4 text-primary ${favorited ? 'fill-current' : ''}`}
                    />
                    <span>
                      {favorited
                        ? t('public.cloud.actionSavedToMine')
                        : t('public.cloud.actionAddToMine')}
                    </span>
                  </span>
                </button>
                <Link
                  className={cloudStyles.moreNavItem}
                  data-testid="photo-more-favorites-link"
                  to={appPaths.favorites()}
                >
                  <span className={cloudStyles.moreNavLabel}>
                    <Heart aria-hidden="true" className="size-4 text-primary" />
                    <span>{t('public.cloud.myFavorites')}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                </Link>
                <Link
                  className={cloudStyles.moreNavItem}
                  data-testid="photo-more-history-link"
                  to={appPaths.history()}
                >
                  <span className={cloudStyles.moreNavLabel}>
                    <Clock aria-hidden="true" className="size-4 text-primary" />
                    <span>{t('public.cloud.viewHistory')}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                </Link>
              </nav>
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      <ContactMerchantDrawer
        bio={storeProfile?.storeDescription}
        contactQrUrl={storeProfile?.contactQrUrl}
        logoUrl={storeLogoUrl}
        open={contactOpen}
        socialLinks={storeProfile?.socialLinks ?? []}
        storeName={storeName}
        onOpenChange={setContactOpen}
      />

      <CloudShareDrawer target={shareTarget} onClose={() => setShareTarget(null)} />
    </div>
  );
}
