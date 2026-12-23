import { Search } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';

import { useI18n } from '../design-system.js';
import { isExecutableEnterKey } from '../lib/input-helpers.js';
import { Button } from './ui/button.js';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** 必填搜索回调，确保内嵌搜索按钮与回车提交始终有响应 */
  onSearch: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  name?: string;
  asForm?: boolean;
  formAction?: string;
  formMethod?: string;
  inputDataSlot?: string;
  trailing?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** 统一搜索输入框公共组件：内嵌右侧搜索图标按钮，支持表单回车与按钮点击统一触发搜索。 */
export function SearchInput({
  value,
  onChange,
  onSearch,
  placeholder,
  ariaLabel,
  name,
  asForm = false,
  formAction,
  formMethod,
  inputDataSlot = 'search-input',
  trailing,
  disabled = false,
  className = '',
}: SearchInputProps) {
  const { t } = useI18n();
  const resolvedLabel = ariaLabel ?? placeholder ?? t('common.searchAction');

  function triggerSearch() {
    if (disabled) return;
    onSearch?.(value);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    triggerSearch();
  }

  const containerClass = [
    'flex items-center gap-1 rounded-[var(--ac-btn-radius)] border border-border bg-card p-0.5 transition-all focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <input
        aria-label={resolvedLabel}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        className="min-w-[5rem] flex-1 border-0 bg-transparent px-2 py-0.5 text-xs text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
        data-slot={inputDataSlot}
        disabled={disabled}
        name={name}
        placeholder={placeholder}
        spellCheck={false}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          if (!asForm) {
            event.preventDefault();
          }
          if (!isExecutableEnterKey(event)) {
            if (asForm) event.preventDefault();
            return;
          }
          if (!asForm) {
            triggerSearch();
          }
        }}
      />
      <Button
        aria-label={t('common.searchAction')}
        className="size-6.5 shrink-0"
        data-slot="search-submit"
        disabled={disabled}
        size="icon"
        type={asForm && formAction ? 'submit' : 'button'}
        onClick={asForm && formAction ? undefined : triggerSearch}
      >
        <Search aria-hidden="true" className="size-3" />
      </Button>
      {trailing}
    </>
  );

  if (asForm) {
    return (
      <form
        action={formAction}
        className={containerClass}
        method={formMethod}
        role="search"
        onSubmit={handleSubmit}
      >
        {content}
      </form>
    );
  }

  return (
    <div className={containerClass} role="search">
      {content}
    </div>
  );
}
