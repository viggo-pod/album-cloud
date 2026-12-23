import { FolderTree, Grid3x3, LayoutGrid } from 'lucide-react';
import styles from './cloud-shared.module.css';

export type CloudViewMode = 'medium' | 'large' | 'tree';

export interface CloudViewModeOption {
  value: CloudViewMode;
  label: string;
  testId: string;
}

export interface CloudViewModeSwitcherProps {
  ariaLabel: string;
  containerTestId: string;
  options: readonly CloudViewModeOption[];
  value: CloudViewMode;
  onChange: (next: CloudViewMode) => void;
  iconOnly?: boolean;
}

function renderModeIcon(mode: CloudViewMode) {
  if (mode === 'medium') {
    return <Grid3x3 aria-hidden="true" className="size-3.5 shrink-0" />;
  }
  if (mode === 'large') {
    return <LayoutGrid aria-hidden="true" className="size-3.5 shrink-0" />;
  }
  return <FolderTree aria-hidden="true" className="size-3.5 shrink-0" />;
}

/**
 * 访客端与商家端共用的 3 态视图切换胶囊（中图 / 大图 / 目录树）。
 * 每个按钮显式声明 data-slot 并清空全局阴影，避免浅色模式下被 @layer base button 规则污染。
 */
export function CloudViewModeSwitcher({
  ariaLabel,
  containerTestId,
  options,
  value,
  onChange,
  iconOnly = false,
}: CloudViewModeSwitcherProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={`${styles.viewModePill} ${
        iconOnly ? styles.viewModePillIconOnly : ''
      }`}
      data-testid={containerTestId}
      role="group"
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            aria-label={option.label}
            aria-pressed={active}
            className={`${styles.viewModeBtn} ${
              active ? styles.viewModeBtnActive : ''
            } ${iconOnly ? styles.viewModeBtnIconOnly : ''}`}
            data-slot="cloud-view-mode-btn"
            data-testid={option.testId}
            title={option.label}
            type="button"
            onClick={() => onChange(option.value)}
          >
            {renderModeIcon(option.value)}
            {iconOnly ? null : <span>{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
