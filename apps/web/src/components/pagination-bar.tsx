import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useI18n } from '../design-system.js';
import { Button } from './ui/button.js';

const DEFAULT_PAGE_SIZE_OPTIONS = [5, 10, 20, 50] as const;

export function buildPageSizeOptions(
  currentSize: number,
  customOptions?: readonly number[],
): number[] {
  const base = customOptions ?? DEFAULT_PAGE_SIZE_OPTIONS;
  return Array.from(
    new Set([currentSize, ...base].filter((value) => Number.isFinite(value) && value > 0)),
  ).sort((a, b) => a - b);
}

/** 通用客户端列表分页 Hook：支持每页条数切换、自动钳位越界页码与分页栏 props 打包输出 */
export function useListPagination<T>(
  items: readonly T[],
  initialPageSize = 20,
  pageSizeOptions?: readonly number[],
) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const resolvedOptions = useMemo(
    () => buildPageSizeOptions(initialPageSize, pageSizeOptions),
    [initialPageSize, pageSizeOptions],
  );
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);

  useEffect(() => {
    if (Number.isFinite(initialPageSize) && initialPageSize > 0) {
      setPageSizeState(initialPageSize);
    }
  }, [initialPageSize]);

  // 列表缩短时同步回写内部 page，避免后续列表恢复时跳回越界页码
  useEffect(() => {
    setPage((current) => {
      const clamped = Math.min(Math.max(1, current), totalPages);
      return clamped === current ? current : clamped;
    });
  }, [totalPages]);
  const pagedItems = useMemo(
    () => items.slice((safePage - 1) * pageSize, safePage * pageSize),
    [items, pageSize, safePage],
  );

  const onPageSizeChange = useCallback((nextSize: number) => {
    if (!Number.isFinite(nextSize) || nextSize <= 0) return;
    setPageSizeState(nextSize);
    setPage(1);
  }, []);

  const paginationProps = useMemo<PaginationBarProps>(
    () => ({
      page: safePage,
      totalPages,
      totalItems,
      pageSize,
      pageSizeOptions: resolvedOptions,
      onPageChange: setPage,
      onPageSizeChange,
    }),
    [onPageSizeChange, pageSize, resolvedOptions, safePage, totalItems, totalPages],
  );

  return {
    page: safePage,
    setPage,
    pageSize,
    setPageSize: onPageSizeChange,
    totalItems,
    totalPages,
    pageSizeOptions: resolvedOptions,
    pagedItems,
    paginationProps,
  };
}

export interface PaginationBarProps {
  page: number;
  totalPages: number;
  onPageChange: (nextPage: number) => void;
  totalItems?: number;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  onPageSizeChange?: (nextSize: number) => void;
  className?: string;
}

/** 统一分页栏公共组件：展示共 x 条、每页 N 条下拉选择器及上一页/下一页控制 */
export function PaginationBar({
  page,
  totalPages,
  onPageChange,
  totalItems,
  pageSize,
  pageSizeOptions,
  onPageSizeChange,
  className = '',
}: PaginationBarProps) {
  const { t } = useI18n();
  const initialPageSizeRef = useRef(pageSize);
  const safeTotalPages = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotalPages);

  if (typeof totalItems === 'number') {
    if (totalItems <= 0) return null;
  } else if (safeTotalPages <= 1) {
    return null;
  }

  const fallbackOptions =
    typeof initialPageSizeRef.current === 'number'
      ? [initialPageSizeRef.current, ...DEFAULT_PAGE_SIZE_OPTIONS]
      : DEFAULT_PAGE_SIZE_OPTIONS;
  const sizeOptions =
    typeof pageSize === 'number'
      ? buildPageSizeOptions(pageSize, pageSizeOptions ?? fallbackOptions)
      : [];

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 pt-1 ${className}`.trim()}
      data-testid="pagination-bar"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {typeof totalItems === 'number' ? (
          <span className="tabular-nums" data-testid="pagination-total">
            {t('common.totalItems', { total: totalItems })}
          </span>
        ) : null}
        {typeof pageSize === 'number' && onPageSizeChange ? (
          <select
            aria-label={t('common.perPageAria')}
            className="h-8 rounded-[var(--ac-input-radius)] border border-input bg-background px-2 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="pagination-page-size"
            value={pageSize}
            onChange={(event) => {
              const nextSize = Number(event.target.value);
              if (Number.isFinite(nextSize) && nextSize > 0) {
                onPageSizeChange(nextSize);
              }
            }}
          >
            {sizeOptions.map((option) => (
              <option key={option} value={option}>
                {t('common.perPageOption', { count: option })}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        <Button
          disabled={safePage <= 1}
          size="sm"
          type="button"
          variant="outline"
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
        >
          <ChevronLeft className="size-3.5" />
          <span>{t('common.prevPage')}</span>
        </Button>
        <span className="min-w-[3.25rem] text-center text-xs text-muted-foreground tabular-nums">
          {safePage} / {safeTotalPages}
        </span>
        <Button
          disabled={safePage >= safeTotalPages}
          size="sm"
          type="button"
          variant="outline"
          onClick={() => onPageChange(Math.min(safeTotalPages, safePage + 1))}
        >
          <span>{t('common.nextPage')}</span>
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
