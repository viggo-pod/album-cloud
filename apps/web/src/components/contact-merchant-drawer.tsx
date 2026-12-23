import { useState } from 'react';
import { Copy, ExternalLink, QrCode } from 'lucide-react';
import {
  SOCIAL_PLATFORMS,
  resolveSocialContactAction,
  type SocialLinkItem,
} from '@album-cloud/contracts';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import { ImageLightbox } from '@/components/ui/image-lightbox.js';
import { showToast } from '@/components/ui/toast.js';
import { sanitizePublicUrl, useI18n } from '@/design-system.js';
import { copyShareText } from '@/lib/file-sharing.js';

export interface ContactMerchantDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeName?: string;
  logoUrl?: string | null;
  bio?: string | null;
  contactQrUrl?: string | null;
  socialLinks: readonly SocialLinkItem[];
}

const COMPLIANT_PLATFORM_SET = new Set<string>(SOCIAL_PLATFORMS);

/** 过滤仅允许合规平台列表中的联系渠道，确保零违规通道渲染。 */
export function filterCompliantSocialLinks(
  links: readonly SocialLinkItem[],
): SocialLinkItem[] {
  return links.filter(
    (item) =>
      COMPLIANT_PLATFORM_SET.has(String(item.platform)) &&
      resolveSocialContactAction(item) !== null,
  );
}

/**
 * 共享「联系商家」底部抽屉（F2-008 / F2-011 / F2-013）：
 * 展示商家头像、名称、简介、联系二维码（可点击放大）与全部合规社媒联系渠道（外链跳转或一键复制）。
 */
export function ContactMerchantDrawer({
  open,
  onOpenChange,
  storeName,
  logoUrl,
  bio,
  contactQrUrl,
  socialLinks,
}: ContactMerchantDrawerProps) {
  const { t } = useI18n();
  const [qrZoomOpen, setQrZoomOpen] = useState(false);

  const safeLogo = sanitizePublicUrl(logoUrl) ?? null;
  const safeQr = sanitizePublicUrl(contactQrUrl) ?? null;
  const compliantLinks = filterCompliantSocialLinks(socialLinks);
  const displayName = storeName?.trim() || t('store.title');

  async function handleCopyValue(value: string) {
    const ok = await copyShareText(value);
    if (ok) {
      showToast(t('cloud.contactCopied', { value }));
    } else {
      showToast(t('common.actionFailed'), { variant: 'error' });
    }
  }

  return (
    <>
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          aria-label={t('cloud.contactDrawerTitle')}
          data-testid="contact-merchant-drawer"
        >
          <DrawerHeader>
            <DrawerTitle>{t('cloud.contactDrawerTitle')}</DrawerTitle>
            <DrawerDescription>{t('cloud.contactDrawerDesc')}</DrawerDescription>
          </DrawerHeader>

          <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-[var(--ac-edge-inset)] pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-3 rounded-lg border border-border bg-secondary/50 p-3">
              {safeLogo ? (
                <img
                  alt={displayName}
                  className="size-11 shrink-0 rounded-full border border-border object-cover"
                  src={safeLogo}
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="grid size-11 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
                >
                  {displayName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-sm font-semibold text-foreground">
                  {displayName}
                </p>
                {bio?.trim() ? (
                  <p className="m-0 mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                    {bio.trim()}
                  </p>
                ) : null}
              </div>
              {safeQr ? (
                <button
                  aria-label={t('cloud.contactQrLabel')}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground"
                  data-slot="contact-qr-trigger"
                  data-testid="contact-merchant-qr-btn"
                  type="button"
                  onClick={() => setQrZoomOpen(true)}
                >
                  <QrCode aria-hidden="true" className="size-4 text-primary" />
                  <span>{t('cloud.shareQrTitle')}</span>
                </button>
              ) : null}
            </div>

            {compliantLinks.length === 0 ? (
              <p
                className="py-6 text-center text-sm text-muted-foreground"
                data-testid="contact-merchant-empty"
              >
                {t('cloud.contactEmpty')}
              </p>
            ) : (
              <ul
                className="m-0 flex list-none flex-col gap-2 p-0"
                data-testid="contact-merchant-links"
              >
                {compliantLinks.map((item, idx) => {
                  const action = resolveSocialContactAction(item);
                  if (!action) return null;
                  const platformLabel = t(`social.platform.${item.platform}`);
                  return (
                    <li
                      key={`${item.platform}-${item.handleOrUrl}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-muted-foreground">
                          {platformLabel}
                        </div>
                        <div className="truncate text-sm font-medium text-foreground">
                          {item.handleOrUrl}
                        </div>
                      </div>

                      {action.mode === 'url' ? (
                        <a
                          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] px-3 text-xs font-medium text-foreground no-underline"
                          href={action.url}
                          rel="noopener noreferrer"
                          target={action.url.startsWith('http') ? '_blank' : undefined}
                        >
                          <ExternalLink aria-hidden="true" className="size-3.5" />
                          <span>{t('cloud.contactOpen')}</span>
                        </a>
                      ) : (
                        <button
                          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] px-3 text-xs font-medium text-foreground"
                          data-slot="contact-copy-btn"
                          type="button"
                          onClick={() => void handleCopyValue(action.copyValue)}
                        >
                          <Copy aria-hidden="true" className="size-3.5" />
                          <span>{t('cloud.contactCopy')}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DrawerContent>
      </Drawer>

      {safeQr ? (
        <ImageLightbox
          alt={t('cloud.contactQrLabel')}
          open={qrZoomOpen}
          src={safeQr}
          onOpenChange={setQrZoomOpen}
        />
      ) : null}
    </>
  );
}
