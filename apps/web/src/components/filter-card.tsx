import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { i18n } from '../i18n/index.js';
import { useI18n } from '../design-system.js';
import { Button } from './ui/button.js';
import { Card } from './ui/card.js';
import { cn } from '../lib/utils.js';

export interface SavedFilterEntry<T extends Record<string, unknown>> {
  id: string;
  label: string;
  signature: string;
  criteria: T;
}

export interface SavedFilterState<T extends Record<string, unknown>> {
  items: SavedFilterEntry<T>[];
  activeId: string | null;
}

export function buildCriteriaSignature<T extends Record<string, unknown>>(
  criteria: T,
): string {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(criteria).sort()) {
    normalized[key] = criteria[key];
  }
  return JSON.stringify(normalized);
}

/**
 * 保存或更新筛选标签状态：
 * 1. 若当前已有应用中的筛选标签（activeId），原地替换该标签的内容与名称，同时剔除其他同签名重复项；
 * 2. 若当前未应用标签，则优先按条件签名或同名默认标签去重覆盖，避免重复点击“保存筛选”导致标签无限增长。
 */
export function upsertSavedFilterState<T extends Record<string, unknown>>(
  state: SavedFilterState<T>,
  criteria: T,
  label: string,
  createId: () => string,
  maxItems = 5,
): {
  nextState: SavedFilterState<T>;
  savedEntry: SavedFilterEntry<T>;
  replaced: boolean;
} {
  const cleanLabel = label.trim() || i18n.t('common.filter');
  const signature = buildCriteriaSignature(criteria);

  if (state.activeId) {
    const hasActive = state.items.some((item) => item.id === state.activeId);
    if (hasActive) {
      const updatedEntry: SavedFilterEntry<T> = {
        id: state.activeId,
        label: cleanLabel,
        signature,
        criteria,
      };
      const nextItems = state.items
        .map((item) => (item.id === state.activeId ? updatedEntry : item))
        .filter((item) => item.id === state.activeId || item.signature !== signature);
      return {
        nextState: {
          items: nextItems.slice(0, maxItems),
          activeId: updatedEntry.id,
        },
        savedEntry: updatedEntry,
        replaced: true,
      };
    }
  }

  const existingBySignature = state.items.find(
    (item) => item.signature === signature,
  );
  if (existingBySignature) {
    const updatedEntry: SavedFilterEntry<T> = {
      ...existingBySignature,
      label: cleanLabel,
      criteria,
    };
    return {
      nextState: {
        items: state.items.map((item) =>
          item.id === existingBySignature.id ? updatedEntry : item,
        ),
        activeId: existingBySignature.id,
      },
      savedEntry: updatedEntry,
      replaced: true,
    };
  }

  const existingByLabel = state.items.find((item) => item.label === cleanLabel);
  if (existingByLabel) {
    const updatedEntry: SavedFilterEntry<T> = {
      id: existingByLabel.id,
      label: cleanLabel,
      signature,
      criteria,
    };
    return {
      nextState: {
        items: state.items.map((item) =>
          item.id === existingByLabel.id ? updatedEntry : item,
        ),
        activeId: existingByLabel.id,
      },
      savedEntry: updatedEntry,
      replaced: true,
    };
  }

  const createdEntry: SavedFilterEntry<T> = {
    id: createId(),
    label: cleanLabel,
    signature,
    criteria,
  };
  return {
    nextState: {
      items: [createdEntry, ...state.items].slice(0, maxItems),
      activeId: createdEntry.id,
    },
    savedEntry: createdEntry,
    replaced: false,
  };
}

export function removeSavedFilterState<T extends Record<string, unknown>>(
  state: SavedFilterState<T>,
  id: string,
): SavedFilterState<T> {
  return {
    items: state.items.filter((item) => item.id !== id),
    activeId: state.activeId === id ? null : state.activeId,
  };
}

/** 统一管理页面“保存筛选 / 应用筛选标签”状态，支持替换已应用标签与签名去重。 */
export function useSavedFilters<T extends Record<string, unknown>>({
  legacyStorageKey,
  maxItems = 5,
}: {
  legacyStorageKey?: string;
  maxItems?: number;
} = {}) {
  const seqRef = useRef(0);
  const [state, setState] = useState<SavedFilterState<T>>({
    items: [],
    activeId: null,
  });

  useEffect(() => {
    if (!legacyStorageKey) return;
    try {
      window.localStorage.removeItem(legacyStorageKey);
    } catch {
      // 忽略本地存储受限场景
    }
  }, [legacyStorageKey]);

  const save = useCallback(
    (criteria: T, label: string): SavedFilterEntry<T> => {
      let captured!: SavedFilterEntry<T>;
      setState((prev) => {
        const result = upsertSavedFilterState(
          prev,
          criteria,
          label,
          () => `filter-${++seqRef.current}`,
          maxItems,
        );
        captured = result.savedEntry;
        return result.nextState;
      });
      return captured;
    },
    [maxItems],
  );

  const apply = useCallback((entry: SavedFilterEntry<T>): T => {
    setState((prev) => ({ ...prev, activeId: entry.id }));
    return entry.criteria;
  }, []);

  const remove = useCallback((id: string) => {
    setState((prev) => removeSavedFilterState(prev, id));
  }, []);

  const clearActive = useCallback(() => {
    setState((prev) => (prev.activeId === null ? prev : { ...prev, activeId: null }));
  }, []);

  return {
    items: state.items,
    activeId: state.activeId,
    save,
    apply,
    remove,
    clearActive,
  };
}

