import { Eye, EyeOff } from 'lucide-react';
import { useState, type InputHTMLAttributes } from 'react';

import { cn } from '@/lib/utils.js';
import { useI18n } from '../design-system.js';
import { Input } from './ui/input.js';

export interface PasswordInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  showLabel?: string;
  hideLabel?: string;
  wrapperClassName?: string;
}

/** 密码输入框公共组件：内置右侧眼睛显隐切换按钮，避免全局按钮样式挤压图标宽度。 */
export function PasswordInput({
  showLabel,
  hideLabel,
  className,
  wrapperClassName,
  ...props
}: PasswordInputProps) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const resolvedShowLabel = showLabel ?? t('common.showPassword');
  const resolvedHideLabel = hideLabel ?? t('common.hidePassword');

  return (
    <div className={cn('relative flex items-center', wrapperClassName)}>
      <Input
        {...props}
        className={cn('pr-10', className)}
        type={visible ? 'text' : 'password'}
      />
      <button
        aria-label={visible ? resolvedHideLabel : resolvedShowLabel}
        aria-pressed={visible}
        className="absolute right-2 z-10 inline-flex size-7 items-center justify-center rounded-[var(--ac-btn-radius)] border-0 bg-transparent p-0 text-muted-foreground shadow-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot="password-toggle"
        title={visible ? resolvedHideLabel : resolvedShowLabel}
        type="button"
        onClick={() => setVisible((current) => !current)}
      >
        {visible ? (
          <EyeOff aria-hidden="true" className="size-4 shrink-0" />
        ) : (
          <Eye aria-hidden="true" className="size-4 shrink-0" />
        )}
      </button>
    </div>
  );
}
