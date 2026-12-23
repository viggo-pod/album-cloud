import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  APP_ROUTES,
  appPaths,
  resolveLocalizedText,
  type DirectoryBatchAction,
} from '@album-cloud/contracts';
import {
  CheckSquare,
  Folder,
  FolderInput,
  FolderPlus,
  ImagePlus,
  Trash2,
} from 'lucide-react';
import { CloudBatchBar, type CloudBatchAction } from '@/components/cloud-batch-bar.js';
import {
  CloudDirectoryTree,
  type CloudTreeAlbumNode,
  type CloudTreeFolderNode,
} from '@/components/cloud-directory-tree.js';
import { CloudErrorState } from '@/components/cloud-error-state.js';
import sharedStyles from '@/components/cloud-shared.module.css';
import { CloudViewModeSwitcher } from '@/components/cloud-view-mode-switcher.js';
import {
  CloudCreateActionMenu,
  CloudCreateNameDialog,
  type CloudCreateKind,
} from '@/components/cloud-create-modals.js';
import {
  CloudContainerGrid,
  formatFolderCounts,
  formatFolderSubtitle,
  isRecentUpload,
  type CloudContainerItem,
} from '@/components/cloud-media-grid.js';
import {
  CloudShareDrawer,
  type CloudShareTarget,
} from '@/components/cloud-share-drawer.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import {
  useTopBarHierarchy,
  type TopBarBreadcrumbItem,
} from '@/components/mobile-top-bar.js';
import { Button } from '@/components/ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.js';
import { showToast } from '@/components/ui/toast.js';
import { useI18n } from '@/design-system.js';
import { useBatchSelection } from '@/state/useBatchSelection.js';
import {
  ADMIN_DIRECTORY_CHANGED_EVENT,
  adminApiGateway,
  type AdminDirectoryFolderDto,
  type AdminDirectoryResponse,
  type AdminFolderFlatDto,
  type AdminMediaCoverDto,
} from '@/lib/admin-api-gateway.js';
import { CloudContainerSettingsDrawer } from '../components/CloudContainerSettingsDrawer.js';
import { CloudContainerActionBar } from '../components/CloudContainerActionBar.js';
import styles from './AdminDirectoryPage.module.css';

export type AdminDirectoryViewMode = 'large' | 'medium' | 'tree';

export const ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY = 'ac:admin:directory-view-mode';

export function readAdminDirectoryViewMode(): AdminDirectoryViewMode {
  if (typeof window === 'undefined') return 'large';
  try {
    const raw = window.localStorage.getItem(ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY);
    if (raw === 'large' || raw === 'medium' || raw === 'tree') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'large';
}

export function writeAdminDirectoryViewMode(mode: AdminDirectoryViewMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ADMIN_DIRECTORY_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

function resolveCoverUrl(cover: AdminMediaCoverDto | null | undefined): string | null {
  if (!cover?.id) return null;
  return adminApiGateway.paths.mediaPreview(cover.id, 'thumbnail');
}

export function collectBlockedMoveTargets(
  allFolders: readonly AdminFolderFlatDto[],
  selectedFolderIds: ReadonlySet<string>,
): Set<string> {
  const blocked = new Set<string>(selectedFolderIds);
  if (blocked.size === 0) return blocked;
  const childrenByParent = new Map<string, string[]>();
  for (const folder of allFolders) {
    if (!folder.parentId) continue;
    const list = childrenByParent.get(folder.parentId) ?? [];
    list.push(folder.id);
    childrenByParent.set(folder.parentId, list);
  }
  const queue = Array.from(selectedFolderIds);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const childId of childrenByParent.get(id) ?? []) {
      if (!blocked.has(childId)) {
        blocked.add(childId);
        queue.push(childId);
      }
    }
  }
  return blocked;
}

