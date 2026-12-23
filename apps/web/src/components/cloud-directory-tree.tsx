import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Image as ImageIcon,
  Pin,
} from 'lucide-react';
import { MobileInlineEmpty } from './mobile-inline-empty.js';
import { useI18n } from '../design-system.js';
import styles from './cloud-shared.module.css';

export interface CloudTreeFolderNode {
  id: string;
  parentId: string | null;
  name: string;
  depth: number;
  isPinned?: boolean;
  isNew?: boolean;
  metaLabel?: string;
  isCurrent?: boolean;
  testId?: string;
}

export interface CloudTreeAlbumNode {
  id: string;
  title: string;
  coverUrl?: string | null;
  isPinned?: boolean;
  isNew?: boolean;
  metaLabel?: string;
  isSelected?: boolean;
  showCheckbox?: boolean;
  isCurrent?: boolean;
  testId?: string;
}

export interface CloudTreeRootNode {
  label: string;
  isCurrent?: boolean;
  currentTagLabel?: string;
  metaLabel?: string;
  testId?: string;
  onSelect: () => void;
}

export interface CloudDirectoryTreeProps {
  testId: string;
  foldersHeading: string;
  albumsHeading: string;
  emptyTitle: string;
  albumsEmptyLabel?: string;
  foldersLoading?: boolean;
  loadingLabel?: string;
  newBadgeLabel: string;
  rootNode: CloudTreeRootNode;
  folders: readonly CloudTreeFolderNode[];
  albums: readonly CloudTreeAlbumNode[];
  showEmptyAlbumsSection?: boolean;
  onSelectFolder: (folder: CloudTreeFolderNode) => void;
  onSelectAlbum: (album: CloudTreeAlbumNode) => void;
}

const INDENT_STEP_PX = 16;
const MAX_INDENT_LEVEL = 5;

/**
 * 访客端与商家端共用的目录树公共组件：
 * - 左侧提供 2 态（收缩 | 展开）按钮（支持按分支独立切换与顶部一键全部收缩/展开）；
 * - 点击具体目录或根目录主体时触发 onSelectFolder / rootNode.onSelect（支持在目录树视图内直接下钻导航）；
 * - 所有按钮显式声明 data-slot 并移除阴影，防止浅色模式下被全局 button 样式污染。
 */
