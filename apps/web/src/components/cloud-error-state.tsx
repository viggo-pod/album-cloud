import { Button } from '@/components/ui/button.js';
import sharedStyles from './cloud-shared.module.css';

export interface CloudErrorStateProps {
  message: string;
  actionLabel: string;
  onAction: () => void;
  testId?: string;
  tone?: 'destructive' | 'muted';
  buttonSize?: 'sm' | 'default';
}

/**
 * 商客端公共错误提示块（统一居中布局与重试/返回按钮）。
 */
export function CloudErrorState({
  message,
  actionLabel,
  onAction,
  testId,
  tone = 'muted',
  buttonSize = 'sm',
}: CloudErrorStateProps) {
  return (
    <div className={sharedStyles.errorBox} data-testid={testId} role="alert">
      <p
        className={`m-0 text-sm ${
          tone === 'destructive' ? 'text-destructive' : 'text-muted-foreground'
        }`}
      >
        {message}
      </p>
      <Button size={buttonSize} type="button" variant="outline" onClick={onAction}>
        {actionLabel}
      </Button>
    </div>
  );
}
