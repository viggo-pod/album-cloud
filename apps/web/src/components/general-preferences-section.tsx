import { useEffect, useState } from 'react';
import { ChevronRight, Monitor, Moon, Sun } from 'lucide-react';
import {
  resolveLocalizedText,
  resolveSharePosterTemplateId,
  resolveStoreQrTemplateId,
  type LocalizedTextMap,
} from '@album-cloud/contracts';
import { Button } from '@/components/ui/button.js';
import { showToast } from '@/components/ui/toast.js';
import {
  type ColorMode,
  LanguageSwitcher,
  defaultTheme,
  useI18n,
  usePublicSettings,
  useTheme,
} from '../design-system.js';
import {
  buildPosterTemplateLabels,
  renderSharePosterToCanvas,
  SHARE_POSTER_TEMPLATES,
} from '@/lib/styled-poster.js';
import {
  renderLiquidStoreQrDataUrl,
  resolvePreviewQrOrigin,
  resolveQrTemplateMeta,
  STORE_QR_TEMPLATES,
} from '@/lib/styled-qr.js';
import { PosterTemplatePickerDialog } from './poster-template-picker-dialog.js';
import { QrTemplatePickerDialog } from './qr-template-picker-dialog.js';
import { PushPreferences } from './push-preferences.js';

