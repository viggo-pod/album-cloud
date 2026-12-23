import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { APP_ROUTES } from '@album-cloud/contracts';
import { useTopBarHierarchy } from '@/components/mobile-top-bar.js';
import { Button } from '@/components/ui/button.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table.js';
import { useI18n, usePublicSettings } from '@/design-system.js';
import styles from '../features/public.module.css';
import {
  type LegalEdition,
  getLegalDocument,
  getLegalEditionLabels,
} from './legal-content.js';
import { LegalFilingNumbers } from './shared.js';

type LegalViewTab = 'main' | 'checklist' | 'sharing';

function resolveTabFromHash(hash: string): LegalViewTab {
  if (hash === '#checklist') return 'checklist';
  if (hash === '#sharing') return 'sharing';
  return 'main';
}

export function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  const { locale, t } = useI18n();
  const { storeName, storeSocialLinks, legalCompliance } = usePublicSettings();
  const { setHierarchy } = useTopBarHierarchy();
  const location = useLocation();
  const navigate = useNavigate();

  const effectiveStoreName = storeName.trim() || t('nav.rootDirectory');
  const pageTitle = kind === 'privacy' ? t('store.privacy') : t('store.terms');

  // 注入与「我的收藏」「浏览历史」一致的顶栏二级返回与锚定面包屑
  useEffect(() => {
    setHierarchy({
      breadcrumbs: [
        { id: 'root', label: effectiveStoreName, to: APP_ROUTES.home },
        { id: kind, label: pageTitle },
      ],
      isPageHeading: true,
    });
  }, [effectiveStoreName, kind, pageTitle, setHierarchy]);
  const [edition, setEdition] = useState<LegalEdition>(() =>
    locale === 'en-US' ? 'global' : 'cn',
  );
  const [activeTab, setActiveTab] = useState<LegalViewTab>(() =>
    kind === 'privacy' ? resolveTabFromHash(location.hash) : 'main',
  );

  // 切换界面语言时同步切换对应的默认适用版本（中文默认国内版、英文默认国际版）
  useEffect(() => {
    setEdition(locale === 'en-US' ? 'global' : 'cn');
  }, [locale]);

  // 响应 URL hash 跳转直达指定双清单页签
  useEffect(() => {
    if (kind === 'privacy') {
      setActiveTab(resolveTabFromHash(location.hash));
    } else {
      setActiveTab('main');
    }
  }, [kind, location.hash]);

  const labels = getLegalEditionLabels(locale);
  const findChannelValue = (platform: string) =>
    storeSocialLinks
      .find(
        (item) =>
          item.platform.toLowerCase() === platform.toLowerCase() &&
          Boolean(item.handleOrUrl?.trim()),
      )
      ?.handleOrUrl?.trim() || null;
  const firstConfiguredChannel =
    storeSocialLinks.find((item) => Boolean(item.handleOrUrl?.trim()))?.handleOrUrl?.trim() ||
    null;
  const emailChannel =
    findChannelValue('Email') ??
    findChannelValue('Website') ??
    findChannelValue('WhatsApp') ??
    findChannelValue('Phone') ??
    firstConfiguredChannel;
  const contactAddress =
    findChannelValue('Website') ??
    findChannelValue('WhatsApp') ??
    findChannelValue('Phone') ??
    (storeSocialLinks
      .find(
        (item) =>
          item.platform.toLowerCase() !== 'email' &&
          Boolean(item.handleOrUrl?.trim()),
      )
      ?.handleOrUrl?.trim() || null) ??
    emailChannel;
  const doc = getLegalDocument(kind, locale, edition, {
    storeName,
    legalEntityName: legalCompliance.legalEntityName,
    contactEmail: legalCompliance.legalContactEmail ?? emailChannel,
    contactAddress: legalCompliance.legalContactAddress ?? contactAddress,
    infraProviderName: legalCompliance.infraProviderName,
    storageProviderName: legalCompliance.storageProviderName,
    infraProviderPolicyUrl: legalCompliance.infraProviderPolicyUrl,
  });
  const checklists = doc.checklists;
  const currentTab: LegalViewTab = checklists ? activeTab : 'main';

  function selectTab(next: LegalViewTab) {
    setActiveTab(next);
    const nextHash = next === 'main' ? '' : `#${next}`;
    if (location.hash !== nextHash) {
      void navigate(
        { pathname: location.pathname, search: location.search, hash: nextHash },
        { replace: true },
      );
    }
  }

  return (
    <main className={`${styles.page} @container`}>
      <article
        aria-label={kind === 'privacy' ? t('store.privacy') : t('store.terms')}
        className="flex flex-col gap-5 border-y border-border bg-card p-5 text-sm leading-relaxed text-muted-foreground sm:border"
      >
        <div
          aria-label={labels.switcherLabel}
          className="flex items-center justify-between gap-2 border-b border-border pb-3"
          role="group"
        >
          <span className="text-xs font-medium text-muted-foreground">
            {labels.switcherLabel}
          </span>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              type="button"
              variant={edition === 'global' ? 'default' : 'outline'}
              onClick={() => setEdition('global')}
            >
              {labels.global}
            </Button>
            <Button
              size="sm"
              type="button"
              variant={edition === 'cn' ? 'default' : 'outline'}
              onClick={() => setEdition('cn')}
            >
              {labels.cn}
            </Button>
          </div>
        </div>

        <header className="flex flex-col gap-1.5 border-b border-border pb-4">
          <h2 className="ac-display-heading m-0 text-lg font-semibold text-foreground">
            {doc.title}
          </h2>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{doc.effectiveLabel}</span>
            <span>{doc.updatedLabel}</span>
          </div>
          <p className="m-0 pt-1 text-sm text-foreground/90">
            {doc.intro}
          </p>
        </header>

        {checklists ? (
          <div
            aria-label={doc.title}
            className="flex flex-wrap gap-2 border-b border-border pb-3"
            role="tablist"
          >
            <Button
              aria-controls="legal-panel-main"
              aria-selected={currentTab === 'main'}
              id="legal-tab-main"
              role="tab"
              size="sm"
              type="button"
              variant={currentTab === 'main' ? 'default' : 'outline'}
              onClick={() => selectTab('main')}
            >
              {checklists.mainTabLabel}
            </Button>
            <Button
              aria-controls="legal-panel-checklist"
              aria-selected={currentTab === 'checklist'}
              id="legal-tab-checklist"
              role="tab"
              size="sm"
              type="button"
              variant={currentTab === 'checklist' ? 'default' : 'outline'}
              onClick={() => selectTab('checklist')}
            >
              {checklists.collectedTabLabel}
            </Button>
            <Button
              aria-controls="legal-panel-sharing"
              aria-selected={currentTab === 'sharing'}
              id="legal-tab-sharing"
              role="tab"
              size="sm"
              type="button"
              variant={currentTab === 'sharing' ? 'default' : 'outline'}
              onClick={() => selectTab('sharing')}
            >
              {checklists.thirdPartyTabLabel}
            </Button>
          </div>
        ) : null}

        {currentTab === 'main' ? (
          <div
            aria-labelledby={checklists ? 'legal-tab-main' : undefined}
            className="flex flex-col gap-5"
            id="legal-panel-main"
            role={checklists ? 'tabpanel' : undefined}
          >
            <nav aria-label={t('nav.breadcrumb')} className="flex flex-wrap gap-2">
              {doc.sections.map((section) => (
                <a
                  className="rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground no-underline"
                  href={`#legal-${section.id}`}
                  key={section.id}
                >
                  {section.heading}
                </a>
              ))}
            </nav>

            <div className="flex flex-col gap-5">
              {doc.sections.map((section) => (
                <section
                  className="flex flex-col gap-2"
                  id={`legal-${section.id}`}
                  key={section.id}
                >
                  <h3 className="m-0 text-base font-semibold text-foreground">
                    {section.heading}
                  </h3>
                  {section.paragraphs.map((paragraph, index) => (
                    <p className="m-0" key={index}>
                      {paragraph}
                    </p>
                  ))}
                </section>
              ))}
            </div>
          </div>
        ) : null}

        {currentTab === 'checklist' && checklists ? (
          <section
            aria-labelledby="legal-tab-checklist"
            className="flex flex-col gap-3"
            id="legal-panel-checklist"
            role="tabpanel"
          >
            <h3 className="m-0 text-base font-semibold text-foreground">
              {checklists.collectedTabLabel}
            </h3>
            <p className="m-0 text-xs text-muted-foreground">
              {checklists.collectedIntro}
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{checklists.collectedColumns.scene}</TableHead>
                  <TableHead>{checklists.collectedColumns.fields}</TableHead>
                  <TableHead>{checklists.collectedColumns.sensitive}</TableHead>
                  <TableHead>{checklists.collectedColumns.purpose}</TableHead>
                  <TableHead>{checklists.collectedColumns.retention}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {checklists.collectedItems.map((item) => (
                  <TableRow key={item.scene}>
                    <TableCell className="font-medium text-foreground" primary>
                      {item.scene}
                    </TableCell>
                    <TableCell dataLabel={checklists.collectedColumns.fields}>
                      {item.fields}
                    </TableCell>
                    <TableCell dataLabel={checklists.collectedColumns.sensitive}>
                      {item.sensitive}
                    </TableCell>
                    <TableCell dataLabel={checklists.collectedColumns.purpose}>
                      {item.purpose}
                    </TableCell>
                    <TableCell dataLabel={checklists.collectedColumns.retention}>
                      {item.retention}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        ) : null}

        {currentTab === 'sharing' && checklists ? (
          <section
            aria-labelledby="legal-tab-sharing"
            className="flex flex-col gap-4"
            id="legal-panel-sharing"
            role="tabpanel"
          >
            <div className="rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 p-3.5">
              <h3 className="m-0 text-sm font-semibold text-foreground">
                {checklists.sdkDeclarationTitle}
              </h3>
              <p className="mt-1.5 mb-0 text-xs leading-relaxed text-foreground/90">
                {checklists.sdkDeclarationBody}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <h3 className="m-0 text-base font-semibold text-foreground">
                {checklists.thirdPartyTabLabel}
              </h3>
              <p className="m-0 text-xs text-muted-foreground">
                {checklists.thirdPartyIntro}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{checklists.thirdPartyColumns.recipient}</TableHead>
                    <TableHead>{checklists.thirdPartyColumns.purpose}</TableHead>
                    <TableHead>{checklists.thirdPartyColumns.fields}</TableHead>
                    <TableHead>{checklists.thirdPartyColumns.method}</TableHead>
                    <TableHead>{checklists.thirdPartyColumns.policyUrl}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {checklists.thirdPartyItems.map((item) => (
                    <TableRow key={item.recipient}>
                      <TableCell className="font-medium text-foreground" primary>
                        {item.recipient}
                      </TableCell>
                      <TableCell dataLabel={checklists.thirdPartyColumns.purpose}>
                        {item.purpose}
                      </TableCell>
                      <TableCell dataLabel={checklists.thirdPartyColumns.fields}>
                        {item.fields}
                      </TableCell>
                      <TableCell dataLabel={checklists.thirdPartyColumns.method}>
                        {item.method}
                      </TableCell>
                      <TableCell dataLabel={checklists.thirdPartyColumns.policyUrl}>
                        {item.policyUrl}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        ) : null}

        {legalCompliance.icpFilingNumber || legalCompliance.policeFilingNumber ? (
          <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
            <LegalFilingNumbers
              icpFilingNumber={legalCompliance.icpFilingNumber}
              policeFilingNumber={legalCompliance.policeFilingNumber}
            />
          </footer>
        ) : null}
      </article>
    </main>
  );
}
export default LegalPage;
