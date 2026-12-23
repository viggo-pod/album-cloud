import { describe, expect, it } from 'vitest';
import { getLegalDocument, type LegalEdition } from './legal-content.js';

const FORBIDDEN_V1_TOKENS = [
  'Stripe',
  '以图搜款',
  'Visual Search',
  '意向订单',
  'Order Payment',
  '单码优惠券',
  '私密报价',
  '注销站内身份',
] as const;

const FORBIDDEN_THIRD_PARTY_TOKENS = ['飞书', 'Feishu', 'Google Drive', 'gdrive'] as const;

describe('legal-content (v2 minimalist cloud album sync)', () => {
  const editions: readonly LegalEdition[] = ['cn', 'global'];
  const locales = ['zh-CN', 'en-US'] as const;
  const kinds = ['privacy', 'terms'] as const;

  it('contains zero v1 e-commerce/Stripe/social leftovers across all editions and locales', () => {
    for (const edition of editions) {
      for (const locale of locales) {
        for (const kind of kinds) {
          const doc = getLegalDocument(kind, locale, edition, {
            storeName: 'Cloud Album Demo',
            legalEntityName: 'Demo Studio Ltd.',
            contactEmail: 'privacy@example.com',
            contactAddress: '100 Cloud Ave',
          });
          const serialized = JSON.stringify(doc);
          for (const token of FORBIDDEN_V1_TOKENS) {
            expect(serialized, `${kind}/${locale}/${edition} should not contain ${token}`).not.toContain(token);
          }
          expect(serialized).not.toContain('【');
          expect(serialized).not.toContain('[Site Operator Legal Name]');
        }
      }
    }
  });

  it('lists only Cloudflare in the third-party sharing checklist (no Feishu or Google Drive)', () => {
    for (const edition of editions) {
      for (const locale of locales) {
        const doc = getLegalDocument('privacy', locale, edition, {
          storeName: 'Cloud Album Demo',
        });
        const items = doc.checklists?.thirdPartyItems ?? [];
        expect(items).toHaveLength(1);
        expect(items[0]?.recipient).toContain('Cloudflare');
        expect(items[0]?.policyUrl).toContain('cloudflare.com');

        const serialized = JSON.stringify(doc);
        for (const token of FORBIDDEN_THIRD_PARTY_TOKENS) {
          expect(serialized, `privacy/${locale}/${edition} should not mention ${token}`).not.toContain(token);
        }
      }
    }
  });

  it('interpolates custom legal entity and infrastructure provider fields cleanly', () => {
    const doc = getLegalDocument('privacy', 'zh-CN', 'cn', {
      legalEntityName: '星云影像工作室',
      contactEmail: 'legal@nebula.example',
      contactAddress: '上海市静安区示例路 88 号',
      infraProviderName: 'Cloudflare',
      storageProviderName: 'Cloudflare R2',
      infraProviderPolicyUrl: 'https://www.cloudflare.com/privacypolicy/',
    });
    expect(doc.intro).toContain('星云影像工作室');
    const contactSection = doc.sections.find((s) => s.id === 'contact');
    expect(contactSection?.paragraphs.join(' ')).toContain('legal@nebula.example');
    expect(contactSection?.paragraphs.join(' ')).toContain('上海市静安区示例路 88 号');
  });
});
