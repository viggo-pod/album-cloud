import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils.js';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--ac-btn-radius)] border text-xs sm:text-sm font-medium [box-shadow:var(--ac-btn-shadow)] transition-all duration-150 aria-[pressed=true]:border-primary aria-[pressed=true]:bg-primary aria-[pressed=true]:text-primary-foreground aria-[pressed=true]:[box-shadow:var(--ac-btn-shadow),var(--ac-active-ring)] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0 active:scale-[0.98]',
  {
    variants: {
      variant: {
        default:
          'border-[var(--ac-btn-primary-border)] bg-primary text-primary-foreground',
        brand:
          'border-[var(--ac-btn-primary-border)] bg-primary text-primary-foreground',
        destructive:
          'border-[var(--ac-btn-destructive-border)] bg-destructive text-destructive-foreground',
        outline:
          'border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] text-foreground hover:bg-[var(--ac-btn-surface-hover)]',
        secondary:
          'border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] text-secondary-foreground hover:bg-[var(--ac-btn-surface-hover)]',
        ghost:
          'border-[var(--ac-btn-border)] bg-card/85 text-foreground hover:bg-[var(--ac-btn-surface-hover)]',
        link: 'border-transparent bg-transparent text-[var(--ac-link-color)] underline-offset-4 shadow-none',
      },
      size: {
        default: 'min-h-8 px-2.5 py-1',
        sm: 'min-h-7 rounded-[var(--ac-btn-radius)] px-2 py-0.5 text-[11px]',
        lg: 'min-h-9 rounded-[var(--ac-btn-radius)] px-3.5 text-xs sm:text-sm',
        icon: 'size-8 rounded-[var(--ac-btn-radius)] p-0 sm:size-8.5',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        data-size={size ?? 'default'}
        data-slot="button"
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { buttonVariants };
