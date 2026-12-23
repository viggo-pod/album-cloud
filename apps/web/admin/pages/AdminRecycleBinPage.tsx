import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckSquare,
  FileImage,
  Folder,
  FolderOpen,
  Images,
  Info,
  RotateCcw,
  Trash2,
  Video,
} from "lucide-react";
import {
  CloudBatchBar,
  type CloudBatchAction,
} from "@/components/cloud-batch-bar.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { FilterCard } from "@/components/filter-card.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatBytesCompact } from "@/lib/format-bytes.js";
import { formatDateTime } from "@/lib/locale-format.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { type AdminRecycleBinItem } from "./shared.js";

const RECYCLE_RESOURCE_META = {
  folder: {
    typeKey: 'admin.recycle.typeFolder',
    sourceKey: 'admin.recycle.sourceFolder',
    badgeVariant: 'brand' as const,
  },
  album: {
    typeKey: 'media.recycleTypeAlbum',
    sourceKey: 'media.recycleSourceAlbum',
    badgeVariant: 'brand' as const,
  },
  media: {
    typeKey: 'media.recycleTypeMedia',
    sourceKey: 'media.recycleSourceMedia',
    badgeVariant: 'outline' as const,
  },
} as const;

export function AdminRecycleBinPage() {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<AdminRecycleBinItem[]>([]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, flushQuery, queryRevision] = useDebouncedValue(query, 300);
  const [typeFilter, setTypeFilter] = useState<'all' | 'folder' | 'album' | 'media'>('all');
  const [emptying, setEmptying] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await adminApiGateway.getRecycleBinV2<AdminRecycleBinItem[]>(
        'trashed',
        { signal },
      );
      if (!signal?.aborted) {
        setItems(data);
      }
    } catch (error) {
      if (!signal?.aborted) {
        showToast(
          error instanceof Error ? error.message : t('media.recycleLoadFailed'),
          { variant: 'error' },
        );
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const filteredItems = useMemo(() => {
    const normalizedQ = debouncedQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.resourceType !== typeFilter) {
        return false;
      }
      if (!normalizedQ) return true;
      const matchName = (item.displayName || '').toLowerCase().includes(normalizedQ);
      const matchActor = (item.deletedByName || '').toLowerCase().includes(normalizedQ);
      const matchSource = (item.sourceDetail || '').toLowerCase().includes(normalizedQ);
      return matchName || matchActor || matchSource;
    });
  }, [debouncedQuery, items, typeFilter]);

  const {
    pagedItems,
    setPage,
    paginationProps,
  } = useListPagination(filteredItems, 20);

  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, queryRevision, setPage, typeFilter]);

  async function handleAction(item: AdminRecycleBinItem, action: 'restore' | 'purge') {
    if (action === 'purge') {
      const ok = await confirm({
        title: t('media.purge'),
        description: t('media.recycleConfirmPurge', { name: item.displayName || item.resourceId }),
        confirmLabel: t('media.purge'),
        variant: 'destructive',
      });
      if (!ok) return;
    }

    setBusyId(item.id);
    try {
      if (action === 'restore') {
        await adminApiGateway.restoreRecycleBinBatch([item.id]);
      } else {
        await adminApiGateway.purgeRecycleBinBatch([item.id]);
      }
      adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
      if (item.resourceType === 'album') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      } else if (item.resourceType === 'media') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      }
      await load();
      showToast(
        action === 'restore' ? t('media.restoredToast') : t('media.purgedToast'),
      );
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleEmptyRecycleBin() {
    if (emptying || items.length === 0) return;
    const ok = await confirm({
      title: t('admin.recycle.emptyAction'),
      description: t('admin.recycle.emptyConfirmDesc', { count: items.length }),
      confirmLabel: t('admin.recycle.emptyAction'),
      variant: 'destructive',
    });
    if (!ok) return;
    setEmptying(true);
    try {
      const MAX_EMPTY_BATCHES = 20;
      let totalPurged = 0;
      let hasMore = false;
      for (let batch = 0; batch < MAX_EMPTY_BATCHES; batch += 1) {
        const res = await adminApiGateway.emptyRecycleBin();
        totalPurged += res.purgedCount;
        hasMore = Boolean(res.hasMore);
        if (!hasMore || (res.purgedCount === 0 && res.skippedCount === 0)) {
          break;
        }
      }
      adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      await load();
      if (hasMore) {
        showToast(t('admin.recycle.emptyPartialMore', { count: totalPurged }));
      } else {
        showToast(t('admin.recycle.emptySuccess', { count: totalPurged }));
      }
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setEmptying(false);
    }
  }

  const toggleSelectItem = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    if (selectedIds.size >= filteredItems.length && filteredItems.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredItems.map((item) => item.id)));
    }
  }, [filteredItems, selectedIds.size]);

  const handleBatchRecycleAction = useCallback(
    async (action: 'restore' | 'purge') => {
      const ids = Array.from(selectedIds);
      if (ids.length === 0 || batchBusy) return;
      if (action === 'purge') {
        const ok = await confirm({
          title: t('admin.recycle.batchPurgeConfirmTitle'),
          description: t('admin.recycle.batchPurgeConfirmDesc', { count: ids.length }),
          confirmLabel: t('media.purge'),
          variant: 'destructive',
        });
        if (!ok) return;
      }
      setBatchBusy(true);
      try {
        const res =
          action === 'restore'
            ? await adminApiGateway.restoreRecycleBinBatch(ids)
            : await adminApiGateway.purgeRecycleBinBatch(ids);
        adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
        adminApiGateway.invalidateCache(adminApiGateway.paths.media);
        setBatchMode(false);
        setSelectedIds(new Set());
        await load();
        showToast(
          action === 'restore'
            ? t('admin.recycle.batchRestored', { count: res.succeeded.length })
            : t('admin.recycle.batchPurged', { count: res.succeeded.length }),
        );
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : t('common.saveFailed'),
          { variant: 'error' },
        );
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, confirm, load, selectedIds, t],
  );

  const batchActions = useMemo<CloudBatchAction[]>(
    () => [
      {
        id: 'batch-restore',
        label: t('media.restore'),
        icon: <RotateCcw aria-hidden="true" className="size-3.5" />,
        variant: 'secondary',
        disabled: batchBusy || selectedIds.size === 0,
        onClick: () => void handleBatchRecycleAction('restore'),
      },
      {
        id: 'batch-purge',
        label: t('media.purge'),
        icon: <Trash2 aria-hidden="true" className="size-3.5" />,
        variant: 'destructive',
        disabled: batchBusy || selectedIds.size === 0,
        onClick: () => void handleBatchRecycleAction('purge'),
      },
    ],
    [batchBusy, handleBatchRecycleAction, selectedIds.size, t],
  );

  function renderResourceIcon(item: AdminRecycleBinItem) {
    if (item.resourceType === 'folder') {
      return <Folder className="size-5 text-primary" />;
    }
    if (item.resourceType === 'album') {
      return <Images className="size-5 text-primary" />;
    }
    if (item.details?.kind === 'video') {
      return <Video className="size-5 text-muted-foreground" />;
    }
    return <FileImage className="size-5 text-muted-foreground" />;
  }

  function getResourceMeta(type: string) {
    return (
      RECYCLE_RESOURCE_META[type as keyof typeof RECYCLE_RESOURCE_META] ??
      RECYCLE_RESOURCE_META.media
    );
  }

  return (
    <section className={`@container flex flex-col gap-4 ${batchMode ? 'pb-20' : ''}`}>
      {/* 顶部批量编辑与清空操作栏（标题与返回由 MobileAppShell 统一承载） */}
      {items.length > 0 ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            data-testid="admin-recycle-batch-btn"
            disabled={emptying || batchBusy}
            size="sm"
            type="button"
            variant={batchMode ? 'secondary' : 'outline'}
            onClick={() => {
              setBatchMode((prev) => !prev);
              setSelectedIds(new Set());
            }}
          >
            <CheckSquare className="size-3.5" />
            <span>{batchMode ? t('batch.done') : t('cloud.batchEdit')}</span>
          </Button>
          <Button
            data-testid="admin-recycle-empty-btn"
            disabled={emptying || batchBusy}
            size="sm"
            type="button"
            variant="destructive"
            onClick={() => void handleEmptyRecycleBin()}
          >
            <Trash2 className="size-3.5" />
            <span>{t('admin.recycle.emptyAction')}</span>
          </Button>
        </div>
      ) : null}

      {/* 顶部提示横幅 */}
      <Card className="flex items-start gap-2.5 border-primary/20 bg-primary/5 p-3 sm:p-3.5">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="flex flex-col gap-0.5 text-xs text-foreground/80">
          <strong className="font-semibold text-foreground">
            {t('media.recycleBin')}
          </strong>
          <p className="m-0 text-muted-foreground">
            {t('media.recycleBinDesc')}
          </p>
        </div>
      </Card>

      {/* 搜索与类型筛选卡片 */}
      <FilterCard
        activeFilterCount={typeFilter !== 'all' ? 1 : 0}
        searchSlot={
          <SearchInput
            ariaLabel={t('admin.common.search')}
            placeholder={t('media.recycleSearchPlaceholder')}
            value={query}
            onChange={setQuery}
            onSearch={flushQuery}
          />
        }
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          <span>{t('media.recycleTypeFilterLabel')}</span>
          <Select
            value={typeFilter}
            onChange={(e) =>
              setTypeFilter(e.target.value as 'all' | 'folder' | 'album' | 'media')
            }
          >
            <option value="all">{t('media.recycleAllTypes')}</option>
            <option value="folder">{t('admin.recycle.typeFolder')}</option>
            <option value="album">{t('media.recycleTypeAlbum')}</option>
            <option value="media">{t('media.recycleTypeMedia')}</option>
          </Select>
        </label>
      </FilterCard>

      {/* 加载中状态 */}
      {loading ? (
        <MobileInlineLoading
          label={t('common.loading')}
          variant="list"
        />
      ) : null}

      {/* 回收站资源列表 */}
      {!loading && filteredItems.length === 0 ? (
        <MobileInlineEmpty title={t('media.recycleEmpty')} />
      ) : null}

      {!loading && filteredItems.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:rounded-lg sm:border">
          {pagedItems.map((item) => (
            <li
              className="flex flex-col gap-2.5 p-3 transition-colors hover:bg-muted/20 sm:p-3.5"
              key={item.id}
            >
              <div className="flex items-start justify-between gap-3">
                {batchMode ? (
                  <input
                    aria-label={item.displayName || item.resourceId}
                    checked={selectedIds.has(item.id)}
                    className="mt-4 size-4 shrink-0 accent-primary"
                    data-testid={`recycle-check-${item.id}`}
                    type="checkbox"
                    onChange={() => toggleSelectItem(item.id)}
                  />
                ) : null}
                {/* 左侧封面 / 图标 */}
                <div className="relative isolate flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40 sm:size-16">
                  <div className="absolute inset-0 z-0 flex items-center justify-center">
                    {renderResourceIcon(item)}
                  </div>
                  {item.coverMediaId ? (
                    <img
                      alt={item.displayName || item.resourceId}
                      className="relative z-10 size-full object-cover"
                      loading="lazy"
                      src={adminApiGateway.paths.mediaPreview(item.coverMediaId, 'thumbnail')}
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : null}
                </div>

                {/* 中间信息区 */}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className="truncate text-sm font-semibold text-foreground">
                      {item.displayName || item.resourceId}
                    </strong>
                    <Badge variant={getResourceMeta(item.resourceType).badgeVariant}>
                      {t(getResourceMeta(item.resourceType).typeKey)}
                    </Badge>
                    {item.details?.originalStatus ? (
                      <span className="text-[11px] text-muted-foreground">
                        {t('media.recycleOriginalStatus', {
                          status: enumLabel(
                            'publishStatus',
                            item.details.originalStatus,
                          ),
                        })}
                      </span>
                    ) : null}
                  </div>

                  {/* 来源与特定信息展示 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                      <FolderOpen className="size-3.5" />
                      {t('media.recycleSourcePrefix', {
                        source: t(getResourceMeta(item.resourceType).sourceKey),
                      })}
                    </span>

                    {/* 相册特有信息 */}
                    {item.resourceType === 'album' && item.details?.itemCount !== null && item.details?.itemCount !== undefined ? (
                      <span>
                        {t('media.recycleItemCount', { count: item.details.itemCount })}
                      </span>
                    ) : null}

                    {/* 素材特有信息 */}
                    {item.resourceType === 'media' ? (
                      <>
                        {item.details?.byteSize ? (
                          <span>{formatBytesCompact(item.details.byteSize)}</span>
                        ) : null}
                        {item.details?.folderName ? (
                          <span>
                            {t('media.recycleFolder', { name: item.details.folderName })}
                          </span>
                        ) : (
                          <span>{t('media.recycleUnfiled')}</span>
                        )}
                      </>
                    ) : null}

                    {/* 操作人 */}
                    {item.deletedByName ? (
                      <span>
                        {t('media.recycleDeletedBy', { actor: item.deletedByName })}
                      </span>
                    ) : null}
                  </div>

                  {/* 时间信息 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground/80">
                    <span>
                      {t('media.recycleDeletedAt', {
                        time: formatDateTime(item.deletedAt, locale),
                      })}
                    </span>
                    <span>
                      {t('media.recyclePurgeAt', {
                        time: formatDateTime(item.purgeAt, locale),
                      })}
                    </span>
                    {typeof item.daysRemaining === 'number' ? (
                      <span>
                        {t('admin.recycle.daysRemaining', {
                          days: item.daysRemaining,
                        })}
                      </span>
                    ) : null}
                  </div>
                  {item.recoverable === false ? (
                    <p className="m-0 text-[11px] font-medium text-destructive">
                      {t('media.recycleUnrecoverable')}
                    </p>
                  ) : null}
                </div>

                {/* 右侧操作按钮 */}
                <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row sm:items-center">
                  <Button
                    disabled={busyId === item.id || item.recoverable === false}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void handleAction(item, 'restore')}
                  >
                    <RotateCcw className="size-3.5" />
                    <span>{t('media.restore')}</span>
                  </Button>
                  <Button
                    disabled={busyId === item.id}
                    size="sm"
                    type="button"
                    variant="destructive"
                    onClick={() => void handleAction(item, 'purge')}
                  >
                    <Trash2 className="size-3.5" />
                    <span>{t('media.purge')}</span>
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {!loading && filteredItems.length > 0 ? (
        <PaginationBar {...paginationProps} />
      ) : null}

      {batchMode ? (
        <CloudBatchBar
          actions={batchActions}
          selectedCount={selectedIds.size}
          totalCount={filteredItems.length}
          onDone={() => {
            setBatchMode(false);
            setSelectedIds(new Set());
          }}
          onToggleSelectAll={handleToggleSelectAll}
        />
      ) : null}
    </section>
  );
}

export default AdminRecycleBinPage;
