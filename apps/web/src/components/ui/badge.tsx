import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils.js';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[var(--ac-panel-radius)] border px-1.5 py-0.5 text-xs font-medium transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-transparent text-primary',
        secondary: 'border-border/70 bg-transparent text-muted-foreground',
        brand:
          'border-[var(--ac-badge-accent-border)] bg-transparent text-[var(--ac-badge-accent-fg)]',
        destructive: 'border-destructive/40 bg-transparent text-destructive',
        outline: 'border-border bg-transparent text-foreground',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
