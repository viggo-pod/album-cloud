import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  APP_ROUTES,
  DEFAULT_SUBSCRIPTION_SETTINGS,
  DEFAULT_WATERMARK_CONFIG,
  resolveStoreQrTemplateId,
  WATERMARK_POSITIONS,
  type SocialLinkItem,
  type SubscriptionSettings,
  type WatermarkConfig,
  type WatermarkPosition,
} from '@album-cloud/contracts';
import {
  BellRing,
  ChevronRight,
  Cloud,
  Images,
  MessageSquare,
  QrCode,
  Scale,
  Send,
  Stamp,
  Trash2,
  Webhook,
  UserPen,
} from 'lucide-react';
import { MediaLibraryPickerDialog } from '../components/MediaLibraryPickerDialog.js';
import { GeneralPreferencesSection } from '@/components/general-preferences-section.js';
import { MobileInlineLoading } from '@/components/mobile-inline-loading.js';
import { SocialLinksEditor } from '@/components/social-links-editor.js';
import { Badge } from '@/components/ui/badge.js';
import { Button } from '@/components/ui/button.js';
import { Input } from '@/components/ui/input.js';
import { Select } from '@/components/ui/select.js';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { Switch } from '@/components/ui/switch.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { showToast } from '@/components/ui/toast.js';
import {
  defaultTheme,
  sanitizePublicUrl,
  STORE_SETTINGS_CHANGED_EVENT,
  useI18n,
  useTheme,
} from '@/design-system.js';
import {
  adminApiGateway,
  formatByteSize,
  type AdminStorageUsageDto,
  type AdminSubscriptionSettingsResponse,
} from '@/lib/admin-api-gateway.js';
import { copyShareText } from '@/lib/file-sharing.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import {
  renderLiquidStoreQrDataUrl,
  resolveQrTemplateMeta,
} from '@/lib/styled-qr.js';
import { resolveAdminLogoPreviewUrl, type StoreSettings } from './shared.js';
import styles from './AdminMePage.module.css';

interface AdminMePayload {
  id: string;
  email?: string;
  organizationId?: string | null;
  organizationName?: string | null;
  role?: string;
}

type ActiveMeDrawer =
  | null
  | 'profile'
  | 'templates'
  | 'subscriptions'
  | 'channels'
  | 'watermark'
  | 'legal'
  | 'feishu'
  | 'backup'
  | 'storeQr';

const DEBOUNCE_MINUTE_OPTIONS = [2, 5, 10, 15, 30] as const;

const WATERMARK_POSITION_KEYS: Record<WatermarkPosition, string> = {
  'top-left': 'admin.me.wmPos.top-left',
  'top-center': 'admin.me.wmPos.top-center',
  'top-right': 'admin.me.wmPos.top-right',
  'center-left': 'admin.me.wmPos.center-left',
  center: 'admin.me.wmPos.center',
  'center-right': 'admin.me.wmPos.center-right',
  'bottom-left': 'admin.me.wmPos.bottom-left',
  'bottom-center': 'admin.me.wmPos.bottom-center',
  'bottom-right': 'admin.me.wmPos.bottom-right',
};

const WATERMARK_FLEX_ALIGN: Record<
  WatermarkPosition,
  { alignItems: string; justifyContent: string }
> = {
  'top-left': { alignItems: 'flex-start', justifyContent: 'flex-start' },
  'top-center': { alignItems: 'flex-start', justifyContent: 'center' },
  'top-right': { alignItems: 'flex-start', justifyContent: 'flex-end' },
  'center-left': { alignItems: 'center', justifyContent: 'flex-start' },
  center: { alignItems: 'center', justifyContent: 'center' },
  'center-right': { alignItems: 'center', justifyContent: 'flex-end' },
  'bottom-left': { alignItems: 'flex-end', justifyContent: 'flex-start' },
  'bottom-center': { alignItems: 'flex-end', justifyContent: 'center' },
  'bottom-right': { alignItems: 'flex-end', justifyContent: 'flex-end' },
};

/** 计算存储已用百分比（0~100）。 */
export function computeStoragePercent(
  usedBytes: number,
  quotaBytes: number,
): number {
  if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) return 0;
  const safeUsed = Math.max(0, Number.isFinite(usedBytes) ? usedBytes : 0);
  return Math.min(100, Math.round((safeUsed / quotaBytes) * 100));
}