export function CloudDirectoryTree({
  testId,
  foldersHeading,
  albumsHeading,
  emptyTitle,
  albumsEmptyLabel,
  foldersLoading = false,
  loadingLabel,
  newBadgeLabel,
  rootNode,
  folders,
  albums,
  showEmptyAlbumsSection = false,
  onSelectFolder,
  onSelectAlbum,
}: CloudDirectoryTreeProps) {
  const { t } = useI18n();
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const { branchIds, visibleFolders } = useMemo(() => {
    const idSet = new Set(folders.map((folder) => folder.id));
    const childrenByParent = new Map<string | null, CloudTreeFolderNode[]>();

    for (const folder of folders) {
      const parentKey =
        folder.parentId && idSet.has(folder.parentId) ? folder.parentId : null;
      const list = childrenByParent.get(parentKey) ?? [];
      list.push(folder);
      childrenByParent.set(parentKey, list);
    }

    const branches = new Set<string>();
    for (const [parentId, children] of childrenByParent.entries()) {
      if (parentId !== null && children.length > 0) {
        branches.add(parentId);
      }
    }

    const flattened: CloudTreeFolderNode[] = [];
    const visited = new Set<string>();

    const walk = (parentId: string | null) => {
      const nodes = childrenByParent.get(parentId);
      if (!nodes) return;
      for (const node of nodes) {
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        flattened.push(node);
        if (branches.has(node.id) && !collapsedIds.has(node.id)) {
          walk(node.id);
        }
      }
    };

    walk(null);

    return { branchIds: branches, visibleFolders: flattened };
  }, [collapsedIds, folders]);

  const hasBranches = branchIds.size > 0;
  const allCollapsed =
    hasBranches && Array.from(branchIds).every((id) => collapsedIds.has(id));

  const toggleBranch = (folderId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const toggleAllBranches = () => {
    setCollapsedIds(() => (allCollapsed ? new Set() : new Set(branchIds)));
  };

  if (!foldersLoading && folders.length === 0 && albums.length === 0 && !showEmptyAlbumsSection) {
    return <MobileInlineEmpty title={emptyTitle} />;
  }

  return (
    <div className={styles.treeViewWrap} data-testid={testId}>
      <section className={styles.treeSection}>
        <div className={styles.treeSectionHeader}>
          {hasBranches ? (
            <button
              aria-expanded={!allCollapsed}
              className={styles.treeExpandAllBtn}
              data-slot="cloud-tree-expand-all"
              data-testid="cloud-tree-expand-all-btn"
              type="button"
              onClick={toggleAllBranches}
            >
              {allCollapsed ? (
                <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
              ) : (
                <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
              )}
              <span>
                {allCollapsed
                  ? t('cloud.treeExpandAll')
                  : t('cloud.treeCollapseAll')}
              </span>
            </button>
          ) : null}
          <h2 className={styles.treeSectionTitle}>{foldersHeading}</h2>
        </div>

        <div className={styles.treeList}>
          <div
            className={`${styles.treeRow} ${
              rootNode.isCurrent ? styles.treeRowActive : ''
            }`}
          >
            <span aria-hidden="true" className={styles.treeToggleSpacer} />
            <button
              className={styles.treeRowMainBtn}
              data-slot="cloud-tree-row"
              data-testid={rootNode.testId}
              type="button"
              onClick={rootNode.onSelect}
            >
              <Folder aria-hidden="true" className="size-4 shrink-0 text-primary" />
              <span className={styles.treeRowTitle}>{rootNode.label}</span>
              {rootNode.isCurrent && rootNode.currentTagLabel ? (
                <span className={styles.treeCurrentTag}>
                  {rootNode.currentTagLabel}
                </span>
              ) : null}
              {rootNode.metaLabel ? (
                <span className={styles.treeRowMeta}>
                  {rootNode.metaLabel}
                </span>
              ) : null}
            </button>
          </div>

          {foldersLoading && visibleFolders.length === 0 ? (
            <p className="m-0 px-3 py-2.5 text-xs text-muted-foreground">
              {loadingLabel ?? t('common.loading')}
            </p>
          ) : (
            visibleFolders.map((folder) => {
              const hasChildren = branchIds.has(folder.id);
              const isCollapsed = collapsedIds.has(folder.id);
              const indentLevel = Math.min(
                Math.max(0, folder.depth - 1),
                MAX_INDENT_LEVEL,
              );
              const indentPx = indentLevel * INDENT_STEP_PX;

              return (
                <div
                  key={folder.id}
                  className={`${styles.treeRow} ${
                    folder.isCurrent ? styles.treeRowActive : ''
                  }`}
                  style={{ paddingLeft: `${indentPx + 8}px` }}
                >
                  {hasChildren ? (
                    <button
                      aria-expanded={!isCollapsed}
                      aria-label={
                        isCollapsed
                          ? t('cloud.treeExpand')
                          : t('cloud.treeCollapse')
                      }
                      className={styles.treeToggleBtn}
                      data-slot="cloud-tree-toggle"
                      data-testid={`cloud-tree-toggle-${folder.id}`}
                      type="button"
                      onClick={() => toggleBranch(folder.id)}
                    >
                      {isCollapsed ? (
                        <ChevronRight aria-hidden="true" className="size-3.5" />
                      ) : (
                        <ChevronDown aria-hidden="true" className="size-3.5" />
                      )}
                    </button>
                  ) : (
                    <span aria-hidden="true" className={styles.treeToggleSpacer} />
                  )}

                  <button
                    className={styles.treeRowMainBtn}
                    data-slot="cloud-tree-row"
                    data-testid={folder.testId ?? `cloud-tree-folder-${folder.id}`}
                    type="button"
                    onClick={() => {
                      if (hasChildren && isCollapsed) {
                        toggleBranch(folder.id);
                      }
                      onSelectFolder(folder);
                    }}
                  >
                    <Folder
                      aria-hidden="true"
                      className="size-4 shrink-0 text-primary"
                    />
                    <span className={styles.treeRowTitle}>{folder.name}</span>
                    {folder.isNew ? (
                      <span
                        className={styles.treeNewBadge}
                        data-testid="cloud-new-badge"
                      >
                        {newBadgeLabel}
                      </span>
                    ) : null}
                    {folder.isPinned ? (
                      <Pin
                        aria-hidden="true"
                        className="size-3 shrink-0 text-primary"
                      />
                    ) : null}
                    {folder.metaLabel ? (
                      <span className={styles.treeRowMeta}>
                        {folder.metaLabel}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {albums.length > 0 || showEmptyAlbumsSection ? (
        <section className={styles.treeSection}>
          <h2 className={styles.treeSectionTitle}>{albumsHeading}</h2>
          {albums.length === 0 ? (
            <p className="m-0 px-2 py-3 text-xs text-muted-foreground">
              {albumsEmptyLabel ?? emptyTitle}
            </p>
          ) : (
            <div className={styles.treeList}>
              {albums.map((album) => {
                const isActive = Boolean(album.isCurrent || album.isSelected);
                return (
                  <div
                    key={album.id}
                    className={`${styles.treeRow} ${
                      isActive ? styles.treeRowActive : ''
                    }`}
                  >
                    <button
                      className={styles.treeRowMainBtn}
                      data-slot="cloud-tree-row"
                      data-testid={album.testId ?? `cloud-tree-album-${album.id}`}
                      type="button"
                      onClick={() => onSelectAlbum(album)}
                    >
                      {album.showCheckbox ? (
                        <span
                          aria-hidden="true"
                          className={`${styles.treeCheckbox} ${
                            album.isSelected ? styles.treeCheckboxChecked : ''
                          }`}
                        >
                          {album.isSelected ? (
                            <Check className="size-3" strokeWidth={2.6} />
                          ) : null}
                        </span>
                      ) : album.coverUrl ? (
                        <img
                          alt=""
                          className={styles.treeAlbumThumb}
                          src={album.coverUrl}
                        />
                      ) : (
                        <ImageIcon
                          aria-hidden="true"
                          className="size-4 shrink-0 opacity-70"
                        />
                      )}
                      <span className={styles.treeRowTitle}>{album.title}</span>
                      {album.isNew ? (
                        <span
                          className={styles.treeNewBadge}
                          data-testid="cloud-new-badge"
                        >
                          {newBadgeLabel}
                        </span>
                      ) : null}
                      {album.isPinned ? (
                        <Pin
                          aria-hidden="true"
                          className="size-3 shrink-0 text-primary"
                        />
                      ) : null}
                      {album.metaLabel ? (
                        <span className={styles.treeRowMeta}>
                          {album.metaLabel}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
