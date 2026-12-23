import type { SocialLinkItem, WatermarkConfig } from '@album-cloud/contracts';
import { MobileAppShell } from '@/components/mobile-app-shell.js';
import {
  type EditableLegalComplianceSettings,
  sanitizePublicUrl,
} from '@/design-system.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { readRoleItem, writeRoleItem } from '@/lib/role-storage.js';

// 商家设备凭证键名（经 role-storage 拼接为 ac:admin:device-id）
export const DEVICE_ID_STORAGE_NAME = 'device-id';

export function isDeviceId(value: string | null): value is string {
  return (
    value !== null &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function createDeviceId(): string | undefined {
  if (typeof crypto === 'undefined' || !crypto.randomUUID) return undefined;
  return crypto.randomUUID();
}

export async function getDeviceId(
  options: { persist?: boolean } = {},
): Promise<string | undefined> {
  const { persist = true } = options;
  if (typeof window !== 'undefined') {
    const stored = readRoleItem(DEVICE_ID_STORAGE_NAME, { role: 'admin' });
    if (isDeviceId(stored)) return stored;
    const deviceId = createDeviceId();
    // 未勾选“记住设备”时仅在内存生成本次登录临时 ID，避免先落盘再删除产生冗余设备记录
    if (deviceId && persist) {
      writeRoleItem(DEVICE_ID_STORAGE_NAME, deviceId, { role: 'admin' });
    }
    return deviceId;
  }
  return createDeviceId();
}

export async function persistDeviceId(deviceId: string): Promise<void> {
  writeRoleItem(DEVICE_ID_STORAGE_NAME, deviceId, { role: 'admin' });
}

export interface StoreSettings extends Partial<EditableLegalComplianceSettings> {
  storeName?: string;
  logoUrl?: string | null;
  storeDescription?: string | null;
  contactPhone?: string | null;
  contactQrMediaId?: string | null;
  watermarkConfig?: WatermarkConfig;
  defaultCurrency?: string | null;
  socialLinks?: SocialLinkItem[];
  commentAutoPublish?: boolean;
  uploadMaxBytes?: number;
  locale?: 'zh-CN' | 'en-US';
  timeZone?: string;
  feishuWebhookConfigured?: boolean;
  gdriveBackupConfigured?: boolean;
  featureFlags?: {
    downloads?: boolean;
  };
}

/** 将规范化的公开媒体路径映射为商家端鉴权预览地址，确保未绑定相册前也能实时显示缩略图与二维码图标。 */
export function resolveAdminLogoPreviewUrl(
  rawUrl: string | null | undefined,
): string | null {
  const safe = sanitizePublicUrl(rawUrl);
  if (!safe) return null;
  const match = safe.match(
    /^\/media\/([A-Za-z0-9_-]+)\/(thumbnail|medium|original)$/,
  );
  if (match?.[1] && match?.[2]) {
    return adminApiGateway.paths.mediaPreview(
      match[1],
      match[2] as 'thumbnail' | 'medium' | 'original',
    );
  }
  return safe;
}

export interface AdminRecycleBinItem {
  id: string;
  organizationId: string;
  resourceType: 'album' | 'folder' | 'product' | 'media' | 'lead';
  daysRemaining?: number;
  resourceId: string;
  status: 'trashed' | 'restored' | 'purged';
  deletedAt: string;
  purgeAt: string;
  deletedBy?: string | null;
  deletedByName?: string | null;
  displayName: string;
  source: string;
  sourceDetail?: string | null;
  recoverable?: boolean;
  unrecoverableReason?: string | null;
  coverMediaId?: string | null;
  details?: {
    originalStatus?: string | null;
    slug?: string | null;
    itemCount?: number | null;
    priceAmount?: number | null;
    currency?: string | null;
    kind?: string | null;
    byteSize?: number | null;
    folderName?: string | null;
    targetType?: string | null;
    targetId?: string | null;
    targetTitle?: string | null;
  };
  originalState: Record<string, unknown>;
}

export function AdminLayout() {
  return <MobileAppShell mode="admin" />;
}
