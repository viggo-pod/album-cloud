import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import {
  ColorModeToggleLogo,
  LanguageToggleLogo,
  useI18n,
} from '../design-system.js';
import styles from './mobile-app-shell.module.css';

export interface TopBarBreadcrumbItem {
  id?: string;
  label: string;
  to?: string;
  onClick?: () => void;
}

export interface TopBarBrand {
  storeName?: string;
  logoUrl?: string | null;
  rootTo: string;
  rootLabel?: string;
  ready?: boolean;
}

export interface TopBarHierarchyState {
  breadcrumbs: TopBarBreadcrumbItem[];
  isPageHeading?: boolean;
  onBack?: () => void;
  selectionCount?: number | null;
}

export type CollapsedBreadcrumbEntry =
  | {
      kind: 'crumb';
      crumb: TopBarBreadcrumbItem;
      index: number;
      isLast: boolean;
    }
  | {
      kind: 'ellipsis';
      hiddenCount: number;
      hiddenCrumbs: TopBarBreadcrumbItem[];
    };

const DEFAULT_MAX_VISIBLE_CRUMBS = 3;

/**
 * 折叠深层路径中间节点（保留首节点与末尾节点），确保 8 级嵌套目录在窄屏顶栏下不溢出。
 */
export function collapseBreadcrumbs(
  crumbs: readonly TopBarBreadcrumbItem[],
  maxVisible = DEFAULT_MAX_VISIBLE_CRUMBS,
): CollapsedBreadcrumbEntry[] {
  const limit = Math.max(3, Math.floor(maxVisible));
  if (crumbs.length === 0) return [];
  if (crumbs.length <= limit) {
    return crumbs.map((crumb, index) => ({
      kind: 'crumb',
      crumb,
      index,
      isLast: index === crumbs.length - 1,
    }));
  }

  const tailCount = limit - 1;
  const tailStartIndex = crumbs.length - tailCount;
  const first = crumbs[0];
  if (!first) return [];
  const hiddenCrumbs = crumbs.slice(1, tailStartIndex);
  const entries: CollapsedBreadcrumbEntry[] = [
    { kind: 'crumb', crumb: first, index: 0, isLast: false },
    {
      kind: 'ellipsis',
      hiddenCount: hiddenCrumbs.length,
      hiddenCrumbs: [...hiddenCrumbs],
    },
  ];
  for (let index = tailStartIndex; index < crumbs.length; index += 1) {
    const item = crumbs[index];
    if (!item) continue;
    entries.push({
      kind: 'crumb',
      crumb: item,
      index,
      isLast: index === crumbs.length - 1,
    });
  }
  return entries;
}

interface TopBarHierarchyContextValue {
  hierarchy: TopBarHierarchyState;
  setHierarchy: (next: TopBarHierarchyState) => void;
  resetHierarchy: () => void;
}

const EMPTY_HIERARCHY: TopBarHierarchyState = {
  breadcrumbs: [],
  isPageHeading: false,
  onBack: undefined,
  selectionCount: null,
};

const NOOP_HIERARCHY_CONTEXT: TopBarHierarchyContextValue = {
  hierarchy: EMPTY_HIERARCHY,
  setHierarchy: () => undefined,
  resetHierarchy: () => undefined,
};

const TopBarHierarchyContext = createContext<TopBarHierarchyContextValue>(
  NOOP_HIERARCHY_CONTEXT,
);

export function TopBarHierarchyProvider({
  children,
  resetKey,
}: {
  children: ReactNode;
  resetKey?: string;
}) {
  const [hierarchy, setHierarchyState] =
    useState<TopBarHierarchyState>(EMPTY_HIERARCHY);

  useEffect(() => {
    setHierarchyState(EMPTY_HIERARCHY);
  }, [resetKey]);

  const setHierarchy = useCallback((next: TopBarHierarchyState) => {
    setHierarchyState(next);
  }, []);

  const resetHierarchy = useCallback(() => {
    setHierarchyState(EMPTY_HIERARCHY);
  }, []);

  const value = useMemo(
    () => ({ hierarchy, setHierarchy, resetHierarchy }),
    [hierarchy, setHierarchy, resetHierarchy],
  );

  return (
    <TopBarHierarchyContext.Provider value={value}>
      {children}
    </TopBarHierarchyContext.Provider>
  );
}

export function useTopBarHierarchy(): TopBarHierarchyContextValue {
  return useContext(TopBarHierarchyContext);
}

export interface MobileTopBarProps {
  brand?: TopBarBrand;
  breadcrumbs?: readonly TopBarBreadcrumbItem[];
  showBack?: boolean;
  onBack?: () => void;
  isPageHeading?: boolean;
  maxVisibleCrumbs?: number;
  selectionCount?: number | null;
}

/**
 * 全站统一顶部固定状态栏（F2-001）：
 * - 左侧：店铺 Logo（点击回当前端根目录）+ 层级锚定层（返回箭头 `<` + 可点击/可横向滚动/中间折叠面包屑）
 * - 右侧：固定仅保留 i18n 中英切换 + 深浅模式切换（零搜索框、零批量编辑、零管理员退出登录按钮）
 */
