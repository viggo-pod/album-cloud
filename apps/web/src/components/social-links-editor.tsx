import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  SOCIAL_PLATFORMS,
  type SocialLinkItem,
  type SocialPlatform,
} from '@album-cloud/contracts';
import { Button } from './ui/button.js';
import { Input } from './ui/input.js';
import { Select } from './ui/select.js';
import { useI18n } from '../design-system.js';
import { i18n } from '../i18n/index.js';
import {
  isExecutableEnterKey,
  validateSocialHandleCandidate,
} from '../lib/input-helpers.js';

/** 格式化社媒平台展示名称：按当前语言查询字典，无译名平台自动回显原名。 */
export function formatSocialPlatformLabel(
  platform: string,
  locale: string,
): string {
  return i18n.getFixedT(locale)(`social.platform.${platform}`, {
    defaultValue: platform,
  });
}

export interface SocialLinksEditorProps {
  value: SocialLinkItem[];
  onChange: (next: SocialLinkItem[]) => void;
  title?: string;
  embedded?: boolean;
}

/** 双端共用的「社媒名片」渠道配置编辑器（覆盖国内外主流社交与办公渠道）。 */
export function SocialLinksEditor({
  value,
  onChange,
  title,
  embedded = false,
}: SocialLinksEditorProps) {
  const { locale, t } = useI18n();
  const [platform, setPlatform] = useState<SocialPlatform>(SOCIAL_PLATFORMS[0]);
  const [handleOrUrl, setHandleOrUrl] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const errorId = useId();

  function handleAdd() {
    const checked = validateSocialHandleCandidate(handleOrUrl);
    if (!checked.valid) {
      if (checked.reason === 'invalid') {
        setErrorText(t('social.invalidHandle'));
      }
      return;
    }
    setErrorText(null);
    setHandleOrUrl('');
    onChange([...value, { platform, handleOrUrl: checked.value }]);
  }

  const heading = title ?? t('social.socialAccounts');

  const content = (
    <div className={embedded ? 'flex flex-col gap-2.5' : 'flex flex-col gap-3 p-4'}>
      <h2
        className={
          embedded
            ? 'm-0 text-xs font-medium text-muted-foreground'
            : 'm-0 text-xs font-medium text-muted-foreground'
        }
      >
        {heading}
      </h2>
      {value.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-border border border-border p-0">
          {value.map((item, idx) => (
            <li
              key={`${item.platform}-${item.handleOrUrl}-${idx}`}
              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <span className="min-w-0 truncate text-foreground">
                <span className="font-medium">
                  {formatSocialPlatformLabel(item.platform, locale)}
                </span>{' '}
                · {item.handleOrUrl}
              </span>
              <Button
                aria-label={t('social.removeSocialLink')}
                className="size-7 min-h-0 shrink-0"
                size="icon"
                type="button"
                variant="ghost"
                onClick={() => onChange(value.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid grid-cols-[7.5rem_1fr] gap-2 @xl:flex @xl:flex-row">
        <Select
          aria-label={heading}
          className="min-w-0 @xl:w-36"
          data-testid="social-platform-select"
          value={platform}
          onChange={(e) => setPlatform(e.target.value as SocialPlatform)}
        >
          {SOCIAL_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {formatSocialPlatformLabel(p, locale)}
            </option>
          ))}
        </Select>
        <Input
          aria-describedby={errorText ? errorId : undefined}
          aria-invalid={errorText ? true : undefined}
          aria-label={t('social.handleAriaLabel')}
          autoCapitalize="none"
          autoCorrect="off"
          className="min-w-0 flex-1"
          data-testid="social-handle-input"
          maxLength={200}
          placeholder={t('social.handlePlaceholder')}
          spellCheck={false}
          value={handleOrUrl}
          onChange={(e) => {
            setHandleOrUrl(e.target.value);
            if (errorText) setErrorText(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // 嵌入式编辑器常位于外层店铺设置表单内，拦截回车防止误触保存整页设置
            e.preventDefault();
            e.stopPropagation();
            if (isExecutableEnterKey(e)) {
              handleAdd();
            }
          }}
        />
        <Button
          className="col-span-2 shrink-0 @xl:col-span-1"
          data-testid="social-add-btn"
          type="button"
          onClick={handleAdd}
        >
          <Plus className="size-4" />
          {t('social.addBtn')}
        </Button>
      </div>
      {errorText ? (
        <p className="m-0 text-xs text-destructive" id={errorId} role="alert">
          {errorText}
        </p>
      ) : null}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <section className="divide-y divide-border border-y border-border bg-card sm:border">
      {content}
    </section>
  );
}
