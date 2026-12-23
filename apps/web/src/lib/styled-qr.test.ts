import { describe, expect, it, vi } from 'vitest';

import { i18n } from '../i18n/index.js';
import {
  formatByteSize,
  resolveUploadLimitForFile,
} from './admin-api-gateway.js';
import {
  computeCenterLogoBudgetRatio,
  createQrBooleanMatrix,
  drawLiquidQrMatrix,
  isFinderPatternCell,
  resolveQrTemplateMeta,
  STORE_QR_TEMPLATES,
} from './styled-qr.js';
import {
  buildPosterTemplateLabels,
  DEFAULT_SHARE_POSTER_TEMPLATE,
  resolveSharePosterTemplateId,
  SHARE_POSTER_TEMPLATE_IDS,
  SHARE_POSTER_TEMPLATES,
  renderSharePosterToCanvas,
} from './styled-poster.js';

function createMockCanvas2dContext() {
  const noop = vi.fn();
  const drawnTexts: string[] = [];
  const gradient = { addColorStop: noop };
  const ctx = {
    drawnTexts,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    arcTo: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: vi.fn((text: string) => {
      drawnTexts.push(String(text));
    }),
    measureText: vi.fn((text: string) => ({
      width: Array.from(String(text)).reduce(
        (acc, ch) => acc + (/[\u4e00-\u9fff]/.test(ch) ? 20 : 11),
        0,
      ),
    })),
    drawImage: noop,
    setLineDash: noop,
    createLinearGradient: vi.fn(() => gradient),
  };
  return ctx;
}

describe('styled-qr (scheme 7 liquid_fluid)', () => {
  it('generates ECC-H matrix with valid finder patterns and keeps center logo below 10% budget', () => {
    const matrix = createQrBooleanMatrix('https://example.com/to?code=Ab9xK2');
    const size = matrix.length;
    expect(size).toBeGreaterThanOrEqual(25);
    expect(isFinderPatternCell(0, 0, size)).toBe(true);
    expect(isFinderPatternCell(size - 1, 0, size)).toBe(true);
    expect(isFinderPatternCell(0, size - 1, size)).toBe(true);
    expect(computeCenterLogoBudgetRatio(size, true)).toBeLessThan(0.1);
    expect(() => createQrBooleanMatrix('')).toThrow('QR target URL is required');
  });

  it('draws liquid matrix onto mock 2d context without throwing', () => {
    const ctx = createMockCanvas2dContext();
    expect(() =>
      drawLiquidQrMatrix(
        ctx as unknown as CanvasRenderingContext2D,
        'https://example.com',
        { x: 0, y: 0, size: 220 },
        { storeName: 'North Coast Studio' },
      ),
    ).not.toThrow();
    expect(ctx.createLinearGradient).toHaveBeenCalled();
  });
});

describe('styled-poster (12 templates, default template 5)', () => {
  it('defaults to poster_dark_luxury (template 5) and resolves unknown values safely', () => {
    expect(DEFAULT_SHARE_POSTER_TEMPLATE).toBe('poster_dark_luxury');
    expect(SHARE_POSTER_TEMPLATES).toHaveLength(12);
    expect(resolveSharePosterTemplateId('unknown_tpl')).toBe('poster_dark_luxury');
    expect(resolveSharePosterTemplateId('poster_ticket_pass')).toBe('poster_ticket_pass');
  });

  it('renders subtitle, multi-line footerText, and localized labels across all 12 templates in zh-CN and en-US', async () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      await i18n.changeLanguage(locale);
      const labels = buildPosterTemplateLabels((k) => i18n.t(k));
      const subtitle =
        locale === 'zh-CN' ? '严选好物限时推荐' : 'Curated seasonal picks';
      const footerLine1 =
        locale === 'zh-CN' ? '精选好物推荐！' : 'Curated store picks!';
      const footerLine2 =
        locale === 'zh-CN' ? '长按识别二维码查看' : 'Scan QR code to view';

      for (const templateId of SHARE_POSTER_TEMPLATE_IDS) {
        const ctx = createMockCanvas2dContext();
        const fakeCanvas = {
          width: 0,
          height: 0,
          getContext: vi.fn(() => ctx),
          toDataURL: vi.fn(() => 'data:image/png;base64,MOCK'),
        } as unknown as HTMLCanvasElement;

        const dataUrl = await renderSharePosterToCanvas(fakeCanvas, {
          templateId,
          qrTemplateId: 'qr_dark_luxury',
          storeName: 'North Coast Studio',
          subtitle,
          footerText: `${footerLine1}\n${footerLine2}`,
          albumTitle: 'Autumn Knitwear',
          qrUrl: 'https://example.com/to?code=Ab9xK2',
          labels,
        });
        expect(dataUrl).toBe('data:image/png;base64,MOCK');
        expect(fakeCanvas.width).toBe(750);
        expect(fakeCanvas.height).toBe(1220);

        const joined = ctx.drawnTexts.join(' | ');
        expect(joined, `${locale}/${templateId} should render albumTitle`).toContain('Autumn Knitwear');
        expect(joined, `${locale}/${templateId} should render subtitle`).toContain(subtitle);
        expect(joined, `${locale}/${templateId} should render footer line 1`).toContain(footerLine1);
        expect(joined, `${locale}/${templateId} should render footer line 2`).toContain(footerLine2);
      }
    }
  });

  it('localizes QR and share poster template tags across zh-CN and en-US', async () => {
    expect(STORE_QR_TEMPLATES).toHaveLength(12);
    expect(resolveQrTemplateMeta('qr_dark_luxury').order).toBe(6);

    await i18n.changeLanguage('zh-CN');
    const zhLabels = buildPosterTemplateLabels((k) => i18n.t(k));
    const zhQrTag = i18n.t(resolveQrTemplateMeta('qr_dark_luxury').tagKey);
    expect(zhLabels.ticketAccess).toBe('VIP 专属入场券');
    expect(zhLabels.luxuryEyebrow).toBe('私享臻选画册');
    expect(zhQrTag).toBe('黑金尊享');

    await i18n.changeLanguage('en-US');
    const enLabels = buildPosterTemplateLabels((k) => i18n.t(k));
    const enQrTag = i18n.t(resolveQrTemplateMeta('qr_dark_luxury').tagKey);
    expect(enLabels.ticketAccess).toBe('VIP ACCESS PASS');
    expect(enLabels.luxuryEyebrow).toBe('PRIVATE CURATED SHOWROOM');
    expect(enQrTag).toBe('Black-Gold VIP');

    const limits = {
      maxImageBytes: 5 * 1024 * 1024,
      maxVideoBytes: 20 * 1024 * 1024,
      maxUploadBytes: 20 * 1024 * 1024,
    };
    expect(formatByteSize(limits.maxImageBytes)).toBe('5.0 MB');
    expect(resolveUploadLimitForFile({ type: 'image/png' }, limits)).toBe(limits.maxImageBytes);
    expect(resolveUploadLimitForFile({ type: 'video/mp4' }, limits)).toBe(limits.maxVideoBytes);
  });
});
