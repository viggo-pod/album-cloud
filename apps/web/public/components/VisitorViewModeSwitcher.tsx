import { CloudViewModeSwitcher } from '@/components/cloud-view-mode-switcher.js';
import { useI18n } from '@/design-system.js';
import type { VisitorViewMode } from '@/lib/visitor-cloud-storage.js';

export interface VisitorViewModeSwitcherProps {
  value: VisitorViewMode;
  onChange: (next: VisitorViewMode) => void;
}

/**
 * 访客端右上角常驻 3 态视图切换胶囊：中图 | 大图 | 目录树（复用公共 CloudViewModeSwitcher）。
 */
export function VisitorViewModeSwitcher({
  value,
  onChange,
}: VisitorViewModeSwitcherProps) {
  const { t } = useI18n();

  return (
    <CloudViewModeSwitcher
      ariaLabel={t('public.cloud.viewModeAria')}
      containerTestId="public-view-switcher"
      iconOnly
      options={[
        {
          value: 'medium',
          label: t('public.cloud.viewMedium'),
          testId: 'public-view-mode-medium',
        },
        {
          value: 'large',
          label: t('public.cloud.viewLarge'),
          testId: 'public-view-mode-large',
        },
        {
          value: 'tree',
          label: t('public.cloud.viewTree'),
          testId: 'public-view-mode-tree',
        },
      ]}
      value={value}
      onChange={onChange}
    />
  );
}