/** 用户端与商家端共用的通用偏好配置（默认关闭新品推送开关与海报文案编辑，仅注入持久化回调时开放海报文案入库）。 */
export function GeneralPreferencesSection({
  embedded = false,
  showPushPreferences = false,
  onSavePosterCopy,
  onTranslatePosterCopy,
  onRefreshPosterCopy,
}: {
  embedded?: boolean;
  showPushPreferences?: boolean;
  onSavePosterCopy?: (payload: {
    subtitle: LocalizedTextMap | null;
    footerText: LocalizedTextMap | null;
  }) => Promise<void>;
  onTranslatePosterCopy?: (payload: {
    sourceLocale: 'zh-CN' | 'en-US';
    targetLocale: 'zh-CN' | 'en-US';
    subtitle: string | null;
    footerText: string | null;
    signal?: AbortSignal;
  }) => Promise<{
    targetLocale: 'zh-CN' | 'en-US';
    subtitle: string | null;
    footerText: string | null;
  }>;
  onRefreshPosterCopy?: () => Promise<void>;
}) {
  const allowPosterCopyEdit = Boolean(onSavePosterCopy);
  const { locale, t } = useI18n();
  const {
    sharePosterSubtitle,
    sharePosterFooterText,
    ensurePublicSettings,
  } = usePublicSettings();
  const {
    theme,
    brandStoreName,
    colorMode,
    setColorMode,
    userThemeColors,
    setUserThemeColors,
    resetUserThemeColors,
    shareTemplatePrefs,
    setShareTemplatePrefs,
  } = useTheme();
  const [posterPickerOpen, setPosterPickerOpen] = useState(false);
  const [qrPickerOpen, setQrPickerOpen] = useState(false);
  const [posterRowThumbUrl, setPosterRowThumbUrl] = useState<string | null>(null);
  const [qrRowThumbUrl, setQrRowThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!allowPosterCopyEdit) {
      ensurePublicSettings({ force: true });
    }
  }, [allowPosterCopyEdit, ensurePublicSettings]);

  const activePosterTemplateId = resolveSharePosterTemplateId(
    shareTemplatePrefs.sharePosterTemplate,
  );
  const activePosterOrder =
    SHARE_POSTER_TEMPLATES.find((tpl) => tpl.id === activePosterTemplateId)?.order ?? 5;
  const activeQrTemplateId = resolveStoreQrTemplateId(
    shareTemplatePrefs.storeQrTemplate,
  );
  const activeQrMeta = resolveQrTemplateMeta(activeQrTemplateId);
  const resolvedStoreName = brandStoreName.trim() || t('store.title');

  // 为分享海报模板配置行实时渲染迷你缩略图（模板偏好读本地，文案读取数据库字段）
  useEffect(() => {
    const storeOrigin = resolvePreviewQrOrigin();
    if (!storeOrigin) return;
    let active = true;
    const canvas = document.createElement('canvas');
    void renderSharePosterToCanvas(canvas, {
      templateId: activePosterTemplateId,
      qrTemplateId: activeQrTemplateId,
      storeName: resolvedStoreName,
      subtitle: resolveLocalizedText(
        sharePosterSubtitle,
        locale,
        t('settings.sharePosterSubtitleDefault'),
      ),
      footerText: resolveLocalizedText(
        sharePosterFooterText,
        locale,
        t('settings.sharePosterFooterDefault'),
      ),
      albumTitle: resolvedStoreName,
      logoUrl: theme.logoUrl ?? null,
      qrUrl: storeOrigin,
      labels: buildPosterTemplateLabels(t),
    }).then((dataUrl) => {
      if (active && dataUrl) setPosterRowThumbUrl(dataUrl);
    });
    return () => {
      active = false;
    };
  }, [
    activePosterTemplateId,
    activeQrTemplateId,
    locale,
    resolvedStoreName,
    sharePosterFooterText,
    sharePosterSubtitle,
    t,
    theme.logoUrl,
  ]);

  // 为店铺二维码模板配置行实时渲染迷你缩略图（完全基于本地缓存状态）
  useEffect(() => {
    const storeOrigin = resolvePreviewQrOrigin();
    if (!storeOrigin) return;
    let active = true;
    void renderLiquidStoreQrDataUrl({
      templateId: activeQrTemplateId,
      url: storeOrigin,
      storeName: brandStoreName.trim(),
      fallbackStoreName: t('store.title'),
      subtitle: t(activeQrMeta.tagKey),
      logoUrl: theme.logoUrl ?? null,
    })
      .then((dataUrl) => {
        if (active && dataUrl) setQrRowThumbUrl(dataUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeQrMeta.tagKey, activeQrTemplateId, brandStoreName, t, theme.logoUrl]);

  const colorModeOptions: Array<{ mode: ColorMode; label: string; Icon: typeof Monitor }> = [
    { mode: 'light', label: t('social.colorModeLight'), Icon: Sun },
    { mode: 'dark', label: t('social.colorModeDark'), Icon: Moon },
    { mode: 'system', label: t('social.colorModeAuto'), Icon: Monitor },
  ];

  return (
    <section
      className={
        embedded
          ? 'divide-y divide-border'
          : 'divide-y divide-border border-y border-border bg-card sm:border'
      }
    >
      <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5">
        <span className="text-sm text-foreground">
          {t('social.languageRegion')}
        </span>
        <LanguageSwitcher />
      </div>
      <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5">
        <span className="text-sm text-foreground">
          {t('social.appearance')}
        </span>
        <div
          aria-label={t('social.appearanceModeAria')}
          className="inline-flex items-center rounded-[var(--ac-btn-radius)] border border-border bg-muted/50 p-0.5"
          role="group"
        >
          {colorModeOptions.map(({ mode, label, Icon }) => {
            const active = colorMode === mode;
            return (
              <button
                key={mode}
                aria-pressed={active}
                className={
                  active
                    ? 'inline-flex min-h-0 cursor-pointer items-center gap-1 rounded-[var(--ac-btn-radius)] border border-[var(--ac-btn-primary-border)] bg-primary px-2 py-1 text-xs font-medium text-primary-foreground shadow-xs transition-colors'
                    : 'inline-flex min-h-0 cursor-pointer items-center gap-1 rounded-[var(--ac-btn-radius)] border border-transparent bg-transparent px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground'
                }
                data-slot="button"
                data-state={active ? 'active' : 'inactive'}
                type="button"
                onClick={() => setColorMode(mode)}
              >
                <Icon className="size-3.5" strokeWidth={1.9} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>
      {/* 通用主题色设置：驱动全站主色/强调色/焦点环等语义 Token */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-foreground">
            <span>{t('settings.primaryColor')}</span>
            <input
              aria-label={t('settings.primaryColor')}
              className="h-8 w-10 cursor-pointer rounded-[var(--ac-panel-radius)] border border-input bg-card p-0.5"
              data-slot="input"
              type="color"
              value={userThemeColors?.primaryColor ?? defaultTheme.primaryColor ?? '#2563eb'}
              onChange={(event) =>
                setUserThemeColors({ primaryColor: event.target.value })
              }
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <span>{t('settings.accentColor')}</span>
            <input
              aria-label={t('settings.accentColor')}
              className="h-8 w-10 cursor-pointer rounded-[var(--ac-panel-radius)] border border-input bg-card p-0.5"
              data-slot="input"
              type="color"
              value={userThemeColors?.accentColor ?? defaultTheme.accentColor ?? '#0ea5e9'}
              onChange={(event) =>
                setUserThemeColors({ accentColor: event.target.value })
              }
            />
          </label>
        </div>
        {userThemeColors ? (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={resetUserThemeColors}
          >
            {t('social.resetThemeColors')}
          </Button>
        ) : null}
      </div>
      {/* 分享海报模板：样式偏好存本地，文案由商家端写入数据库、用户端只读数据库；店铺二维码模板存本地 */}
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="shrink-0 text-sm text-foreground">
          {t('settings.sharePosterTemplate')}
        </span>
        <button
          className="flex min-h-11 min-w-0 max-w-56 flex-1 cursor-pointer items-center justify-between gap-2.5 rounded-[var(--radius-md)] border border-input bg-card px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-slot="poster-picker-trigger"
          data-template-id={activePosterTemplateId}
          data-testid="settings-poster-template"
          type="button"
          onClick={() => {
            if (!allowPosterCopyEdit) {
              ensurePublicSettings({ force: true });
            } else if (onRefreshPosterCopy) {
              void onRefreshPosterCopy().catch(() => undefined);
            }
            setPosterPickerOpen(true);
          }}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="aspect-[750/1220] h-10 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted">
              {posterRowThumbUrl ? (
                <img
                  alt=""
                  className="size-full object-cover"
                  src={posterRowThumbUrl}
                />
              ) : null}
            </span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              #{activePosterOrder} / {SHARE_POSTER_TEMPLATES.length}
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
        <PosterTemplatePickerDialog
          editableCopy={allowPosterCopyEdit}
          footerText={sharePosterFooterText}
          logoUrl={theme.logoUrl ?? null}
          open={posterPickerOpen}
          qrTemplateId={activeQrTemplateId}
          storeName={resolvedStoreName}
          subtitle={sharePosterSubtitle}
          value={activePosterTemplateId}
          onTranslateCopy={onTranslatePosterCopy}
          onApply={async ({ templateId, subtitle, footerText, copyDirty }) => {
            const wroteCopyToDb = Boolean(onSavePosterCopy && copyDirty);
            if (wroteCopyToDb && onSavePosterCopy) {
              try {
                await onSavePosterCopy({ subtitle, footerText });
              } catch (error) {
                showToast(
                  error instanceof Error ? error.message : t('common.saveFailed'),
                  { variant: 'error' },
                );
                throw error;
              }
            }
            // 文案写入成功（或只切模板未改文案时跳过写入）后再提交本地模板偏好
            setShareTemplatePrefs({
              sharePosterTemplate: templateId,
            });
            if (wroteCopyToDb) {
              showToast(t('common.settingsSaved'));
            }
          }}
          onOpenChange={setPosterPickerOpen}
        />
      </div>

      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="shrink-0 text-sm text-foreground">
          {t('settings.storeQrTemplate')}
        </span>
        <button
          className="flex min-h-11 min-w-0 max-w-56 flex-1 cursor-pointer items-center justify-between gap-2.5 rounded-[var(--radius-md)] border border-input bg-card px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-slot="qr-picker-trigger"
          data-template-id={activeQrTemplateId}
          data-testid="settings-qr-template"
          type="button"
          onClick={() => setQrPickerOpen(true)}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="aspect-[640/700] h-10 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted">
              {qrRowThumbUrl ? (
                <img alt="" className="size-full object-cover" src={qrRowThumbUrl} />
              ) : null}
            </span>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              #{activeQrMeta.order} / {STORE_QR_TEMPLATES.length}
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
        <QrTemplatePickerDialog
          logoUrl={theme.logoUrl ?? null}
          open={qrPickerOpen}
          storeName={brandStoreName.trim()}
          value={activeQrTemplateId}
          onApply={(nextQrTemplateId) =>
            setShareTemplatePrefs({
              storeQrTemplate: nextQrTemplateId,
            })
          }
          onOpenChange={setQrPickerOpen}
        />
      </div>

      {/* 新品上新提醒仅向用户端开放；商家端发布商品即自动触发上新推送 */}
      {showPushPreferences ? <PushPreferences /> : null}
    </section>
  );
}
