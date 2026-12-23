import { useRef, type MouseEvent, type PointerEvent } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

import { CloseButton } from '@/components/ui/close-button.js';
import { useI18n } from '@/design-system.js';

export interface ImageLightboxProps {
  open: boolean;
  src: string | null | undefined;
  mediaKind?: 'image' | 'video';
  poster?: string | null;
  alt?: string;
  title?: string;
  closeLabel?: string;
  imageClassName?: string;
  testId?: string;
  onOpenChange: (open: boolean) => void;
}

const DRAG_CLOSE_THRESHOLD_PX = 6;

/** 全屏图片放大预览弹窗：支持单击背景或图片任意处关闭，拖拽图片超过阈值不触发误关闭。 */
export function ImageLightbox({
  open,
  src,
  mediaKind = 'image',
  poster = null,
  alt = '',
  title,
  closeLabel,
  imageClassName = 'h-auto w-auto max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] select-none object-contain',
  testId = 'image-lightbox',
  onOpenChange,
}: ImageLightboxProps) {
  const { t } = useI18n();
  const resolvedTitle = title ?? t('common.previewImage');
  const resolvedCloseLabel = closeLabel ?? t('common.close');
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const draggedRef = useRef(false);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
    draggedRef.current = false;
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = pointerDownPosRef.current;
    if (!start || draggedRef.current) return;
    if (
      Math.hypot(event.clientX - start.x, event.clientY - start.y) >
      DRAG_CLOSE_THRESHOLD_PX
    ) {
      draggedRef.current = true;
    }
  }

  function handleContentClick(event: MouseEvent<HTMLDivElement>) {
    // 阻止事件沿 React Portal 树向上冒泡，避免拖拽或关闭灯箱时误关闭外层分享弹窗
    event.stopPropagation();
    if (draggedRef.current) {
      draggedRef.current = false;
      pointerDownPosRef.current = null;
      return;
    }
    pointerDownPosRef.current = null;
    onOpenChange(false);
  }

  return (
    <DialogPrimitive.Root open={open && Boolean(src)} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className="fixed inset-0 z-[60] bg-[var(--ac-viewer-bg)]"
          onClick={(event) => event.stopPropagation()}
        />
        <DialogPrimitive.Content
          className="fixed inset-0 z-[60] flex h-dvh w-screen cursor-zoom-out items-center justify-center p-3 focus:outline-none"
          data-slot="image-lightbox"
          data-testid={testId}
          onClick={handleContentClick}
          onPointerCancel={() => {
            pointerDownPosRef.current = null;
            draggedRef.current = false;
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
        >
          <DialogPrimitive.Title className="sr-only">{resolvedTitle}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {alt || resolvedTitle}
          </DialogPrimitive.Description>
          <DialogPrimitive.Close asChild>
            <CloseButton
              className="fixed top-3 right-3 z-10"
              label={resolvedCloseLabel}
              surface="overlay"
              onClick={(event) => event.stopPropagation()}
            />
          </DialogPrimitive.Close>
          {src ? (
            mediaKind === 'video' ? (
              <video
                aria-label={alt || resolvedTitle}
                autoPlay
                className={imageClassName}
                controls
                data-testid={`${testId}-video`}
                playsInline
                poster={poster ?? undefined}
                src={src}
                onClick={(event) => event.stopPropagation()}
              />
            ) : (
              <img
                alt={alt}
                className={imageClassName}
                draggable={false}
                src={src}
              />
            )
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
