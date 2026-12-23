import * as React from 'react';
import { Drawer as DrawerPrimitive } from 'vaul';

import { CloseButton } from '@/components/ui/close-button.js';
import { shouldIgnoreOutsideInteraction } from '@/components/ui/overlay-utils.js';
import { cn } from '@/lib/utils.js';

export function Drawer({
  shouldScaleBackground = true,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  return (
    <DrawerPrimitive.Root
      shouldScaleBackground={shouldScaleBackground}
      {...props}
    />
  );
}

export const DrawerTrigger = DrawerPrimitive.Trigger;
export const DrawerPortal = DrawerPrimitive.Portal;
export const DrawerClose = DrawerPrimitive.Close;

export const DrawerOverlay = React.forwardRef<
  React.ComponentRef<typeof DrawerPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Overlay
    ref={ref}
    className={cn('fixed inset-0 z-50 bg-[var(--ac-backdrop)] backdrop-blur-[1px]', className)}
    {...props}
  />
));
DrawerOverlay.displayName = DrawerPrimitive.Overlay.displayName;

const DRAWER_OUTSIDE_EXEMPT_SELECTOR =
  '[data-slot="select-content"], [role="listbox"]';

export const DrawerContent = React.forwardRef<
  React.ComponentRef<typeof DrawerPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Content>
>(
  (
    {
      className,
      children,
      onInteractOutside,
      onPointerDownOutside,
      ...props
    },
    ref,
  ) => (
    <DrawerPortal>
      <DrawerOverlay />
      <DrawerPrimitive.Content
        data-slot="drawer-content"
        ref={ref}
        className={cn(
          'fixed inset-x-0 bottom-0 z-50 mt-24 flex h-auto max-h-[85dvh] flex-col overflow-hidden rounded-t-[0.75rem] border-t border-border bg-card shadow-2xl outline-none',
          className,
        )}
        onInteractOutside={(event) => {
          if (shouldIgnoreOutsideInteraction(event, DRAWER_OUTSIDE_EXEMPT_SELECTOR)) {
            event.preventDefault();
          }
          onInteractOutside?.(event);
        }}
        onPointerDownOutside={(event) => {
          if (shouldIgnoreOutsideInteraction(event, DRAWER_OUTSIDE_EXEMPT_SELECTOR)) {
            event.preventDefault();
          }
          onPointerDownOutside?.(event);
        }}
        {...props}
      >
        <div className="mx-auto my-2.5 h-1.5 w-12 shrink-0 rounded-full bg-muted-foreground/30" />
        {children}
      </DrawerPrimitive.Content>
    </DrawerPortal>
  ),
);
DrawerContent.displayName = 'DrawerContent';

export function DrawerHeader({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-start justify-between gap-3 border-b border-border/60 bg-card px-4 pt-1 pb-3',
        className,
      )}
      {...props}
    >
      <div className="grid min-w-0 flex-1 gap-1 text-left">{children}</div>
      <DrawerPrimitive.Close asChild>
        <CloseButton surface="surface" />
      </DrawerPrimitive.Close>
    </div>
  );
}

export const DrawerTitle = React.forwardRef<
  React.ComponentRef<typeof DrawerPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Title
    ref={ref}
    className={cn('text-base font-semibold tracking-tight text-foreground', className)}
    {...props}
  />
));
DrawerTitle.displayName = DrawerPrimitive.Title.displayName;

export const DrawerDescription = React.forwardRef<
  React.ComponentRef<typeof DrawerPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Description
    ref={ref}
    className={cn('text-sm text-muted-foreground', className)}
    {...props}
  />
));
DrawerDescription.displayName = DrawerPrimitive.Description.displayName;