export interface FilterCardProps {
  children: ReactNode;
  className?: string;
  variant?: 'card' | 'collapsible';
  summary?: ReactNode;
  /** 2C 模式：首行常驻搜索控件，右侧提供筛选按钮下拉展开 children */
  searchSlot?: ReactNode;
  activeFilterCount?: number;
  filterLabel?: string;
  defaultOpen?: boolean;
}

/** 全站双端共用的筛选卡片容器组件，统一筛选面板外观与折叠交互结构。 */
export function FilterCard({
  children,
  className,
  variant = 'card',
  summary,
  searchSlot,
  activeFilterCount = 0,
  filterLabel,
  defaultOpen = false,
}: FilterCardProps) {
  const { t } = useI18n();
  const [dropdownOpen, setDropdownOpen] = useState(defaultOpen);

  if (searchSlot) {
    const resolvedFilterText =
      filterLabel ??
      (activeFilterCount > 0
        ? t('common.filterCount', { count: activeFilterCount })
        : t('common.filter'));
    return (
      <Card className={cn('p-2 sm:p-2.5', className)} data-slot="filter-card">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">{searchSlot}</div>
          <Button
            aria-expanded={dropdownOpen}
            className="h-7.5 shrink-0 gap-1 px-2 text-xs"
            data-slot="filter-toggle"
            size="sm"
            type="button"
            variant={dropdownOpen || activeFilterCount > 0 ? 'secondary' : 'outline'}
            onClick={() => setDropdownOpen((open) => !open)}
          >
            <SlidersHorizontal className="size-3" />
            <span className="whitespace-nowrap">{resolvedFilterText}</span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-3 shrink-0 text-muted-foreground transition-transform duration-200',
                dropdownOpen && 'rotate-180',
              )}
            />
          </Button>
        </div>
        {dropdownOpen ? (
          <div
            className="mt-2 border-t border-border/70 pt-2"
            data-slot="filter-dropdown"
          >
            {children}
          </div>
        ) : null}
      </Card>
    );
  }

  if (variant === 'collapsible') {
    return (
      <details
        className={cn(
          'group border-y border-border bg-card p-2 sm:border sm:p-2.5',
          className,
        )}
        data-slot="filter-card"
        open={defaultOpen || undefined}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <SlidersHorizontal className="size-3 text-muted-foreground" />
            {summary}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
          />
        </summary>
        {children}
      </details>
    );
  }

  return (
    <Card className={cn('p-2 sm:p-2.5', className)} data-slot="filter-card">
      {children}
    </Card>
  );
}

export interface FilterMorePanelProps {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
}

/** 筛选卡片内的公共折叠扩展区，用于收纳更多筛选项与已保存筛选标签。 */
export function FilterMorePanel({
  summary,
  children,
  className,
}: FilterMorePanelProps) {
  return (
    <details
      className={cn(
        'group mt-2.5 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 p-2.5',
        className,
      )}
      data-slot="filter-more-panel"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-foreground">
        <span>{summary}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
        />
      </summary>
      {children}
    </details>
  );
}

export interface SavedFiltersBarProps<T extends Record<string, unknown>> {
  items: SavedFilterEntry<T>[];
  activeId: string | null;
  saveLabel: string;
  removeLabel: string;
  formatChipLabel: (label: string) => string;
  onSave: () => void;
  onApply: (entry: SavedFilterEntry<T>) => void;
  onRemove: (id: string) => void;
  className?: string;
}

/** 双端共用的“保存筛选 + 已保存筛选标签”操作栏。 */
export function SavedFiltersBar<T extends Record<string, unknown>>({
  items,
  activeId,
  saveLabel,
  removeLabel,
  formatChipLabel,
  onSave,
  onApply,
  onRemove,
  className,
}: SavedFiltersBarProps<T>) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-2', className)}
      data-slot="saved-filters-bar"
    >
      <Button
        data-testid="save-filter-btn"
        size="sm"
        type="button"
        variant="outline"
        onClick={onSave}
      >
        {saveLabel}
      </Button>
      {items.map((saved) => {
        const isActive = saved.id === activeId;
        return (
          <span
            key={saved.id}
            className="inline-flex items-center overflow-hidden rounded-[var(--ac-panel-radius)] border border-border"
            data-active={isActive ? 'true' : 'false'}
            data-slot="saved-filter-chip"
          >
            <Button
              aria-pressed={isActive}
              className="rounded-none border-0"
              size="sm"
              type="button"
              variant={isActive ? 'default' : 'secondary'}
              onClick={() => onApply(saved)}
            >
              {formatChipLabel(saved.label)}
            </Button>
            <Button
              aria-label={`${removeLabel} ${saved.label}`}
              className="h-8 w-8 min-h-0 rounded-none border-0 border-l border-border/60 px-0 text-muted-foreground"
              size="icon"
              type="button"
              variant="ghost"
              onClick={() => onRemove(saved.id)}
            >
              <X className="size-3" />
            </Button>
          </span>
        );
      })}
    </div>
  );
}