export function MobileTopBar({
  brand,
  breadcrumbs = [],
  showBack = false,
  onBack,
  isPageHeading = false,
  maxVisibleCrumbs = DEFAULT_MAX_VISIBLE_CRUMBS,
  selectionCount = null,
}: MobileTopBarProps) {
  const { t } = useI18n();
  const [logoLoaded, setLogoLoaded] = useState(false);
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const logoUrl = brand?.logoUrl ?? null;
  const storeName = brand?.storeName?.trim() ?? '';
  const brandReady = brand?.ready !== false;
  const hasBreadcrumbs = breadcrumbs.length > 0;
  const hasHierarchy = hasBreadcrumbs || showBack;

  const breadcrumbSignature = breadcrumbs
    .map((item) => `${item.id ?? ''}:${item.label}:${item.to ?? ''}`)
    .join('|');

  useEffect(() => {
    setLogoLoaded(false);
    setLogoLoadFailed(false);
  }, [logoUrl]);

  useEffect(() => {
    setExpanded(false);
  }, [breadcrumbSignature]);

  const displayEntries: CollapsedBreadcrumbEntry[] = expanded
    ? breadcrumbs.map((crumb, index) => ({
        kind: 'crumb',
        crumb,
        index,
        isLast: index === breadcrumbs.length - 1,
      }))
    : collapseBreadcrumbs(breadcrumbs, maxVisibleCrumbs);

  const brandAriaLabel =
    brand?.rootLabel?.trim() || storeName || t('nav.backToRoot');

  const renderBrandVisual = () => {
    if (logoUrl && !logoLoadFailed) {
      return (
        <span className={styles.topLogo}>
          <img
            alt=""
            className={
              logoLoaded
                ? 'size-full object-cover opacity-100 transition-opacity duration-150'
                : 'size-full object-cover opacity-0'
            }
            src={logoUrl}
            onError={() => setLogoLoadFailed(true)}
            onLoad={() => setLogoLoaded(true)}
          />
        </span>
      );
    }
    if (storeName) {
      return (
        <span aria-hidden="true" className={styles.topMark}>
          {storeName.slice(0, 1).toUpperCase()}
        </span>
      );
    }
    return (
      <span className={styles.topLogo}>
        <img alt="" className="size-full object-cover" src="/icons/icon.svg" />
      </span>
    );
  };

  return (
    <header className={styles.topBar} data-testid="mobile-top-bar">
      <div className={styles.topLeft}>
        {brand && brandReady ? (
          <Link
            aria-label={brandAriaLabel}
            className={
              hasHierarchy ? styles.topLogoOnlyLink : styles.topBrandLink
            }
            data-testid="mobile-top-bar-brand"
            title={brandAriaLabel}
            to={brand.rootTo}
          >
            {renderBrandVisual()}
            {!hasHierarchy ? (
              <span className={styles.topBrandName}>
                {storeName || brand.rootLabel || t('nav.rootDirectory')}
              </span>
            ) : null}
          </Link>
        ) : null}

        {showBack ? (
          <button
            aria-label={t('nav.back')}
            className={styles.topIconBtn}
            data-slot="top-icon-button"
            data-testid="mobile-shell-back"
            type="button"
            onClick={onBack}
          >
            <ChevronLeft aria-hidden="true" className="size-4" strokeWidth={2} />
          </button>
        ) : null}

        {hasBreadcrumbs ? (
          <nav
            aria-label={t('nav.breadcrumb')}
            className={styles.topBreadcrumb}
            data-testid="mobile-shell-breadcrumb"
          >
            {displayEntries.map((entry, idx) => {
              if (entry.kind === 'ellipsis') {
                return (
                  <Fragment key="breadcrumb-ellipsis">
                    {idx > 0 ? (
                      <span
                        aria-hidden="true"
                        className={styles.topBreadcrumbSep}
                      >
                        /
                      </span>
                    ) : null}
                    <button
                      aria-label={t('nav.expandBreadcrumb')}
                      className={styles.topBreadcrumbEllipsis}
                      data-slot="top-breadcrumb-ellipsis"
                      data-testid="mobile-top-bar-ellipsis"
                      title={t('nav.expandBreadcrumb')}
                      type="button"
                      onClick={() => setExpanded(true)}
                    >
                      …
                    </button>
                  </Fragment>
                );
              }

              const { crumb, index, isLast } = entry;
              return (
                <Fragment key={crumb.id ?? `${crumb.label}-${index}`}>
                  {idx > 0 ? (
                    <span
                      aria-hidden="true"
                      className={styles.topBreadcrumbSep}
                    >
                      /
                    </span>
                  ) : null}
                  {!isLast && crumb.to ? (
                    <Link
                      className={styles.topBreadcrumbLink}
                      to={crumb.to}
                      onClick={crumb.onClick}
                    >
                      {crumb.label}
                    </Link>
                  ) : !isLast && crumb.onClick ? (
                    <button
                      className={styles.topBreadcrumbLinkBtn}
                      data-slot="top-breadcrumb-link"
                      type="button"
                      onClick={crumb.onClick}
                    >
                      {crumb.label}
                    </button>
                  ) : isLast ? (
                    <span
                      aria-current="page"
                      className={styles.topBreadcrumbCurrent}
                    >
                      {isPageHeading ? (
                        <h1
                          className={styles.topPageTitle}
                          data-testid="mobile-shell-page-title"
                        >
                          {crumb.label}
                        </h1>
                      ) : (
                        <span
                          className={styles.topPageTitle}
                          data-testid="mobile-shell-page-title"
                        >
                          {crumb.label}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className={styles.topBreadcrumbParent}>
                      {crumb.label}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </nav>
        ) : null}

        {typeof selectionCount === 'number' && selectionCount > 0 ? (
          <span
            className={styles.topSelectionPill}
            data-testid="mobile-top-bar-selection"
          >
            {t('nav.selectedCount', { count: selectionCount })}
          </span>
        ) : null}
      </div>

      <div className={styles.topActions} data-testid="mobile-top-bar-actions">
        <LanguageToggleLogo />
        <ColorModeToggleLogo />
      </div>
    </header>
  );
}
