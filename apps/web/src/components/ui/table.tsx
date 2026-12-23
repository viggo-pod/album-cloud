import * as React from 'react';

import { cn } from '@/lib/utils.js';

const TableResponsiveContext = React.createContext(true);

export interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> {
  wrapperClassName?: string;
  wrapperRole?: React.AriaRole;
  wrapperAriaLabel?: string;
  wrapperTabIndex?: number;
  /** 移动端（<640px）自动隐藏可视列头并转换为紧凑单列卡片，默认开启 */
  responsiveCards?: boolean;
}

export const Table = React.forwardRef<HTMLTableElement, TableProps>(
  (
    {
      className,
      wrapperClassName,
      wrapperRole,
      wrapperAriaLabel,
      wrapperTabIndex,
      responsiveCards = true,
      ...props
    },
    ref,
  ) => (
    <TableResponsiveContext.Provider value={responsiveCards}>
      <div
        aria-label={wrapperAriaLabel}
        className={cn(
          'relative w-full rounded-[var(--ac-panel-radius)] border border-border bg-card',
          responsiveCards ? 'max-sm:overflow-visible overflow-x-auto' : 'overflow-x-auto',
          wrapperClassName,
        )}
        data-responsive={responsiveCards ? 'true' : 'false'}
        data-slot="table-wrapper"
        role={wrapperRole}
        tabIndex={wrapperTabIndex}
      >
        <table
          data-slot="table"
          ref={ref}
          className={cn(
            'w-full caption-bottom text-sm',
            responsiveCards && 'max-sm:block',
            className,
          )}
          {...props}
        />
      </div>
    </TableResponsiveContext.Provider>
  ),
);
Table.displayName = 'Table';

export const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => {
  const responsiveCards = React.useContext(TableResponsiveContext);
  return (
    <thead
      ref={ref}
      className={cn(
        'bg-muted/60 [&_tr]:border-b [&_tr]:border-border',
        // 移动端保留读屏无障碍语义但视觉零占位，避免窄屏表头挤压内容
        responsiveCards && 'max-sm:sr-only',
        className,
      )}
      {...props}
    />
  );
});
TableHeader.displayName = 'TableHeader';

export const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => {
  const responsiveCards = React.useContext(TableResponsiveContext);
  return (
    <tbody
      ref={ref}
      className={cn(
        '[&_tr:last-child]:border-0',
        responsiveCards && 'max-sm:block max-sm:divide-y max-sm:divide-border',
        className,
      )}
      {...props}
    />
  );
});
TableBody.displayName = 'TableBody';

export const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement>
>(({ className, ...props }, ref) => {
  const responsiveCards = React.useContext(TableResponsiveContext);
  return (
    <tr
      ref={ref}
      className={cn(
        'border-b border-border transition-colors',
        responsiveCards &&
          'max-sm:flex max-sm:flex-col max-sm:gap-1.5 max-sm:border-b-0 max-sm:px-3 max-sm:py-2.5',
        className,
      )}
      {...props}
    />
  );
});
TableRow.displayName = 'TableRow';

export const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cn(
      'h-10 px-3 text-left align-middle text-xs font-semibold tracking-wide text-muted-foreground uppercase',
      className,
    )}
    {...props}
  />
));
TableHead.displayName = 'TableHead';

export interface TableCellProps extends React.TdHTMLAttributes<HTMLTableCellElement> {
  /** 移动端卡片视图下展示的短列标签 */
  dataLabel?: string;
  /** 是否为主键展示列（移动端置顶加粗、不额外显示前缀标签） */
  primary?: boolean;
}

export const TableCell = React.forwardRef<HTMLTableCellElement, TableCellProps>(
  ({ className, dataLabel, primary = false, children, ...props }, ref) => {
    const responsiveCards = React.useContext(TableResponsiveContext);
    return (
      <td
        ref={ref}
        className={cn(
          'p-3 align-top text-sm text-foreground',
          responsiveCards &&
            (primary
              ? 'max-sm:block max-sm:w-full max-sm:p-0 max-sm:text-sm max-sm:font-semibold'
              : dataLabel
                ? 'max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3 max-sm:p-0 max-sm:text-xs'
                : 'max-sm:block max-sm:w-full max-sm:p-0'),
          className,
        )}
        {...props}
      >
        {responsiveCards && !primary && dataLabel ? (
          <>
            <span className="shrink-0 font-medium text-muted-foreground sm:hidden">
              {dataLabel}
            </span>
            <span className="min-w-0 break-words max-sm:text-right sm:contents">
              {children}
            </span>
          </>
        ) : (
          children
        )}
      </td>
    );
  },
);
TableCell.displayName = 'TableCell';