/** 格式化商家短 ID，用于「我的」页顶部展示。 */
export function formatShortMerchantId(rawId: string | null | undefined): string {
  const clean = (rawId ?? '').trim();
  if (!clean) return '—';
  return clean.replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** 归一化文字水印草稿，确保边界值合法。 */
export function normalizeWatermarkDraft(
  raw: Partial<WatermarkConfig> | undefined,
): WatermarkConfig {
  const pos = raw?.position;
  const validPos: WatermarkPosition =
    pos && (WATERMARK_POSITIONS as readonly string[]).includes(pos)
      ? pos
      : DEFAULT_WATERMARK_CONFIG.position;
  const opacity =
    typeof raw?.opacity === 'number' && Number.isFinite(raw.opacity)
      ? Math.min(1, Math.max(0.05, Number(raw.opacity.toFixed(2))))
      : DEFAULT_WATERMARK_CONFIG.opacity;
  const fontSize =
    typeof raw?.fontSize === 'number' && Number.isFinite(raw.fontSize)
      ? Math.min(96, Math.max(10, Math.round(raw.fontSize)))
      : DEFAULT_WATERMARK_CONFIG.fontSize;
  return {
    text: (raw?.text ?? '').trim().slice(0, 80),
    position: validPos,
    opacity,
    fontSize,
  };
}

/**
 * 商家端「我的」页（V2-S4-03）：
 * 顶部商家信息与存储容量条（无 VIP 营销卡片）、严格仅有「所有照片」与「回收站」两项快捷入口、
 * 以及海报/二维码模板、订阅提醒、联系渠道、我的水印、修改资料入口（仅保留合规资料与业务设置）。
 */
export function AdminMePage() {
  const { t } = useI18n();
  const { setBrandStoreName, setTheme, shareTemplatePrefs } = useTheme();
  const [storeQrUrl, setStoreQrUrl] = useState<string | null>(null);
  const [storeQrCopied, setStoreQrCopied] = useState(false);
  const [storeQrLightboxOpen, setStoreQrLightboxOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<AdminMePayload | null>(null);
  const [settings, setSettings] = useState<StoreSettings>({});
  const [storage, setStorage] = useState<AdminStorageUsageDto | null>(null);
  const [subData, setSubData] =
    useState<AdminSubscriptionSettingsResponse | null>(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const [activeDrawer, setActiveDrawer] = useState<ActiveMeDrawer>(null);

  useEffect(() => {
    if (activeDrawer !== 'storeQr' || typeof window === 'undefined') return;
    let active = true;
    const templateId = resolveStoreQrTemplateId(
      shareTemplatePrefs.storeQrTemplate,
    );
    const meta = resolveQrTemplateMeta(templateId);
    void renderLiquidStoreQrDataUrl({
      templateId,
      url: window.location.origin,
      storeName: (settings.storeName || '').trim(),
      fallbackStoreName: t('store.title'),
      subtitle: t(meta.tagKey),
      logoUrl: resolveAdminLogoPreviewUrl(settings.logoUrl),
    })
      .then((dataUrl) => {
        if (active) setStoreQrUrl(dataUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    activeDrawer,
    settings.logoUrl,
    settings.storeName,
    shareTemplatePrefs.storeQrTemplate,
    t,
  ]);
  const [saving, setSaving] = useState(false);

  // 修改资料草稿
  const [profileName, setProfileName] = useState('');
  const [profileLogoUrl, setProfileLogoUrl] = useState<string | null>(null);
  const [profilePhone, setProfilePhone] = useState('');
  const [profileQrMediaId, setProfileQrMediaId] = useState<string | null>(null);
  const [profileBio, setProfileBio] = useState('');
  const [profileMediaPickerTarget, setProfileMediaPickerTarget] = useState<
    'logo' | 'qr' | null
  >(null);

  // 订阅提醒草稿
  const [subDraft, setSubDraft] = useState<SubscriptionSettings>(
    DEFAULT_SUBSCRIPTION_SETTINGS,
  );
  const [notifying, setNotifying] = useState(false);
  const [testingFeishu, setTestingFeishu] = useState(false);
  const [backingUpGdrive, setBackingUpGdrive] = useState(false);

  // 联系渠道草稿
  const [channelsDraft, setChannelsDraft] = useState<SocialLinkItem[]>([]);

  // 水印草稿
  const [watermarkDraft, setWatermarkDraft] = useState<WatermarkConfig>(
    DEFAULT_WATERMARK_CONFIG,
  );

  // 法律合规与备案草稿
  const [legalDraft, setLegalDraft] = useState({
    legalEntityName: '',
    legalContactEmail: '',
    legalContactAddress: '',
    infraProviderName: '',
    infraProviderPolicyUrl: '',
    icpFilingNumber: '',
    policeFilingNumber: '',
  });

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    try {
      const [meRes, settingsRes, storageRes, subsRes] = await Promise.all([
        adminApiGateway.getMe<AdminMePayload>({ signal }).catch(() => null),
        adminApiGateway.getSettings<StoreSettings>({ signal }).catch(() => ({})),
        adminApiGateway.getStorageUsage({ signal }).catch(() => null),
        adminApiGateway.getSubscriptionSettings({ signal }).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setMe(meRes);
      setSettings(settingsRes ?? {});
      setStorage(storageRes);
      setSubData(subsRes);
      if (subsRes?.settings) {
        setSubDraft(subsRes.settings);
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const displayName = useMemo(() => {
    return (
      settings.storeName?.trim() ||
      me?.organizationName?.trim() ||
      t('store.title')
    );
  }, [me?.organizationName, settings.storeName, t]);

  const avatarPreviewUrl = useMemo(
    () => resolveAdminLogoPreviewUrl(settings.logoUrl),
    [settings.logoUrl],
  );

  const storagePercent = useMemo(() => {
    if (!storage) return 0;
    return computeStoragePercent(
      storage.usage.usedBytes + storage.usage.reservedBytes,
      storage.entitlement.storageQuotaBytes,
    );
  }, [storage]);

  const pendingCampaign = useMemo(
    () =>
      subData?.campaigns.find((item) => item.status === 'pending_window') ??
      null,
    [subData],
  );

  function openProfileDrawer() {
    setProfileName(settings.storeName ?? me?.organizationName ?? '');
    setProfileLogoUrl(settings.logoUrl ?? null);
    setProfilePhone(settings.contactPhone ?? '');
    setProfileQrMediaId(settings.contactQrMediaId ?? null);
    setProfileBio(settings.storeDescription ?? '');
    setActiveDrawer('profile');
  }

  function openChannelsDrawer() {
    setChannelsDraft(settings.socialLinks ?? []);
    setActiveDrawer('channels');
  }

  const requestedDrawer = searchParams.get('drawer');
  useEffect(() => {
    if (requestedDrawer !== 'watermark' || loading) return;
    setWatermarkDraft(normalizeWatermarkDraft(settings.watermarkConfig));
    setActiveDrawer('watermark');
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('drawer');
    setSearchParams(nextParams, { replace: true });
  }, [loading, requestedDrawer, searchParams, setSearchParams, settings.watermarkConfig]);

  function openWatermarkDrawer() {
    setWatermarkDraft(normalizeWatermarkDraft(settings.watermarkConfig));
    setActiveDrawer('watermark');
  }

  function openLegalDrawer() {
    setLegalDraft({
      legalEntityName: settings.legalEntityName ?? '',
      legalContactEmail: settings.legalContactEmail ?? '',
      legalContactAddress: settings.legalContactAddress ?? '',
      infraProviderName: settings.infraProviderName ?? '',
      infraProviderPolicyUrl: settings.infraProviderPolicyUrl ?? '',
      icpFilingNumber: settings.icpFilingNumber ?? '',
      policeFilingNumber: settings.policeFilingNumber ?? '',
    });
    setActiveDrawer('legal');
  }

  async function handleTriggerGdriveBackup() {
    if (!settings.gdriveBackupConfigured || backingUpGdrive) return;
    setBackingUpGdrive(true);
    try {
      const res = await adminApiGateway.triggerGdriveBackupSnapshot();
      showToast(
        t('admin.me.cloudBackupSuccess', {
          fileName: res.fileName,
          albums: res.albumCount,
          media: res.mediaCount,
        }),
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.me.cloudBackupFailed'),
        { variant: 'error' },
      );
    } finally {
      setBackingUpGdrive(false);
    }
  }

  async function handleTestFeishuWebhook() {
    if (!settings.feishuWebhookConfigured || testingFeishu) return;
    setTestingFeishu(true);
    try {
      await adminApiGateway.testFeishuWebhook();
      showToast(t('admin.me.feishuTestSuccess'));
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('admin.me.feishuTestFailed'),
        { variant: 'error' },
      );
    } finally {
      setTestingFeishu(false);
    }
  }

  async function handleSaveLegal() {
    setSaving(true);
    try {
      const payload = {
        legalEntityName: legalDraft.legalEntityName.trim() || null,
        legalContactEmail: legalDraft.legalContactEmail.trim() || null,
        legalContactAddress: legalDraft.legalContactAddress.trim() || null,
        infraProviderName: legalDraft.infraProviderName.trim() || null,
        infraProviderPolicyUrl: legalDraft.infraProviderPolicyUrl.trim() || null,
        icpFilingNumber: legalDraft.icpFilingNumber.trim() || null,
        policeFilingNumber: legalDraft.policeFilingNumber.trim() || null,
      };
      await adminApiGateway.saveSettings<StoreSettings>(payload);
      setSettings((prev) => ({ ...prev, ...payload }));
      window.dispatchEvent(new CustomEvent(STORE_SETTINGS_CHANGED_EVENT));
      showToast(t('admin.me.legalSaved'));
      setActiveDrawer(null);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  function openSubscriptionsDrawer() {
    setSubDraft(subData?.settings ?? DEFAULT_SUBSCRIPTION_SETTINGS);
    setActiveDrawer('subscriptions');
  }

  async function handleSaveProfile() {
    const cleanName = profileName.trim();
    if (!cleanName) {
      showToast(t('admin.me.storeNameRequired'), { variant: 'error' });
      return;
    }
    setSaving(true);
    try {
      const payload: Partial<StoreSettings> = {
        storeName: cleanName,
        logoUrl: profileLogoUrl?.trim() || null,
        contactPhone: profilePhone.trim() || null,
        contactQrMediaId: profileQrMediaId || null,
        storeDescription: profileBio.trim() || null,
      };
      await adminApiGateway.saveSettings<StoreSettings>(payload);
      setSettings((prev) => ({ ...prev, ...payload }));
      setBrandStoreName(cleanName);
      setTheme({
        primaryColor: defaultTheme.primaryColor,
        accentColor: defaultTheme.accentColor,
        logoUrl: sanitizePublicUrl(payload.logoUrl) ?? null,
      });
      publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
      window.dispatchEvent(new Event(STORE_SETTINGS_CHANGED_EVENT));
      showToast(t('admin.me.profileSaved'));
      setActiveDrawer(null);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveChannels() {
    setSaving(true);
    try {
      await adminApiGateway.saveSettings<StoreSettings>({
        socialLinks: channelsDraft,
      });
      setSettings((prev) => ({ ...prev, socialLinks: channelsDraft }));
      publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
      window.dispatchEvent(new Event(STORE_SETTINGS_CHANGED_EVENT));
      showToast(t('admin.me.channelsSaved'));
      setActiveDrawer(null);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveWatermark() {
    setSaving(true);
    try {
      const normalized = normalizeWatermarkDraft(watermarkDraft);
      await adminApiGateway.saveSettings<StoreSettings>({
        watermarkConfig: normalized,
      });
      setSettings((prev) => ({ ...prev, watermarkConfig: normalized }));
      showToast(t('admin.me.watermarkSaved'));
      setActiveDrawer(null);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveSubscriptions() {
    setSaving(true);
    try {
      const saved = await adminApiGateway.updateSubscriptionSettings(subDraft);
      setSubData((prev) =>
        prev ? { ...prev, settings: saved.settings } : prev,
      );
      showToast(t('admin.me.subscriptionsSaved'));
      setActiveDrawer(null);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleTriggerNotifyNow() {
    if (!pendingCampaign || notifying) return;
    setNotifying(true);
    try {
      await adminApiGateway.triggerSubscriptionNotify(pendingCampaign.id);
      showToast(t('admin.me.notifyTriggered'));
      const refreshed = await adminApiGateway
        .getSubscriptionSettings()
        .catch(() => null);
      if (refreshed) setSubData(refreshed);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setNotifying(false);
    }
  }

  if (loading) {
    return <MobileInlineLoading label={t('common.loading')} variant="dashboard" />;
  }

  const wmAlign = WATERMARK_FLEX_ALIGN[watermarkDraft.position];
  const watermarkStatusText = settings.watermarkConfig?.text?.trim()
    ? settings.watermarkConfig.text.trim()
    : t('admin.me.watermarkOff');
  const legalStatusText =
    settings.icpFilingNumber?.trim() ||
    settings.legalEntityName?.trim() ||
    settings.legalContactEmail?.trim()
      ? t('admin.me.legalConfigured')
      : t('admin.me.legalUnconfigured');
  const subscriptionStatusText = (subData?.settings.enabled ?? true)
    ? t('admin.me.subscriptionOn', {
        minutes: subData?.settings.debounceMinutes ?? 10,
      })
    : t('admin.me.subscriptionOff');

  return (
    <section className={styles.page} data-testid="admin-me-page">
      {/* 顶部商家信息与存储容量卡片（无 VIP 营销卡片） */}
      <div className={styles.profileCard} data-testid="admin-me-profile-card">
        <div className={styles.profileRow}>
          <div className={styles.profileIdentity}>
            <div className={styles.avatarBox}>
              {avatarPreviewUrl ? (
                <img
                  alt={displayName}
                  className={styles.avatarImg}
                  src={avatarPreviewUrl}
                />
              ) : (
                <span>{displayName.slice(0, 1).toUpperCase()}</span>
              )}
            </div>
            <div className={styles.identityMeta}>
              <h1 className={styles.storeName}>{displayName}</h1>
              <p className={styles.merchantId}>
                ID: {formatShortMerchantId(me?.organizationId ?? me?.id)}
              </p>
            </div>
          </div>

          <Button
            data-testid="admin-me-edit-profile-btn"
            size="sm"
            type="button"
            variant="outline"
            onClick={openProfileDrawer}
          >
            <UserPen aria-hidden="true" className="size-3.5" />
            <span>{t('admin.me.editProfile')}</span>
          </Button>
        </div>

        <div className={styles.storageBox} data-testid="admin-me-storage-bar">
          <div className={styles.storageHeader}>
            <span className={styles.storageLabel}>
              {t('admin.me.storageTitle')}
            </span>
            <span className={styles.storageValue}>
              {storage
                ? t('admin.me.storageUsedOfQuota', {
                    used: formatByteSize(
                      storage.usage.usedBytes + storage.usage.reservedBytes,
                    ),
                    quota: formatByteSize(storage.entitlement.storageQuotaBytes),
                    percent: storagePercent,
                  })
                : '—'}
            </span>
          </div>
          <div
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={storagePercent}
            className={styles.storageTrack}
            role="progressbar"
          >
            <div
              className={`${styles.storageFill} ${
                storage?.warning || storage?.overQuota
                  ? styles.storageFillWarn
                  : ''
              }`}
              style={{ width: `${storagePercent}%` }}
            />
          </div>
        </div>
      </div>

      {/* 快捷入口：严格仅有「所有照片」与「回收站」两项 */}
      <div className={styles.quickGrid} data-testid="admin-me-quick-grid">
        <Link
          className={styles.quickTile}
          data-testid="admin-me-quick-all-photos"
          to={APP_ROUTES.adminMedia}
        >
          <span className={styles.quickIconWrap}>
            <Images aria-hidden="true" className="size-5" />
          </span>
          <span className={styles.quickText}>
            <span className={styles.quickTitle}>
              {t('admin.me.allPhotos')}
            </span>
            <span className={styles.quickSub}>
              {t('admin.me.allPhotosCount', {
                count: storage?.usage.mediaCount ?? 0,
              })}
            </span>
          </span>
        </Link>

        <Link
          className={styles.quickTile}
          data-testid="admin-me-quick-recycle-bin"
          to={APP_ROUTES.adminRecycleBin}
        >
          <span className={styles.quickIconWrap}>
            <Trash2 aria-hidden="true" className="size-5" />
          </span>
          <span className={styles.quickText}>
            <span className={styles.quickTitle}>
              {t('admin.me.recycleBin')}
            </span>
            <span className={styles.quickSub}>
              {t('admin.me.recycleBinSub')}
            </span>
          </span>
        </Link>
      </div>

      {/* 管理设置列表（仅保留核心管理配置项） */}
      <div className={styles.menuCard} data-testid="admin-me-settings-list">
        <button
          className={styles.menuRow}
          data-testid="admin-me-row-templates"
          type="button"
          onClick={() => setActiveDrawer('templates')}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <QrCode aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.posterAndQrTemplates')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-subscriptions"
          type="button"
          onClick={openSubscriptionsDrawer}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <BellRing aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.subscriptionAlerts')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span>{subscriptionStatusText}</span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-channels"
          type="button"
          onClick={openChannelsDrawer}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <MessageSquare aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.contactChannels')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span>
              {t('admin.me.channelsCount', {
                count: settings.socialLinks?.length ?? 0,
              })}
            </span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-watermark"
          type="button"
          onClick={openWatermarkDrawer}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <Stamp aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.myWatermark')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span className="max-w-[7rem] truncate">{watermarkStatusText}</span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-store-qr"
          type="button"
          onClick={() => setActiveDrawer('storeQr')}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <QrCode aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowCopy}>
              <span className={styles.menuRowTitle}>
                {t('admin.me.storeQrTitle')}
              </span>
              <span className={styles.menuRowSubtitle}>
                {t('admin.me.storeQrSubtitle')}
              </span>
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-feishu"
          type="button"
          onClick={() => setActiveDrawer('feishu')}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <Webhook aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.feishuWebhook')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span>
              {settings.feishuWebhookConfigured
                ? t('admin.me.feishuConfigured')
                : t('admin.me.feishuUnconfigured')}
            </span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-backup"
          type="button"
          onClick={() => setActiveDrawer('backup')}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <Cloud aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.cloudBackup')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span>
              {settings.gdriveBackupConfigured
                ? t('admin.me.cloudBackupConfigured')
                : t('admin.me.cloudBackupUnconfigured')}
            </span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>

        <button
          className={styles.menuRow}
          data-testid="admin-me-row-legal"
          type="button"
          onClick={openLegalDrawer}
        >
          <span className={styles.menuRowLeft}>
            <span className={styles.menuRowIcon}>
              <Scale aria-hidden="true" className="size-4" />
            </span>
            <span className={styles.menuRowLabel}>
              {t('admin.me.legalCompliance')}
            </span>
          </span>
          <span className={styles.menuRowRight}>
            <span>{legalStatusText}</span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </button>
      </div>

      {/* 抽屉 1：修改资料（头像/店铺名/手机号/联系二维码/简介） */}
      <Drawer
        open={activeDrawer === 'profile'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          className="px-4 pb-5"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.editProfile')}</DrawerTitle>
            <DrawerDescription>{t('admin.me.editProfileDesc')}</DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>{t('admin.me.avatarLabel')}</span>
              <div className={styles.uploadPreviewRow}>
                <div className={styles.avatarBox}>
                  {resolveAdminLogoPreviewUrl(profileLogoUrl) ? (
                    <img
                      alt={profileName || displayName}
                      className={styles.avatarImg}
                      src={resolveAdminLogoPreviewUrl(profileLogoUrl) ?? ''}
                    />
                  ) : (
                    <span>{(profileName || displayName).slice(0, 1).toUpperCase()}</span>
                  )}
                </div>
                <Button
                  data-testid="me-pick-logo-btn"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => setProfileMediaPickerTarget('logo')}
                >
                  <Images aria-hidden="true" className="size-3.5" />
                  <span>{t('admin.albumDetail.actionPickMedia')}</span>
                </Button>
              </div>
            </div>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.storeNameLabel')}
              </span>
              <Input
                maxLength={120}
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
              />
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('admin.me.phoneLabel')}</span>
              <Input
                maxLength={40}
                placeholder={t('admin.me.phonePlaceholder')}
                value={profilePhone}
                onChange={(e) => setProfilePhone(e.target.value)}
              />
            </label>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.contactQrLabel')}
              </span>
              <div className={styles.uploadPreviewRow}>
                <div className={styles.qrPreviewBox}>
                  {profileQrMediaId ? (
                    <img
                      alt={t('admin.me.contactQrLabel')}
                      className={styles.avatarImg}
                      src={adminApiGateway.paths.mediaPreview(
                        profileQrMediaId,
                        'thumbnail',
                      )}
                    />
                  ) : (
                    <QrCode aria-hidden="true" className="size-6 opacity-50" />
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    data-testid="me-pick-qr-btn"
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => setProfileMediaPickerTarget('qr')}
                  >
                    <Images aria-hidden="true" className="size-3.5" />
                    <span>{t('admin.albumDetail.actionPickMedia')}</span>
                  </Button>
                  {profileQrMediaId ? (
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => setProfileQrMediaId(null)}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('admin.me.bioLabel')}</span>
              <textarea
                className={styles.textarea}
                maxLength={500}
                placeholder={t('admin.me.bioPlaceholder')}
                value={profileBio}
                onChange={(e) => setProfileBio(e.target.value)}
              />
            </label>

            <Button
              disabled={saving}
              type="button"
              onClick={() => void handleSaveProfile()}
            >
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </div>
          <MediaLibraryPickerDialog
            imagesOnly
            open={profileMediaPickerTarget !== null}
            onConfirm={(picked) => {
              const first = picked[0];
              if (first?.id) {
                if (profileMediaPickerTarget === 'logo') {
                  setProfileLogoUrl(`/media/${first.id}/medium`);
                } else if (profileMediaPickerTarget === 'qr') {
                  setProfileQrMediaId(first.id);
                }
              }
              setProfileMediaPickerTarget(null);
            }}
            onOpenChange={(open) => {
              if (!open) setProfileMediaPickerTarget(null);
            }}
          />
        </DrawerContent>
      </Drawer>

      {/* 抽屉 2：海报与二维码模板（复用既有 GeneralPreferencesSection） */}
      <Drawer
        open={activeDrawer === 'templates'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          className="px-4 pb-5"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.posterAndQrTemplates')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.posterAndQrTemplatesDesc')}
            </DrawerDescription>
          </DrawerHeader>
          <div className={styles.drawerBody}>
            <GeneralPreferencesSection
              embedded
              onSavePosterCopy={async (payload) => {
                await adminApiGateway.saveSettings({
                  sharePosterSubtitle: payload.subtitle,
                  sharePosterFooterText: payload.footerText,
                });
                publicApiGateway.invalidateCache(
                  publicApiGateway.paths.public.settings,
                );
                window.dispatchEvent(new Event(STORE_SETTINGS_CHANGED_EVENT));
              }}
              onTranslatePosterCopy={(payload) =>
                adminApiGateway.translatePosterCopy({
                  sourceLocale: payload.sourceLocale,
                  targetLocale: payload.targetLocale,
                  subtitle: payload.subtitle,
                  footerText: payload.footerText,
                })
              }
            />
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 3：订阅提醒（Web Push 上新提醒配置与手动发送） */}
      <Drawer
        open={activeDrawer === 'subscriptions'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          className="px-4 pb-5"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.subscriptionAlerts')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.subscriptionAlertsDesc')}
            </DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            <div className={styles.statStrip}>
              <div className={styles.statItem}>
                <span className={styles.statValue}>
                  {subData?.subscriberStats.optedInVisitors ?? 0}
                </span>
                <span className={styles.statLabel}>
                  {t('admin.me.optedInVisitors')}
                </span>
              </div>
              <div className={styles.statItem}>
                <span className={styles.statValue}>
                  {subData?.subscriberStats.activeDevices ?? 0}
                </span>
                <span className={styles.statLabel}>
                  {t('admin.me.activeDevices')}
                </span>
              </div>
            </div>

            <div className={styles.switchRow}>
              <div className={styles.switchInfo}>
                <label
                  className={styles.switchTitle}
                  htmlFor="admin-subscription-alerts-switch"
                >
                  {t('admin.me.subscriptionEnableLabel')}
                </label>
                <span className={styles.switchDesc}>
                  {t('admin.me.subscriptionEnableDesc')}
                </span>
              </div>
              <Switch
                aria-label={t('admin.me.subscriptionEnableLabel')}
                checked={subDraft.enabled}
                disabled={saving}
                id="admin-subscription-alerts-switch"
                onCheckedChange={(checked) =>
                  setSubDraft((prev) => ({ ...prev, enabled: checked }))
                }
              />
            </div>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.debounceMinutesLabel')}
              </span>
              <Select
                value={String(subDraft.debounceMinutes)}
                onChange={(e) =>
                  setSubDraft((prev) => ({
                    ...prev,
                    debounceMinutes: Number(e.target.value) || 10,
                  }))
                }
              >
                {DEBOUNCE_MINUTE_OPTIONS.map((mins) => (
                  <option key={mins} value={mins}>
                    {t('admin.me.debounceMinutesOption', { minutes: mins })}
                  </option>
                ))}
              </Select>
            </label>

            <div className="flex flex-col gap-2">
              <Button
                disabled={saving}
                type="button"
                onClick={() => void handleSaveSubscriptions()}
              >
                {saving ? t('common.saving') : t('common.save')}
              </Button>

              {pendingCampaign ? (
                <Button
                  disabled={notifying}
                  type="button"
                  variant="outline"
                  onClick={() => void handleTriggerNotifyNow()}
                >
                  <Send aria-hidden="true" className="size-3.5" />
                  <span>{t('admin.me.triggerNotifyNow')}</span>
                </Button>
              ) : null}
            </div>

            {subData && subData.campaigns.length > 0 ? (
              <div className={styles.field}>
                <span className={styles.fieldLabel}>
                  {t('admin.me.recentCampaigns')}
                </span>
                <ul className={styles.campaignList}>
                  {subData.campaigns.slice(0, 5).map((item) => (
                    <li className={styles.campaignItem} key={item.id}>
                      <Badge variant="outline">{item.status}</Badge>
                      <span className="text-muted-foreground">
                        {t('admin.me.campaignMetrics', {
                          sent: item.sentCount ?? 0,
                          failed: item.failedCount ?? 0,
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 4：联系渠道设置（仅合规渠道） */}
      <Drawer
        open={activeDrawer === 'channels'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          className="px-4 pb-5"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.contactChannels')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.contactChannelsDesc')}
            </DrawerDescription>
          </DrawerHeader>
          <div className={styles.drawerBody}>
            <SocialLinksEditor
              embedded
              value={channelsDraft}
              onChange={setChannelsDraft}
            />
            <Button
              disabled={saving}
              type="button"
              onClick={() => void handleSaveChannels()}
            >
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 5：我的水印 */}
      <Drawer
        open={activeDrawer === 'watermark'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          className="px-4 pb-5"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.myWatermark')}</DrawerTitle>
            <DrawerDescription>{t('admin.me.watermarkDesc')}</DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            <div
              className={styles.watermarkPreviewStage}
              style={{
                alignItems: wmAlign.alignItems,
                justifyContent: wmAlign.justifyContent,
              }}
            >
              <span
                className={styles.watermarkPreviewText}
                style={{
                  opacity: watermarkDraft.opacity,
                  fontSize: `${Math.min(36, Math.max(12, Math.round(watermarkDraft.fontSize * 0.65)))}px`,
                }}
              >
                {watermarkDraft.text.trim() || t('admin.me.watermarkPlaceholder')}
              </span>
            </div>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.watermarkTextLabel')}
              </span>
              <Input
                maxLength={80}
                placeholder={t('admin.me.watermarkPlaceholder')}
                value={watermarkDraft.text}
                onChange={(e) =>
                  setWatermarkDraft((prev) => ({
                    ...prev,
                    text: e.target.value,
                  }))
                }
              />
            </label>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.watermarkPositionLabel')}
              </span>
              <div className={styles.positionGrid}>
                {WATERMARK_POSITIONS.map((pos) => (
                  <button
                    key={pos}
                    className={`${styles.positionBtn} ${
                      watermarkDraft.position === pos
                        ? styles.positionBtnActive
                        : ''
                    }`}
                    type="button"
                    onClick={() =>
                      setWatermarkDraft((prev) => ({ ...prev, position: pos }))
                    }
                  >
                    {t(WATERMARK_POSITION_KEYS[pos])}
                  </button>
                ))}
              </div>
            </div>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.watermarkOpacityLabel', {
                  percent: Math.round(watermarkDraft.opacity * 100),
                })}
              </span>
              <input
                max={100}
                min={5}
                step={5}
                type="range"
                value={Math.round(watermarkDraft.opacity * 100)}
                onChange={(e) =>
                  setWatermarkDraft((prev) => ({
                    ...prev,
                    opacity: Number(e.target.value) / 100,
                  }))
                }
              />
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>
                {t('admin.me.watermarkFontSizeLabel', {
                  size: watermarkDraft.fontSize,
                })}
              </span>
              <input
                max={96}
                min={10}
                step={2}
                type="range"
                value={watermarkDraft.fontSize}
                onChange={(e) =>
                  setWatermarkDraft((prev) => ({
                    ...prev,
                    fontSize: Number(e.target.value),
                  }))
                }
              />
            </label>

            <Button
              disabled={saving}
              type="button"
              onClick={() => void handleSaveWatermark()}
            >
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 5b：飞书机器人 Webhook 通知 */}
      <Drawer
        open={activeDrawer === 'feishu'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          aria-label={t('admin.me.feishuWebhook')}
          className="px-4 pb-5"
          data-testid="admin-me-feishu-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.feishuWebhook')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.feishuWebhookDesc')}
            </DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border bg-muted/30 px-3 py-2.5 text-sm">
              <span className="font-medium text-foreground">
                {t('admin.me.feishuWebhook')}
              </span>
              <Badge
                variant={
                  settings.feishuWebhookConfigured ? 'default' : 'secondary'
                }
              >
                {settings.feishuWebhookConfigured
                  ? t('admin.me.feishuConfigured')
                  : t('admin.me.feishuUnconfigured')}
              </Badge>
            </div>

            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              {t('admin.me.feishuSupportedEvents')}
            </p>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              {t('admin.me.feishuEnvHint')}
            </p>

            <Button
              data-testid="admin-me-feishu-test-btn"
              disabled={!settings.feishuWebhookConfigured || testingFeishu}
              type="button"
              onClick={() => void handleTestFeishuWebhook()}
            >
              <Send aria-hidden="true" className="mr-1.5 size-4" />
              {testingFeishu
                ? t('admin.me.feishuTestSending')
                : t('admin.me.feishuTestBtn')}
            </Button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 5c：云端备份（Cloudflare R2 + Google Drive） */}
      <Drawer
        open={activeDrawer === 'backup'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          aria-label={t('admin.me.cloudBackup')}
          className="px-4 pb-5"
          data-testid="admin-me-backup-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.cloudBackup')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.cloudBackupDesc')}
            </DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border bg-muted/30 px-3 py-2.5 text-sm">
              <span className="font-medium text-foreground">
                Google Drive
              </span>
              <Badge
                variant={
                  settings.gdriveBackupConfigured ? 'default' : 'secondary'
                }
              >
                {settings.gdriveBackupConfigured
                  ? t('admin.me.cloudBackupConfigured')
                  : t('admin.me.cloudBackupUnconfigured')}
              </Badge>
            </div>

            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              {t('admin.me.cloudBackupEnvHint')}
            </p>

            <Button
              data-testid="admin-me-backup-trigger-btn"
              disabled={!settings.gdriveBackupConfigured || backingUpGdrive}
              type="button"
              onClick={() => void handleTriggerGdriveBackup()}
            >
              <Cloud aria-hidden="true" className="mr-1.5 size-4" />
              {backingUpGdrive
                ? t('admin.me.cloudBackupTriggering')
                : t('admin.me.cloudBackupTriggerBtn')}
            </Button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 6：法律合规与备案信息 */}
      <Drawer
        open={activeDrawer === 'legal'}
        onOpenChange={(open) => {
          if (!open) setActiveDrawer(null);
        }}
      >
        <DrawerContent
          aria-label={t('admin.me.legalCompliance')}
          className="px-4 pb-5"
          data-testid="admin-me-legal-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.legalCompliance')}</DrawerTitle>
            <DrawerDescription>
              {t('admin.me.legalComplianceDesc')}
            </DrawerDescription>
          </DrawerHeader>

          <div className={styles.drawerBody}>
            {(
              [
                {
                  key: 'legalEntityName',
                  maxLength: 160,
                  type: 'text',
                  labelKey: 'admin.me.legalEntityName',
                  placeholderKey: 'admin.me.legalEntityNamePlaceholder',
                },
                {
                  key: 'legalContactEmail',
                  maxLength: 160,
                  type: 'email',
                  labelKey: 'admin.me.legalContactEmail',
                  placeholderKey: 'admin.me.legalContactEmailPlaceholder',
                },
                {
                  key: 'legalContactAddress',
                  maxLength: 240,
                  type: 'text',
                  labelKey: 'admin.me.legalContactAddress',
                  placeholderKey: 'admin.me.legalContactAddressPlaceholder',
                },
                {
                  key: 'infraProviderName',
                  maxLength: 160,
                  type: 'text',
                  labelKey: 'admin.me.infraProviderName',
                  placeholderKey: 'admin.me.infraProviderNamePlaceholder',
                },
                {
                  key: 'infraProviderPolicyUrl',
                  maxLength: 2000,
                  type: 'url',
                  labelKey: 'admin.me.infraProviderPolicyUrl',
                  placeholderKey: 'admin.me.infraProviderPolicyUrlPlaceholder',
                },
                {
                  key: 'icpFilingNumber',
                  maxLength: 120,
                  type: 'text',
                  labelKey: 'admin.me.icpFilingNumber',
                  placeholderKey: 'admin.me.icpFilingNumberPlaceholder',
                },
                {
                  key: 'policeFilingNumber',
                  maxLength: 120,
                  type: 'text',
                  labelKey: 'admin.me.policeFilingNumber',
                  placeholderKey: 'admin.me.policeFilingNumberPlaceholder',
                },
              ] as const
            ).map((field) => (
              <label key={field.key} className={styles.field}>
                <span className={styles.fieldLabel}>{t(field.labelKey)}</span>
                <Input
                  maxLength={field.maxLength}
                  placeholder={t(field.placeholderKey)}
                  type={field.type}
                  value={legalDraft[field.key]}
                  onChange={(e) =>
                    setLegalDraft((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                />
              </label>
            ))}

            <Button
              disabled={saving}
              type="button"
              onClick={() => void handleSaveLegal()}
            >
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </DrawerContent>
      </Drawer>

      {/* 抽屉 5d：相册二维码与访问链接（极简公开入口，零邀请字样） */}
      <Drawer
        open={activeDrawer === 'storeQr'}
        onOpenChange={(open) => !open && setActiveDrawer(null)}
      >
        <DrawerContent
          className="max-h-[85dvh] px-4 pb-5"
          data-testid="admin-me-store-qr-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{t('admin.me.storeQrTitle')}</DrawerTitle>
            <DrawerDescription>{t('admin.me.storeQrDesc')}</DrawerDescription>
          </DrawerHeader>
          <div className={styles.drawerBody}>
            {storeQrUrl ? (
              <div className="flex justify-center">
                <button
                  aria-label={t('settings.storeQrAlt')}
                  className="cursor-zoom-in overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-[var(--ac-qr-surface)] p-0"
                  data-testid="admin-store-qr-preview"
                  type="button"
                  onClick={() => setStoreQrLightboxOpen(true)}
                >
                  <img
                    alt={t('settings.storeQrAlt')}
                    className="aspect-[600/650] w-48 max-w-full object-contain"
                    src={storeQrUrl}
                  />
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                data-testid="admin-store-link-copy-btn"
                size="sm"
                type="button"
                variant="outline"
                onClick={() => {
                  const origin =
                    typeof window !== 'undefined' ? window.location.origin : '';
                  if (!origin) return;
                  void copyShareText(origin).then((ok) => {
                    setStoreQrCopied(ok);
                    if (ok) {
                      showToast(t('settings.storeLinkCopied'));
                    }
                  });
                }}
              >
                {storeQrCopied
                  ? t('settings.storeLinkCopied')
                  : t('settings.copyStoreLink')}
              </Button>
              {storeQrUrl ? (
                <Button asChild size="sm" variant="default">
                  <a
                    data-testid="admin-store-qr-download-link"
                    download="store-qr.png"
                    href={storeQrUrl}
                  >
                    {t('settings.downloadQrPng')}
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      <ImageLightbox
        alt={t('settings.storeQrAlt')}
        open={storeQrLightboxOpen}
        src={storeQrUrl}
        testId="admin-store-qr-lightbox"
        title={t('admin.me.storeQrTitle')}
        onOpenChange={setStoreQrLightboxOpen}
      />
    </section>
  );
}

export default AdminMePage;
