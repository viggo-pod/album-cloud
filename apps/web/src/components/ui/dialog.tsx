import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

import { cn } from '@/lib/utils.js';
import { CloseButton } from './close-button.js';
import { shouldIgnoreOutsideInteraction } from './overlay-utils.js';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-[var(--ac-backdrop)] backdrop-blur-[1px]',
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export interface DialogContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  overlayClassName?: string;
}

const DIALOG_OUTSIDE_EXEMPT_SELECTOR =
  '[data-slot="image-lightbox"], [data-slot="select-content"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/**
 * 计算软键盘弹起时弹窗需要向上偏移的像素值：
 * 1. 桌面端（宽度 >= 768px）不产生偏移（返回 0）。
 * 2. 移动端软键盘未弹起或高度未超过 100px 阈值时不产生偏移（返回 0）。
 * 3. 软键盘弹起（keyboardHeight > 100px）时，返回 Math.round(keyboardHeight / 2)，
 *    精确使弹窗保持在键盘上方剩余可视空间的垂直中心。
 */
export function calculateKeyboardOffset(win?: {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: { height: number } | null;
}): number {
  if (!win || !win.visualViewport) return 0;
  if (win.innerWidth >= 768) return 0;
  const keyboardHeight = Math.max(0, win.innerHeight - win.visualViewport.height);
  if (keyboardHeight > 100) {
    return Math.round(keyboardHeight / 2);
  }
  return 0;
}

/**
 * 监听移动端软键盘 / visualViewport 弹起与收起：
 * 当移动端用户在弹窗内聚焦输入框导致软键盘弹起时，
 * 计算需要向上偏移的高度，使弹窗卡片在软键盘上方的剩余可视空间中始终保持正居中，
 * 彻底避免输入法遮挡输入框和底部的「确定/取消」按钮。
 */
export function useVirtualKeyboardOffset(): number {
  const [offsetY, setOffsetY] = React.useState(0);

  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;

    const viewport = window.visualViewport;
    const handleViewportChange = () => {
      const next = calculateKeyboardOffset(window);
      setOffsetY((prev) => (prev !== next ? next : prev));
    };

    viewport.addEventListener('resize', handleViewportChange);
    viewport.addEventListener('scroll', handleViewportChange);
    handleViewportChange();

    return () => {
      viewport.removeEventListener('resize', handleViewportChange);
      viewport.removeEventListener('scroll', handleViewportChange);
    };
  }, []);

  return offsetY;
}

export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(
  (
    {
      className,
      overlayClassName,
      children,
      style,
      onInteractOutside,
      onPointerDownOutside,
      ...props
    },
    ref,
  ) => {
    const keyboardOffset = useVirtualKeyboardOffset();

    return (
      <DialogPortal>
        <DialogOverlay className={overlayClassName} />
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            'fixed top-[45%] sm:top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[min(calc(100vw-24px),560px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-card text-card-foreground shadow-2xl outline-none transition-[transform] duration-150 ease-out',
            className,
          )}
          style={{
            ...(keyboardOffset > 0
              ? { transform: `translate(-50%, calc(-50% - ${keyboardOffset}px))` }
              : {}),
            ...style,
          }}
          onInteractOutside={(event) => {
            if (shouldIgnoreOutsideInteraction(event, DIALOG_OUTSIDE_EXEMPT_SELECTOR)) {
              event.preventDefault();
            }
            onInteractOutside?.(event);
          }}
          onPointerDownOutside={(event) => {
            if (shouldIgnoreOutsideInteraction(event, DIALOG_OUTSIDE_EXEMPT_SELECTOR)) {
              event.preventDefault();
            }
            onPointerDownOutside?.(event);
          }}
          {...props}
        >
          {children}
        </DialogPrimitive.Content>
      </DialogPortal>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

export interface DialogHeaderProps
  extends React.HTMLAttributes<HTMLDivElement> {
  closeLabel?: string;
  hideClose?: boolean;
  onCloseClick?: () => void;
}

export function DialogHeader({
  className,
  children,
  closeLabel,
  hideClose = false,
  onCloseClick,
  ...props
}: DialogHeaderProps) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card px-4 py-3',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        {children}
      </div>
      {!hideClose ? (
        <DialogPrimitive.Close asChild>
          <CloseButton
            label={closeLabel}
            surface="surface"
            onClick={onCloseClick}
          />
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

export const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('m-0 text-sm font-semibold text-foreground', className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('m-0 text-xs text-muted-foreground', className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;
