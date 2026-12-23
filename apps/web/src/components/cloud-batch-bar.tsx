import type { ReactNode } from 'react';
import { CheckSquare, Square } from 'lucide-react';
import { Button } from '@/components/ui/button.js';
import { useI18n } from '@/design-system.js';
import styles from './cloud-shared.module.css';

export interface CloudBatchAction {
  id: string;
  label: string;
  icon?: ReactNode;
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
  disabled?: boolean;
  onClick: () => void;
}

export interface CloudBatchBarProps {
  selectedCount: number;
  totalCount: number;
  actions: readonly CloudBatchAction[];
  onToggleSelectAll: () => void;
  onDone: () => void;
}

/**
 * 底部固定「批量编辑」工具条（F2-005）：
 * 统一下沉至页面底部，不占顶栏空间；未选中任何项时自动禁用动作按钮。
 */
export function CloudBatchBar({
  selectedCount,
  totalCount,
  actions,
  onToggleSelectAll,
  onDone,
}: CloudBatchBarProps) {
  const { t } = useI18n();
  const allSelected = totalCount > 0 && selectedCount >= totalCount;

  return (
    <div
      aria-label={t('batch.toolbarAria')}
      className={styles.batchBar}
      data-testid="cloud-batch-bar"
      role="region"
    >
      <div className={styles.batchBarLeft}>
        <Button
          data-testid="cloud-batch-select-all"
          disabled={totalCount === 0}
          size="sm"
          type="button"
          variant="outline"
          onClick={onToggleSelectAll}
        >
          {allSelected ? (
            <CheckSquare aria-hidden="true" className="size-3.5" />
          ) : (
            <Square aria-hidden="true" className="size-3.5" />
          )}
          <span>{allSelected ? t('batch.deselectAll') : t('batch.selectAll')}</span>
        </Button>
        <span className={styles.batchCountBadge} data-testid="cloud-batch-count">
          {t('nav.selectedCount', { count: selectedCount })}
        </span>
      </div>

      <div className={styles.batchBarActions}>
        {actions.map((action) => (
          <Button
            key={action.id}
            data-testid={`cloud-batch-action-${action.id}`}
            disabled={selectedCount === 0 || action.disabled}
            size="sm"
            type="button"
            variant={action.variant ?? 'secondary'}
            onClick={action.onClick}
          >
            {action.icon}
            <span>{action.label}</span>
          </Button>
        ))}

        <Button
          data-testid="cloud-batch-done"
          size="sm"
          type="button"
          variant="default"
          onClick={onDone}
        >
          {t('batch.done')}
        </Button>
      </div>
    </div>
  );
}
