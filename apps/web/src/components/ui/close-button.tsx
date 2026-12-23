import * as React from 'react';
import { X } from 'lucide-react';
import { cva, type VariantProps } from 'class-variance-authority';

import { useI18n } from '@/design-system.js';
import { cn } from '@/lib/utils.js';

const closeButtonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      surface: {
        surface:
          'border-[var(--ac-btn-border)] bg-card/85 text-foreground [box-shadow:var(--ac-btn-shadow)] hover:bg-[var(--ac-btn-surface-hover)]',
        overlay:
          'border-[var(--ac-dark-pill-border)] bg-[var(--ac-dark-pill-bg)] text-[var(--ac-dark-pill-fg)] backdrop-blur-sm [box-shadow:var(--ac-btn-shadow)] hover:opacity-95',
        subtle:
          'border-transparent bg-transparent text-muted-foreground shadow-none hover:bg-muted/70 hover:text-foreground',
      },
      size: {
        md: 'size-10 p-0',
        sm: 'size-9 p-0',
      },
    },
    defaultVariants: {
      surface: 'surface',
      size: 'md',
    },
  },
);

export type CloseButtonSurface = NonNullable<
  VariantProps<typeof closeButtonVariants>['surface']
>;
export type CloseButtonSize = NonNullable<
  VariantProps<typeof closeButtonVariants>['size']
>;

export interface CloseButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof closeButtonVariants> {
  label?: string;
}

/** 统一右上角/浮层关闭按钮原语：独立隔离于 Button 变体样式，保证浅/深色及暗底叠层均满足 >= 4.5:1 对比度。 */
export const CloseButton = React.forwardRef<
  HTMLButtonElement,
  CloseButtonProps
>(
  (
    {
      className,
      surface = 'surface',
      size,
      label,
      type = 'button',
      ...props
    },
    ref,
  ) => {
    const { t } = useI18n();
    const resolvedSize: CloseButtonSize =
      size ?? (surface === 'subtle' ? 'sm' : 'md');
    const resolvedLabel = props['aria-label'] ?? label ?? t('common.close');

    return (
      <button
        ref={ref}
        aria-label={resolvedLabel}
        className={cn(
          closeButtonVariants({ surface, size: resolvedSize }),
          className,
        )}
        data-size={resolvedSize}
        data-slot="close-button"
        data-surface={surface ?? 'surface'}
        type={type}
        {...props}
      >
        <X aria-hidden="true" />
      </button>
    );
  },
);
CloseButton.displayName = 'CloseButton';
