import { CheckSquare, Home, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button.js';
import sharedStyles from '@/components/cloud-shared.module.css';

export interface CloudContainerActionBarProps {
  ariaLabel: string;
  testId: string;
  settingsTestId: string;
  settingsLabel: string;
  settingsDisabled: boolean;
  onSettings: () => void;
  batchTestId: string;
  batchLabel: string;
  batchDisabled: boolean;
  onBatch: () => void;
  homeTestId?: string;
  homeLabel?: string;
  onHome?: () => void;
  shareTestId: string;
  shareLabel: string;
  shareDisabled: boolean;
  onShare: () => void;
  primaryTestId: string;
  primaryLabel: string;
  primaryDisabled: boolean;
  onPrimary: () => void;
}

/**
 * 商家端容器详情页（文件夹 / 相册）底部固定操作条：
 * 左侧「设置」「批量编辑」，右侧「返回主页」「分享」+ 主操作（「新建」或「选择素材」）。
 */
export function CloudContainerActionBar({
  ariaLabel,
  testId,
  settingsTestId,
  settingsLabel,
  settingsDisabled,
  onSettings,
  batchTestId,
  batchLabel,
  batchDisabled,
  onBatch,
  homeTestId,
  homeLabel,
  onHome,
  shareTestId,
  shareLabel,
  shareDisabled,
  onShare,
  primaryTestId,
  primaryLabel,
  primaryDisabled,
  onPrimary,
}: CloudContainerActionBarProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={sharedStyles.containerActionBar}
      data-testid={testId}
      role="region"
    >
      <div className={sharedStyles.containerActionLeft}>
        <button
          className={sharedStyles.containerIconAction}
          data-testid={settingsTestId}
          disabled={settingsDisabled}
          type="button"
          onClick={onSettings}
        >
          <Settings aria-hidden="true" className="size-5" strokeWidth={1.8} />
          <span>{settingsLabel}</span>
        </button>
        <button
          className={sharedStyles.containerIconAction}
          data-testid={batchTestId}
          disabled={batchDisabled}
          type="button"
          onClick={onBatch}
        >
          <CheckSquare aria-hidden="true" className="size-5" strokeWidth={1.8} />
          <span>{batchLabel}</span>
        </button>
      </div>

      <div className={sharedStyles.containerActionRight}>
        {homeLabel && onHome ? (
          <button
            className={sharedStyles.containerIconAction}
            data-testid={homeTestId}
            type="button"
            onClick={onHome}
          >
            <Home aria-hidden="true" className="size-5" strokeWidth={1.8} />
            <span>{homeLabel}</span>
          </button>
        ) : null}
        <Button
          className={sharedStyles.containerActionBtn}
          data-testid={shareTestId}
          disabled={shareDisabled}
          size="sm"
          type="button"
          variant="outline"
          onClick={onShare}
        >
          {shareLabel}
        </Button>
        <Button
          className={sharedStyles.containerActionBtn}
          data-testid={primaryTestId}
          disabled={primaryDisabled}
          size="sm"
          type="button"
          variant="default"
          onClick={onPrimary}
        >
          {primaryLabel}
        </Button>
      </div>
    </div>
  );
}