/**
 * 商家端根目录混排页（/<admin>）与多级文件夹详情页（/<admin>/folders/:id）：
 * - 对照 bottom-pic-has-picture.jpg / folder-empty.jpg / folder-has-folder.jpg 布局分布；
 * - 置顶优先 2 列 1:1 圆角卡片网格（CloudContainerGrid）；
 * - 文件夹详情页通过 useTopBarHierarchy 动态注入完整面包屑，底部固定 4 项操作条（设置 / 批量编辑 / 分享 / 新建，零邀请按钮）。
 */
export function AdminDirectoryPage() {
  const { id: folderIdParam } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const currentFolderId = folderIdParam?.trim() || null;
  const isFolderView = currentFolderId !== null;

  const { locale, t } = useI18n();
  const { setHierarchy } = useTopBarHierarchy();

  const [directory, setDirectory] = useState<AdminDirectoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<AdminDirectoryViewMode>(() =>
    readAdminDirectoryViewMode(),
  );
  const [treeFolders, setTreeFolders] = useState<AdminFolderFlatDto[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);

  // 新建交互流状态
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [createDialogKind, setCreateDialogKind] = useState<CloudCreateKind | null>(
    null,
  );

  // 批量编辑状态
  const directoryItemIds = useMemo(
    () =>
      directory
        ? [
            ...directory.folders.map((folder) => folder.id),
            ...directory.albums.map((album) => album.id),
          ]
        : [],
    [directory],
  );
  const {
    batchMode,
    setBatchMode,
    selectedIds,
    toggleItem,
    toggleSelectAll: handleToggleSelectAll,
    exitBatchMode,
  } = useBatchSelection(directoryItemIds);
  const [batchBusy, setBatchBusy] = useState(false);

  // 移动到目标文件夹树弹窗状态
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [allFolders, setAllFolders] = useState<AdminFolderFlatDto[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null);

  // 删除确认弹窗状态
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // 分享抽屉状态
  const [shareTarget, setShareTarget] = useState<CloudShareTarget | null>(null);

  // 统一文件夹设置抽屉 + 两步删除流状态
  const [settingsOpen, setSettingsOpen] = useState(false);

  const loadDirectory = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const data = await adminApiGateway.getDirectory(currentFolderId, {
          signal,
        });
        if (signal?.aborted) return;
        setDirectory(data);
      } catch (loadError) {
        if (
          signal?.aborted ||
          (loadError instanceof DOMException && loadError.name === 'AbortError')
        ) {
          return;
        }
        setError(
          loadError instanceof Error
            ? loadError.message
            : t('admin.directory.loadFailed'),
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [currentFolderId, t],
  );

  useEffect(() => {
    exitBatchMode();
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => controller.abort();
  }, [exitBatchMode, loadDirectory]);

  useEffect(() => {
    const onDirectoryChanged = () => {
      void loadDirectory();
    };
    window.addEventListener(ADMIN_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
    return () => {
      window.removeEventListener(
        ADMIN_DIRECTORY_CHANGED_EVENT,
        onDirectoryChanged,
      );
    };
  }, [loadDirectory]);

  useEffect(() => {
    if (viewMode !== 'tree') return;
    let active = true;
    setTreeFolders((prev) => {
      if (prev.length === 0) {
        setTreeLoading(true);
      }
      return prev;
    });
    void adminApiGateway
      .listFolders()
      .then((list) => {
        if (active) setTreeFolders(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (active) setTreeFolders([]);
      })
      .finally(() => {
        if (active) setTreeLoading(false);
      });
    return () => {
      active = false;
    };
  }, [viewMode, directory]);

  function handleChangeViewMode(nextMode: AdminDirectoryViewMode) {
    setViewMode(nextMode);
    writeAdminDirectoryViewMode(nextMode);
  }

  const renderViewModeSwitcher = () => (
    <CloudViewModeSwitcher
      ariaLabel={t('admin.directory.viewModeAria')}
      containerTestId="admin-directory-view-switcher"
      options={[
        {
          value: 'large',
          label: t('admin.directory.viewLarge'),
          testId: 'admin-view-mode-large',
        },
        {
          value: 'medium',
          label: t('admin.directory.viewMedium'),
          testId: 'admin-view-mode-medium',
        },
        {
          value: 'tree',
          label: t('admin.directory.viewTree'),
          testId: 'admin-view-mode-tree',
        },
      ]}
      value={viewMode}
      onChange={handleChangeViewMode}
    />
  );

  // 文件夹详情页向顶栏动态注入完整面包屑（含批量选中计数）
  useEffect(() => {
    if (!isFolderView) {
      setHierarchy({
        breadcrumbs: [],
        selectionCount: batchMode ? selectedIds.size : null,
      });
      return;
    }

    const crumbs: TopBarBreadcrumbItem[] = [
      { label: t('nav.tabAdminAlbums'), to: APP_ROUTES.adminHome },
    ];
    const apiBreadcrumbs = directory?.breadcrumbs ?? [];
    if (apiBreadcrumbs.length > 0) {
      apiBreadcrumbs.forEach((crumb, idx) => {
        const label = resolveLocalizedText(crumb.name, locale, crumb.slug);
        const isLast = idx === apiBreadcrumbs.length - 1;
        crumbs.push(
          isLast ? { label } : { label, to: appPaths.adminFolder(crumb.id) },
        );
      });
    } else if (directory?.currentFolder) {
      crumbs.push({
        label: resolveLocalizedText(
          directory.currentFolder.name,
          locale,
          directory.currentFolder.slug,
        ),
      });
    } else {
      crumbs.push({ label: t('nav.folderDetails') });
    }

    setHierarchy({
      breadcrumbs: crumbs,
      isPageHeading: false,
      selectionCount: batchMode ? selectedIds.size : null,
    });
  }, [batchMode, directory, isFolderView, locale, selectedIds.size, setHierarchy, t]);

  const formatAdminFolderSubtitle = useCallback(
    (folder: AdminDirectoryFolderDto): string => formatFolderSubtitle(folder, t),
    [t],
  );

  // 合并文件夹与相册，严格置顶优先（置顶项在前，同级按文件夹 -> 相册与后端排序展示）
  const gridItems = useMemo<CloudContainerItem[]>(() => {
    if (!directory) return [];

    type SortableEntry = {
      pinned: boolean;
      kindOrder: number;
      sortOrder: number;
      item: CloudContainerItem;
    };

    const entries: SortableEntry[] = [];
    for (const folder of directory.folders) {
      entries.push({
        pinned: folder.isPinned,
        kindOrder: 0,
        sortOrder: folder.sortOrder,
        item: {
          id: folder.id,
          kind: 'folder',
          title: resolveLocalizedText(folder.name, locale, folder.slug),
          subtitle: formatAdminFolderSubtitle(folder),
          coverUrl: resolveCoverUrl(folder.cover),
          to: appPaths.adminFolder(folder.id),
          pinned: folder.isPinned,
          isPrivate: false,
          isNew: isRecentUpload(folder.updatedAt ?? folder.createdAt),
        },
      });
    }
    for (const album of directory.albums) {
      entries.push({
        pinned: album.isPinned,
        kindOrder: 1,
        sortOrder: album.sortOrder,
        item: {
          id: album.id,
          kind: 'album',
          title: album.title,
          subtitle: t('admin.directory.photoCount', {
            count: album.mediaCount,
          }),
          coverUrl: resolveCoverUrl(album.cover),
          to: appPaths.adminAlbumEdit(album.id),
          pinned: album.isPinned,
          isPrivate: false,
          isNew: isRecentUpload(album.updatedAt ?? album.createdAt),
        },
      });
    }

    entries.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.kindOrder !== b.kindOrder) return a.kindOrder - b.kindOrder;
      return a.sortOrder - b.sortOrder;
    });

    return entries.map((entry) => entry.item);
  }, [directory, formatAdminFolderSubtitle, locale, t]);

  const treeFolderNodes = useMemo<CloudTreeFolderNode[]>(
    () =>
      treeFolders.map((folder) => ({
        id: folder.id,
        parentId: folder.parentId,
        name: resolveLocalizedText(folder.name, locale, folder.slug),
        depth: folder.depth,
        isPinned: folder.isPinned,
        isCurrent: folder.id === currentFolderId,
        metaLabel: formatFolderCounts(folder, t) || undefined,
        testId: `admin-tree-folder-${folder.id}`,
      })),
    [currentFolderId, locale, t, treeFolders],
  );

  const treeAlbumNodes = useMemo<CloudTreeAlbumNode[]>(
    () =>
      gridItems
        .filter((item) => item.kind === 'album')
        .map((albumItem) => ({
          id: albumItem.id,
          title: albumItem.title,
          coverUrl: albumItem.coverUrl,
          isPinned: albumItem.pinned,
          isNew: albumItem.isNew,
          metaLabel: albumItem.subtitle,
          showCheckbox: batchMode,
          isSelected: selectedIds.has(albumItem.id),
          testId: `admin-tree-album-${albumItem.id}`,
        })),
    [batchMode, gridItems, selectedIds],
  );

  const rootMetaLabel = useMemo(() => {
    const rootAlbums =
      directory?.rootAlbumCount ??
      (currentFolderId === null
        ? gridItems.filter((item) => item.kind === 'album').length
        : 0);
    return formatFolderCounts({ albumCount: rootAlbums }, t) || undefined;
  }, [currentFolderId, directory?.rootAlbumCount, gridItems, t]);

  const itemKindById = useMemo(() => {
    const map = new Map<string, 'folder' | 'album'>();
    for (const item of gridItems) {
      map.set(item.id, item.kind);
    }
    return map;
  }, [gridItems]);

  const selectedFolderIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of selectedIds) {
      if (itemKindById.get(id) === 'folder') {
        ids.add(id);
      }
    }
    return ids;
  }, [itemKindById, selectedIds]);

  const blockedMoveTargets = useMemo(
    () => collectBlockedMoveTargets(allFolders, selectedFolderIds),
    [allFolders, selectedFolderIds],
  );

  function toggleSelect(item: CloudContainerItem) {
    toggleItem(item.id);
  }

  function buildBatchItems(): Array<{ kind: 'folder' | 'album'; id: string }> {
    const items: Array<{ kind: 'folder' | 'album'; id: string }> = [];
    for (const id of selectedIds) {
      const kind = itemKindById.get(id);
      if (kind) items.push({ kind, id });
    }
    return items;
  }

  const openMoveDialog = useCallback(async () => {
    setMoveDialogOpen(true);
    setMoveTargetId(null);
    setFoldersLoading(true);
    try {
      const list = await adminApiGateway.listFolders();
      setAllFolders(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('admin.directory.loadFailed'), { variant: 'error' });
    } finally {
      setFoldersLoading(false);
    }
  }, [t]);

  async function runDirectoryBatchAction(
    payload: DirectoryBatchAction,
    successKey: string,
    closeDialog: () => void,
  ) {
    if (payload.items.length === 0) return;
    setBatchBusy(true);
    try {
      const result = await adminApiGateway.batchDirectory(payload);
      if (result.failed.length > 0) {
        showToast(
          t('admin.directory.batchPartial', {
            succeeded: result.succeeded.length,
            failed: result.failed.length,
          }),
          { variant: 'error' },
        );
      } else {
        showToast(t(successKey, { count: result.succeeded.length }));
      }
      closeDialog();
      exitBatchMode();
      await loadDirectory();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.directory.batchFailed'),
        { variant: 'error' },
      );
    } finally {
      setBatchBusy(false);
    }
  }

  function handleConfirmMove() {
    return runDirectoryBatchAction(
      {
        action: 'move',
        targetFolderId: moveTargetId,
        items: buildBatchItems(),
      },
      'admin.directory.batchMoved',
      () => setMoveDialogOpen(false),
    );
  }

  function handleConfirmDelete() {
    return runDirectoryBatchAction(
      {
        action: 'delete',
        items: buildBatchItems(),
      },
      'admin.directory.batchDeleted',
      () => setDeleteDialogOpen(false),
    );
  }

  function handleShareFolder() {
    const folder = directory?.currentFolder;
    if (!folder) return;
    const title = resolveLocalizedText(folder.name, locale, folder.slug);
    const coverUrl = resolveCoverUrl(folder.cover);
    const countLabel = formatAdminFolderSubtitle(folder);

    setShareTarget({
      title,
      targetType: 'folder',
      targetKey: folder.slug,
      coverUrl,
      itemCountLabel: countLabel,
    });
  }

  const batchActions = useMemo<CloudBatchAction[]>(
    () => [
      {
        id: 'move',
        label: t('admin.directory.moveTo'),
        icon: <FolderInput aria-hidden="true" className="size-3.5" />,
        variant: 'secondary' as const,
        disabled: batchBusy,
        onClick: (): void => {
          void openMoveDialog();
        },
      },
      {
        id: 'delete',
        label: t('common.delete'),
        icon: <Trash2 aria-hidden="true" className="size-3.5" />,
        variant: 'destructive' as const,
        disabled: batchBusy,
        onClick: () => setDeleteDialogOpen(true),
      },
    ],
    [batchBusy, openMoveDialog, t],
  );

  const renderEmptyState = () => (
    <section
      className={styles.emptyState}
      data-testid={isFolderView ? 'folder-empty-state' : 'root-empty-state'}
    >
      <div aria-hidden="true" className={styles.emptyIllustration}>
        {[0, 1, 2, 3].map((slot) => (
          <span key={slot} className={styles.emptyIllustrationTile}>
            <Folder className="size-7" strokeWidth={1.6} />
          </span>
        ))}
      </div>

      <div className={styles.emptyCopy}>
        <p className={sharedStyles.emptyTitle}>
          {isFolderView
            ? t('admin.directory.folderEmptyDesc')
            : t('admin.directory.rootEmptyDesc')}
        </p>
        <p className={sharedStyles.emptySubtitle}>
          {t('admin.directory.emptySubHint')}
        </p>
      </div>

      <div className={styles.emptyActions}>
        <Button
          data-testid="empty-create-folder-btn"
          type="button"
          variant="outline"
          onClick={() => setCreateDialogKind('folder')}
        >
          <FolderPlus aria-hidden="true" className="size-4" />
          <span>
            {isFolderView
              ? t('admin.directory.newSubfolder')
              : t('admin.directory.newFolder')}
          </span>
        </Button>
        <Button
          data-testid="empty-create-album-btn"
          type="button"
          variant="outline"
          onClick={() => setCreateDialogKind('album')}
        >
          <ImagePlus aria-hidden="true" className="size-4" />
          <span>{t('admin.directory.newAlbum')}</span>
        </Button>
      </div>
    </section>
  );

  return (
    <div
      className={styles.page}
      data-testid={isFolderView ? 'admin-folder-page' : 'admin-root-directory-page'}
    >
      {loading && !directory ? (
        <MobileInlineLoading label={t('common.loading')} variant="cards" />
      ) : error && !directory ? (
        <CloudErrorState
          actionLabel={t('common.retry')}
          buttonSize="default"
          message={error}
          tone="destructive"
          onAction={() => void loadDirectory()}
        />
      ) : gridItems.length === 0 && viewMode !== 'tree' ? (
        renderEmptyState()
      ) : (
        <>
          {viewMode === 'tree' ? (
            <CloudDirectoryTree
              albums={treeAlbumNodes}
              albumsEmptyLabel={
                isFolderView
                  ? t('admin.directory.folderEmptyDesc')
                  : t('admin.directory.rootEmptyDesc')
              }
              albumsHeading={t('admin.directory.treeAlbumsHeading')}
              emptyTitle={t('admin.directory.rootEmptyDesc')}
              folders={treeFolderNodes}
              foldersHeading={t('admin.directory.treeFoldersHeading')}
              foldersLoading={treeLoading}
              newBadgeLabel={t('cloud.newBadge')}
              rootNode={{
                label: t('admin.directory.rootOption'),
                isCurrent: currentFolderId === null,
                currentTagLabel: t('admin.directory.treeCurrentFolder'),
                metaLabel: rootMetaLabel,
                testId: 'admin-tree-root',
                onSelect: () => {
                  navigate(APP_ROUTES.adminHome);
                },
              }}
              showEmptyAlbumsSection
              testId="admin-directory-tree"
              onSelectAlbum={(album) => {
                const matched = gridItems.find(
                  (item) => item.kind === 'album' && item.id === album.id,
                );
                if (!matched) return;
                if (batchMode) {
                  toggleSelect(matched);
                } else if (matched.to) {
                  navigate(matched.to);
                }
              }}
              onSelectFolder={(folder) => {
                navigate(appPaths.adminFolder(folder.id));
              }}
            />
          ) : (
            <CloudContainerGrid
              batchMode={batchMode}
              density={viewMode === 'medium' ? 'medium' : 'large'}
              items={gridItems}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
            />
          )}

        </>
      )}

      {/* 根目录与文件夹详情页均保留左下角 3 态切换胶囊（空态可切目录树，顶部严格留白不放按钮） */}
      {!batchMode && !isFolderView ? (
        <div className={styles.rootBottomControlRow}>
          {renderViewModeSwitcher()}
          {gridItems.length > 0 ? (
            <Button
              data-testid="root-batch-edit-btn"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setBatchMode(true)}
            >
              <CheckSquare aria-hidden="true" className="size-3.5" />
              <span>{t('admin.directory.batchEdit')}</span>
            </Button>
          ) : null}
        </div>
      ) : !batchMode && isFolderView ? (
        <div className={styles.folderFloatingSwitcherWrap}>
          {renderViewModeSwitcher()}
        </div>
      ) : null}

      {/* 批量编辑底部固定条 */}
      {batchMode ? (
        <CloudBatchBar
          actions={batchActions}
          selectedCount={selectedIds.size}
          totalCount={gridItems.length}
          onDone={exitBatchMode}
          onToggleSelectAll={handleToggleSelectAll}
        />
      ) : isFolderView ? (
        /* 文件夹详情页底部固定 4 项操作条（左 设置、批量编辑；右 分享 + 新建；无邀请按钮） */
        <CloudContainerActionBar
          ariaLabel={t('admin.directory.folderActionsAria')}
          batchDisabled={gridItems.length === 0}
          batchLabel={t('admin.directory.batchEdit')}
          batchTestId="folder-action-batch"
          homeLabel={t('cloud.actionBackHome')}
          homeTestId="folder-action-home"
          primaryDisabled={false}
          primaryLabel={t('admin.create.tabLabel')}
          primaryTestId="folder-action-new"
          settingsDisabled={!directory?.currentFolder}
          settingsLabel={t('admin.directory.actionSettings')}
          settingsTestId="folder-action-settings"
          shareDisabled={!directory?.currentFolder}
          shareLabel={t('admin.directory.actionShare')}
          shareTestId="folder-action-share"
          testId="folder-bottom-action-bar"
          onBatch={() => setBatchMode(true)}
          onHome={() => navigate(APP_ROUTES.adminHome)}
          onPrimary={() => setCreateMenuOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onShare={handleShareFolder}
        />
      ) : null}

      {/* 新建菜单 + 单字段居中命名弹窗 */}
      <CloudCreateActionMenu
        open={createMenuOpen}
        onOpenChange={setCreateMenuOpen}
        onSelect={(kind) => setCreateDialogKind(kind)}
      />
      <CloudCreateNameDialog
        kind={createDialogKind}
        parentId={currentFolderId}
        onClose={() => setCreateDialogKind(null)}
        onCreated={() => void loadDirectory()}
      />

      {/* 移动到目标文件夹树选择器 */}
      <Dialog
        open={moveDialogOpen}
        onOpenChange={(next) => {
          if (!batchBusy) setMoveDialogOpen(next);
        }}
      >
        <DialogContent data-testid="directory-move-dialog">
          <DialogHeader>
            <DialogTitle>{t('admin.directory.moveDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('admin.directory.moveDialogDesc', { count: selectedIds.size })}
            </DialogDescription>
          </DialogHeader>

          <div className={sharedStyles.pickerList}>
            <button
              className={`${sharedStyles.pickerRow} ${
                moveTargetId === null ? sharedStyles.pickerRowSelected : ''
              }`}
              data-testid="move-target-root"
              disabled={batchBusy || currentFolderId === null}
              type="button"
              onClick={() => setMoveTargetId(null)}
            >
              <Folder aria-hidden="true" className="size-4 shrink-0 text-primary" />
              <span>{t('admin.directory.rootOption')}</span>
            </button>

            {foldersLoading ? (
              <p className="m-0 px-2 py-3 text-xs text-muted-foreground">
                {t('common.loading')}
              </p>
            ) : (
              allFolders.map((folder) => {
                const disabled =
                  batchBusy ||
                  blockedMoveTargets.has(folder.id) ||
                  folder.id === currentFolderId;
                const indentPx = Math.max(0, folder.depth - 1) * 16;
                return (
                  <button
                    key={folder.id}
                    className={`${sharedStyles.pickerRow} ${
                      moveTargetId === folder.id ? sharedStyles.pickerRowSelected : ''
                    }`}
                    data-testid={`move-target-${folder.id}`}
                    disabled={disabled}
                    style={{ paddingLeft: `${indentPx + 10}px` }}
                    type="button"
                    onClick={() => setMoveTargetId(folder.id)}
                  >
                    <Folder aria-hidden="true" className="size-4 shrink-0 opacity-75" />
                    <span className="truncate">
                      {resolveLocalizedText(folder.name, locale, folder.slug)}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            <Button
              disabled={batchBusy}
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setMoveDialogOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              data-testid="move-confirm-btn"
              disabled={batchBusy || moveTargetId === currentFolderId}
              size="sm"
              type="button"
              variant="default"
              onClick={() => void handleConfirmMove()}
            >
              {batchBusy ? t('common.saving') : t('admin.directory.confirmMove')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 批量删除确认弹窗 */}
      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(next) => {
          if (!batchBusy) setDeleteDialogOpen(next);
        }}
      >
        <DialogContent
          className="w-[min(calc(100vw-32px),380px)]"
          data-testid="directory-delete-dialog"
        >
          <DialogHeader>
            <DialogTitle>{t('admin.directory.deleteDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('admin.directory.deleteDialogDesc', { count: selectedIds.size })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-end gap-2 px-4 py-3">
            <Button
              disabled={batchBusy}
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              data-testid="delete-confirm-btn"
              disabled={batchBusy}
              size="sm"
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
            >
              {batchBusy ? t('common.saving') : t('common.delete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 统一文件夹设置抽屉 + 两步删除流 */}
      <CloudContainerSettingsDrawer
        initial={
          directory?.currentFolder
            ? {
                id: directory.currentFolder.id,
                name: resolveLocalizedText(
                  directory.currentFolder.name,
                  locale,
                  directory.currentFolder.slug,
                ),
                coverMediaId: directory.currentFolder.coverMediaId ?? null,
                isPinned: directory.currentFolder.isPinned,
                showContactButton:
                  directory.currentFolder.showContactButton ?? true,
                watermarkEnabled:
                  directory.currentFolder.watermarkEnabled ?? false,
                allowDownload: directory.currentFolder.allowDownload ?? true,
                allowShare: directory.currentFolder.allowShare ?? true,
              }
            : null
        }
        kind="folder"
        open={settingsOpen}
        onDeleted={() => {
          const backTo = directory?.currentFolder?.parentId
            ? appPaths.adminFolder(directory.currentFolder.parentId)
            : APP_ROUTES.adminHome;
          navigate(backTo, { replace: true });
        }}
        onOpenChange={setSettingsOpen}
        onSaved={() => void loadDirectory()}
      />

      {/* 商客共用海报分享抽屉 */}
      <CloudShareDrawer
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />
    </div>
  );
}

export default AdminDirectoryPage;
