import {
  DEFAULT_SHARE_POSTER_TEMPLATE,
  resolveSharePosterTemplateId,
  SHARE_POSTER_TEMPLATE_IDS,
  type SharePosterTemplateId,
} from '@album-cloud/contracts';

import { i18n } from '../i18n/index.js';
import {
  drawCircularStoreBadge,
  drawRoundedRectPath,
  drawTemplateQrMatrix,
  loadCorsSafeImage,
  type RectRadii,
} from './styled-qr.js';

export {
  DEFAULT_SHARE_POSTER_TEMPLATE,
  resolveSharePosterTemplateId,
  SHARE_POSTER_TEMPLATE_IDS,
  type SharePosterTemplateId,
};

export interface SharePosterTemplateMeta {
  id: SharePosterTemplateId;
  order: number;
  labelKey: string;
}

export const SHARE_POSTER_TEMPLATES: readonly SharePosterTemplateMeta[] = [
  { id: 'poster_classic_card', order: 1, labelKey: 'settings.posterTemplate.poster_classic_card' },
  { id: 'poster_fullbleed_hero', order: 2, labelKey: 'settings.posterTemplate.poster_fullbleed_hero' },
  { id: 'poster_xiaohongshu_note', order: 3, labelKey: 'settings.posterTemplate.poster_xiaohongshu_note' },
  { id: 'poster_polaroid_retro', order: 4, labelKey: 'settings.posterTemplate.poster_polaroid_retro' },
  { id: 'poster_dark_luxury', order: 5, labelKey: 'settings.posterTemplate.poster_dark_luxury' },
  { id: 'poster_magazine_vogue', order: 6, labelKey: 'settings.posterTemplate.poster_magazine_vogue' },
  { id: 'poster_taobao_promo', order: 7, labelKey: 'settings.posterTemplate.poster_taobao_promo' },
  { id: 'poster_apple_gallery', order: 8, labelKey: 'settings.posterTemplate.poster_apple_gallery' },
  { id: 'poster_aurora_glass', order: 9, labelKey: 'settings.posterTemplate.poster_aurora_glass' },
  { id: 'poster_split_bauhaus', order: 10, labelKey: 'settings.posterTemplate.poster_split_bauhaus' },
  { id: 'poster_botanical_cream', order: 11, labelKey: 'settings.posterTemplate.poster_botanical_cream' },
  { id: 'poster_ticket_pass', order: 12, labelKey: 'settings.posterTemplate.poster_ticket_pass' },
];

export interface SharePosterLabels {
  luxuryEyebrow: string;
  officialPass: string;
  promoBanner: string;
  promoCta: string;
  noteBadge: string;
  noteTags: string;
  noteCta: string;
  scanPrompt: string;
  digitalShowroom: string;
  magazineFooter: string;
  ticketAccess: string;
  fallbackCollection?: string;
  fallbackFooter?: string;
  fallbackInitial?: string;
}

export interface RenderSharePosterOptions {
  templateId?: string | null;
  qrTemplateId?: string | null;
  storeName: string;
  subtitle: string;
  footerText: string;
  albumTitle: string;
  coverUrl?: string | null;
  logoUrl?: string | null;
  qrUrl: string;
  labels: SharePosterLabels;
}

/** 按当前界面语言构造分享海报模板内嵌标签集合，确保切换模板或语言时同步生效。 */
export function buildPosterTemplateLabels(t: (key: string) => string): SharePosterLabels {
  return {
    luxuryEyebrow: t('admin.shareDialog.posterLabel.luxuryEyebrow'),
    officialPass: t('admin.shareDialog.posterLabel.officialPass'),
    promoBanner: t('admin.shareDialog.posterLabel.promoBanner'),
    promoCta: t('admin.shareDialog.posterLabel.promoCta'),
    noteBadge: t('admin.shareDialog.posterLabel.noteBadge'),
    noteTags: t('admin.shareDialog.posterLabel.noteTags'),
    noteCta: t('admin.shareDialog.posterLabel.noteCta'),
    scanPrompt: t('admin.shareDialog.posterLabel.scanPrompt'),
    digitalShowroom: t('admin.shareDialog.posterLabel.digitalShowroom'),
    magazineFooter: t('admin.shareDialog.posterLabel.magazineFooter'),
    ticketAccess: t('admin.shareDialog.posterLabel.ticketAccess'),
    fallbackCollection: t('admin.shareDialog.posterLabel.fallbackCollection'),
    fallbackFooter: t('admin.shareDialog.posterLabel.fallbackFooter'),
    fallbackInitial: t('admin.shareDialog.posterLabel.fallbackInitial'),
  };
}

interface ResolvedAssets {
  logoImg: HTMLImageElement | null;
  coverImg: HTMLImageElement | null;
}

interface ResolvedLabels {
  fallbackCollection: string;
  fallbackFooter: string;
  fallbackInitial: string;
}

const POSTER_W = 750;
const POSTER_H = 1220;

function resolveFallbackLabels(labels: SharePosterLabels): ResolvedLabels {
  return {
    fallbackCollection:
      labels.fallbackCollection?.trim() ||
      i18n.t('admin.shareDialog.posterLabel.fallbackCollection'),
    fallbackFooter:
      labels.fallbackFooter?.trim() ||
      i18n.t('admin.shareDialog.posterLabel.fallbackFooter'),
    fallbackInitial:
      labels.fallbackInitial?.trim() ||
      i18n.t('admin.shareDialog.posterLabel.fallbackInitial'),
  };
}

function measureTextWidth(ctx: CanvasRenderingContext2D, text: string): number {
  if (typeof ctx.measureText === 'function') {
    const measured = ctx.measureText(text)?.width;
    if (typeof measured === 'number' && Number.isFinite(measured)) {
      return measured;
    }
  }
  return text.length * 14;
}

/** 将文本按换行符与目标宽度切分为最多 maxLines 行（超出以省略号截断），兼顾中英文混排。 */
export function wrapPosterText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const paragraphs = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (paragraphs.length === 0 || maxLines <= 0) return [];

  const lines: string[] = [];
  let truncated = false;

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const paragraph = paragraphs[pIdx]!;
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }

    let current = '';
    const tokens = paragraph.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[^\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+|\s+/g) ?? [paragraph];

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const token = tokens[tIdx]!;
      const nextCandidate = current + token;
      if (!current.trim() && !token.trim()) continue;

      if (measureTextWidth(ctx, nextCandidate.trimEnd()) <= maxWidth) {
        current = nextCandidate;
        continue;
      }

      if (current.trim()) {
        lines.push(current.trimEnd());
        if (lines.length >= maxLines) {
          truncated = true;
          current = '';
          break;
        }
        current = token.trimStart();
      } else {
        // 单个超长词无法整词放入时退化为逐字符切分
        for (const ch of token) {
          const piece = current + ch;
          if (measureTextWidth(ctx, piece) <= maxWidth || !current) {
            current = piece;
          } else {
            lines.push(current);
            if (lines.length >= maxLines) {
              truncated = true;
              current = '';
              break;
            }
            current = ch;
          }
        }
      }
      if (lines.length >= maxLines) {
        truncated = true;
        break;
      }
    }

    if (current.trim() && lines.length < maxLines) {
      lines.push(current.trimEnd());
    } else if (current.trim()) {
      truncated = true;
    }
    if (truncated) break;
  }

  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1]!;
    while (last.length > 1 && measureTextWidth(ctx, `${last}…`) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 2,
): number {
  const lines = wrapPosterText(ctx, text, maxWidth, maxLines);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i]!, x, y + i * lineHeight, maxWidth);
  }
  return lines.length;
}

function drawBadgePill(
  ctx: CanvasRenderingContext2D,
  opts: {
    x: number;
    y: number;
    height: number;
    text: string;
    font: string;
    bgColor: string;
    fgColor: string;
    padX?: number;
    minWidth?: number;
    maxWidth?: number;
  },
): number {
  const padX = opts.padX ?? 22;
  ctx.save();
  ctx.font = opts.font;
  const textWidth = measureTextWidth(ctx, opts.text);
  const rawWidth = Math.ceil(textWidth + padX * 2);
  const minWidth = opts.minWidth ?? 96;
  const maxWidth = opts.maxWidth ?? POSTER_W - opts.x - 40;
  const width = Math.max(minWidth, Math.min(maxWidth, rawWidth));

  drawRoundedRectPath(ctx, opts.x, opts.y, width, opts.height, opts.height / 2);
  ctx.fillStyle = opts.bgColor;
  ctx.fill();

  ctx.fillStyle = opts.fgColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(opts.text, opts.x + width / 2, opts.y + opts.height / 2 + 1, width - padX * 1.4);
  ctx.restore();
  return opts.x + width;
}

function drawPosterAvatarBox(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  storeName: string,
  logoImg: HTMLImageElement | null,
  bgColor: string,
  fgColor: string,
  fallbackInitial: string,
  shape: 'circle' | 'rounded' = 'circle',
): void {
  ctx.save();
  if (logoImg && logoImg.naturalWidth > 0) {
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    } else {
      drawRoundedRectPath(ctx, cx - r, cy - r, r * 2, r * 2, r * 0.36);
    }
    ctx.clip();
    const side = r * 2;
    const scale = Math.max(side / logoImg.naturalWidth, side / logoImg.naturalHeight);
    const dw = logoImg.naturalWidth * scale;
    const dh = logoImg.naturalHeight * scale;
    ctx.drawImage(logoImg, cx - dw / 2, cy - dh / 2, dw, dh);
    ctx.restore();
    return;
  }

  if (shape === 'circle') {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else {
    drawRoundedRectPath(ctx, cx - r, cy - r, r * 2, r * 2, r * 0.36);
  }
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.fillStyle = fgColor;
  ctx.font = `700 ${Math.round(r * 0.92)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((storeName.trim() || fallbackInitial).slice(0, 1).toUpperCase(), cx, cy + 1);
  ctx.restore();
}

function drawCoverWindow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: RectRadii,
  title: string,
  coverImg: HTMLImageElement | null,
  fallbackTitle: string,
): void {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  if (coverImg && coverImg.naturalWidth > 0) {
    const scale = Math.max(w / coverImg.naturalWidth, h / coverImg.naturalHeight);
    const dw = coverImg.naturalWidth * scale;
    const dh = coverImg.naturalHeight * scale;
    ctx.drawImage(coverImg, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.restore();
    return;
  }

  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, '#e0e7ff');
  grad.addColorStop(0.55, '#ede9fe');
  grad.addColorStop(1, '#dbeafe');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.beginPath();
  ctx.arc(x + w * 0.72, y + h * 0.28, Math.min(w, h) * 0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1e293b';
  ctx.font = '700 38px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title.trim() || fallbackTitle, x + w / 2, y + h / 2, w - 72);
  ctx.restore();
}

function resolveFooterText(footerText: string, fallbackFooter: string): string {
  const lines = footerText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines.join('\n') : fallbackFooter;
}

function resolveSubtitleText(subtitle: string, fallbackSubtitle: string): string {
  return subtitle.trim() || fallbackSubtitle;
}

function drawPosterQr(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
  box: { x: number; y: number; size: number },
  quietModules: number,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  drawTemplateQrMatrix(ctx, opts.qrUrl, box, {
    storeName: opts.storeName,
    logoImg: assets.logoImg,
    quietModules,
    templateId: opts.qrTemplateId,
    fallbackInitial: resolved.fallbackInitial,
  });
}

function drawDarkLuxuryPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  const bg = ctx.createLinearGradient(0, 0, 0, POSTER_H);
  bg.addColorStop(0, '#090d16');
  bg.addColorStop(1, '#111827');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);

  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, 24, 24, POSTER_W - 48, POSTER_H - 48, 28);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#fde68a';
  ctx.font = '700 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.luxuryEyebrow, POSTER_W / 2, 68, POSTER_W - 120);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 36px Georgia, serif';
  ctx.fillText(opts.storeName, POSTER_W / 2, 114, POSTER_W - 120);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '500 21px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, POSTER_W / 2, 152, POSTER_W - 120);

  drawCoverWindow(ctx, 52, 180, POSTER_W - 104, 636, 20, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);
  ctx.strokeStyle = 'rgba(212,175,55,0.55)';
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, 52, 180, POSTER_W - 104, 636, 20);
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, POSTER_W / 2, 876, POSTER_W - 110);

  drawRoundedRectPath(ctx, 48, 922, POSTER_W - 96, 244, 24);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.textAlign = 'left';
  drawPosterAvatarBox(
    ctx,
    114,
    992,
    34,
    opts.storeName,
    assets.logoImg,
    '#0f172a',
    '#fde68a',
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 164, 1000, 290);

  ctx.fillStyle = '#475569';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 80, 1064, 370, 30, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 72 - 196, y: 946, size: 196 }, 1.3);
}

function drawClassicCardPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawPosterAvatarBox(
    ctx,
    94,
    98,
    44,
    opts.storeName,
    assets.logoImg,
    '#4f46e5',
    '#ffffff',
    resolved.fallbackInitial,
  );
  ctx.textAlign = 'left';
  ctx.fillStyle = '#111827';
  ctx.font = '700 34px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 160, 88, POSTER_W - 210);
  ctx.fillStyle = '#d97706';
  ctx.font = '600 23px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 160, 128, POSTER_W - 210);

  drawCoverWindow(ctx, 36, 174, 678, 686, 26, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 74px Georgia, serif';
  ctx.fillText('“', 44, 962);
  ctx.fillStyle = '#1e293b';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 44, 1006, 420);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 44, 1054, 420, 32, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 36 - 214, y: 926, size: 214 }, 1.4);
}

function drawFullbleedHeroPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawCoverWindow(ctx, 0, 0, POSTER_W, 896, 0, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  const shade = ctx.createLinearGradient(0, 550, 0, 906);
  shade.addColorStop(0, 'rgba(15,23,42,0)');
  shade.addColorStop(1, 'rgba(15,23,42,0.9)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 550, POSTER_W, 356);

  drawBadgePill(ctx, {
    x: 40,
    y: 40,
    height: 44,
    text: `● ${opts.storeName}`,
    font: '700 20px system-ui, -apple-system, sans-serif',
    bgColor: 'rgba(15,23,42,0.74)',
    fgColor: '#ffffff',
    padX: 22,
    minWidth: 160,
    maxWidth: POSTER_W - 80,
  });

  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 42px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 40, 812, POSTER_W - 80);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '500 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 40, 856, POSTER_W - 80);

  drawRoundedRectPath(ctx, 28, 912, POSTER_W - 56, 276, 28);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  drawPosterAvatarBox(
    ctx,
    94,
    980,
    34,
    opts.storeName,
    assets.logoImg,
    '#0f172a',
    '#ffffff',
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 144, 976, 310);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.officialPass, 144, 1010, 310);
  ctx.fillStyle = '#334155';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 56, 1072, 390, 30, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 28 - 216, y: 946, size: 202 }, 1.4);
}

function drawXiaohongshuNotePoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#fff6f7';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawRoundedRectPath(ctx, 28, 28, POSTER_W - 56, POSTER_H - 56, 34);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#ffe4e6';
  ctx.lineWidth = 3;
  ctx.stroke();

  const pillRight = drawBadgePill(ctx, {
    x: 56,
    y: 58,
    height: 40,
    text: opts.labels.noteBadge,
    font: '700 19px system-ui, -apple-system, sans-serif',
    bgColor: '#ff2442',
    fgColor: '#ffffff',
    padX: 20,
    minWidth: 132,
    maxWidth: 250,
  });

  ctx.textAlign = 'left';
  ctx.fillStyle = '#1f2937';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, pillRight + 18, 86, POSTER_W - pillRight - 74);

  drawCoverWindow(ctx, 56, 122, POSTER_W - 112, 650, 24, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.fillStyle = '#111827';
  ctx.font = '800 35px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 56, 834, POSTER_W - 112);

  ctx.fillStyle = '#475569';
  ctx.font = '600 23px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 56, 878, POSTER_W - 112);

  ctx.fillStyle = '#fb7185';
  ctx.font = '600 21px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.noteTags, 56, 918, POSTER_W - 112);

  ctx.strokeStyle = '#ffe4e6';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(56, 948);
  ctx.lineTo(POSTER_W - 56, 948);
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 56, 1004, 400, 30, 2);

  drawBadgePill(ctx, {
    x: 56,
    y: 1084,
    height: 44,
    text: opts.labels.noteCta,
    font: '700 20px system-ui, -apple-system, sans-serif',
    bgColor: '#fff1f2',
    fgColor: '#be123c',
    padX: 22,
    minWidth: 180,
    maxWidth: 380,
  });

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 56 - 204, y: 970, size: 204 }, 1.3);
}

function drawPolaroidRetroPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#f3ede2';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  ctx.fillStyle = 'rgba(68,64,60,0.12)';
  drawRoundedRectPath(ctx, 54, 62, 654, 838, 14);
  ctx.fill();
  drawRoundedRectPath(ctx, 44, 50, 654, 838, 14);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  drawCoverWindow(ctx, 74, 80, 594, 610, 8, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#292524';
  ctx.font = '700 34px Georgia, serif';
  ctx.fillText(opts.albumTitle, 371, 758, 580);

  ctx.fillStyle = '#78716c';
  ctx.font = 'italic 500 22px Georgia, serif';
  ctx.fillText(subtitle, 371, 804, 580);

  ctx.fillStyle = '#a8a29e';
  ctx.font = '500 19px monospace';
  ctx.fillText(opts.storeName.toUpperCase(), 371, 846, 580);

  drawRoundedRectPath(ctx, 44, 922, POSTER_W - 88, 246, 22);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.textAlign = 'left';
  drawPosterAvatarBox(
    ctx,
    112,
    994,
    34,
    opts.storeName,
    assets.logoImg,
    '#78350f',
    '#fef3c7',
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#292524';
  ctx.font = '700 29px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 162, 1002, 290);
  ctx.fillStyle = '#78716c';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 76, 1064, 370, 30, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 70 - 196, y: 947, size: 196 }, 1.4);
}

function drawMagazineVoguePoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#faf7f2';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#1c1917';
  ctx.font = '800 50px Georgia, serif';
  ctx.fillText(opts.storeName.toUpperCase(), POSTER_W / 2, 92, POSTER_W - 88);

  ctx.strokeStyle = '#1c1917';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(42, 118);
  ctx.lineTo(POSTER_W - 42, 118);
  ctx.stroke();

  ctx.font = '600 18px monospace';
  ctx.fillStyle = '#57534e';
  ctx.textAlign = 'left';
  ctx.fillText(subtitle, 44, 148, 390);
  ctx.textAlign = 'right';
  ctx.fillText(opts.labels.officialPass, POSTER_W - 44, 148, 250);

  drawCoverWindow(ctx, 42, 174, POSTER_W - 84, 704, 6, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);
  ctx.strokeStyle = '#1c1917';
  ctx.lineWidth = 2;
  ctx.strokeRect(42, 174, POSTER_W - 84, 704);

  ctx.beginPath();
  ctx.moveTo(42, 906);
  ctx.lineTo(POSTER_W - 42, 906);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#1c1917';
  ctx.font = '700 34px Georgia, serif';
  ctx.fillText(opts.albumTitle, 44, 964, 410);
  ctx.fillStyle = '#57534e';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 44, 1018, 410, 30, 2);
  ctx.fillStyle = '#991b1b';
  ctx.font = '700 18px monospace';
  ctx.fillText(opts.labels.magazineFooter, 44, 1126, 410);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(POSTER_W - 44 - 224, 938, 224, 224);
  ctx.strokeRect(POSTER_W - 44 - 224, 938, 224, 224);
  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 44 - 216, y: 946, size: 208 }, 1.3);
}

function drawTaobaoPromoPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#fff7ed';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  const hdr = ctx.createLinearGradient(0, 0, POSTER_W, 240);
  hdr.addColorStop(0, '#ff5000');
  hdr.addColorStop(1, '#e11d48');
  ctx.fillStyle = hdr;
  ctx.fillRect(0, 0, POSTER_W, 226);

  drawPosterAvatarBox(
    ctx,
    84,
    86,
    36,
    opts.storeName,
    assets.logoImg,
    '#ffffff',
    '#ff5000',
    resolved.fallbackInitial,
  );
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 138, 82, POSTER_W - 180);
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.promoBanner, 138, 118, POSTER_W - 180);

  drawRoundedRectPath(ctx, 32, 152, POSTER_W - 64, 1032, 30);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#fed7aa';
  ctx.lineWidth = 2;
  ctx.stroke();

  drawCoverWindow(ctx, 56, 178, POSTER_W - 112, 616, 22, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.fillStyle = '#9a3412';
  ctx.font = '600 23px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 58, 836, POSTER_W - 116);

  ctx.save();
  ctx.setLineDash([10, 10]);
  ctx.strokeStyle = '#fdba74';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(56, 870);
  ctx.lineTo(POSTER_W - 56, 870);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#ea580c';
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 58, 934, 390);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 58, 984, 390, 29, 2);

  drawBadgePill(ctx, {
    x: 58,
    y: 1068,
    height: 48,
    text: opts.labels.promoCta,
    font: '700 20px system-ui, -apple-system, sans-serif',
    bgColor: '#ff5000',
    fgColor: '#ffffff',
    padX: 24,
    minWidth: 196,
    maxWidth: 380,
  });

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 58 - 216, y: 922, size: 216 }, 1.3);
}

function drawAppleGalleryPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#f5f5f7';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawRoundedRectPath(ctx, 36, 40, POSTER_W - 72, POSTER_H - 80, 38);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  drawCoverWindow(ctx, 64, 68, POSTER_W - 128, 700, 28, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#1d1d1f';
  ctx.font = '700 38px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 64, 842, POSTER_W - 128);
  ctx.fillStyle = '#86868b';
  ctx.font = '500 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 64, 886, POSTER_W - 128);

  drawPosterAvatarBox(
    ctx,
    94,
    1006,
    30,
    opts.storeName,
    assets.logoImg,
    '#1d1d1f',
    '#ffffff',
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#1d1d1f';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 140, 1002, 310);
  ctx.fillStyle = '#86868b';
  ctx.font = '500 20px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 140, 1042, 310, 28, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 64 - 208, y: 936, size: 208 }, 1.4);
}

function drawAuroraGlassPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  const bg = ctx.createLinearGradient(0, 0, POSTER_W, POSTER_H);
  bg.addColorStop(0, '#c7d2fe');
  bg.addColorStop(0.5, '#fbcfe8');
  bg.addColorStop(1, '#a7f3d0');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);

  drawRoundedRectPath(ctx, 32, 32, POSTER_W - 64, POSTER_H - 64, 36);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.96)';
  ctx.lineWidth = 3;
  ctx.stroke();

  drawPosterAvatarBox(
    ctx,
    98,
    98,
    34,
    opts.storeName,
    assets.logoImg,
    '#4f46e5',
    '#ffffff',
    resolved.fallbackInitial,
    'rounded',
  );
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 31px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 150, 94, POSTER_W - 210);
  ctx.fillStyle = '#6366f1';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.digitalShowroom, 150, 126, POSTER_W - 210);

  drawCoverWindow(ctx, 56, 162, POSTER_W - 112, 664, 28, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.fillStyle = '#0f172a';
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 58, 908, 390);
  ctx.fillStyle = '#6366f1';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 58, 950, 390);
  ctx.fillStyle = '#475569';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 58, 1002, 390, 30, 2);

  drawRoundedRectPath(ctx, POSTER_W - 56 - 216, 906, 216, 216, 22);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 56 - 208, y: 914, size: 200 }, 1.2);
}

function drawSplitBauhausPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  ctx.fillStyle = '#1e3a8a';
  ctx.fillRect(0, 0, POSTER_W, 520);

  drawPosterAvatarBox(
    ctx,
    88,
    84,
    34,
    opts.storeName,
    assets.logoImg,
    '#facc15',
    '#1e3a8a',
    resolved.fallbackInitial,
    'rounded',
  );
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 34px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 140, 80, POSTER_W - 180);
  ctx.fillStyle = '#fde047';
  ctx.font = '600 21px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 140, 118, POSTER_W - 180);

  ctx.fillStyle = 'rgba(15,23,42,0.16)';
  drawRoundedRectPath(ctx, 54, 168, POSTER_W - 88, 680, 22);
  ctx.fill();
  drawCoverWindow(ctx, 44, 154, POSTER_W - 88, 680, 22, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  ctx.fillStyle = '#0f172a';
  ctx.font = '800 34px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 44, 924, 410);
  ctx.fillStyle = '#475569';
  ctx.font = '500 23px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 44, 978, 410, 30, 2);
  ctx.fillStyle = '#1e3a8a';
  ctx.font = '700 21px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.labels.scanPrompt, 44, 1094, 410);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 44 - 220, y: 916, size: 220 }, 1.3);
}

function drawBotanicalCreamPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#f4f1ea';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawCoverWindow(
    ctx,
    52,
    56,
    POSTER_W - 104,
    720,
    [320, 320, 28, 28],
    opts.albumTitle,
    assets.coverImg,
    resolved.fallbackCollection,
  );

  ctx.textAlign = 'center';
  ctx.fillStyle = '#2f3e34';
  ctx.font = '700 36px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, POSTER_W / 2, 838, POSTER_W - 100);
  ctx.fillStyle = '#5f7466';
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, POSTER_W / 2, 878, POSTER_W - 100);

  drawRoundedRectPath(ctx, 44, 918, POSTER_W - 88, 248, 28);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.textAlign = 'left';
  drawPosterAvatarBox(
    ctx,
    108,
    986,
    32,
    opts.storeName,
    assets.logoImg,
    '#3f5e4d',
    '#ffffff',
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#2f3e34';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 156, 994, 290);
  ctx.fillStyle = '#6b7280';
  ctx.font = '500 21px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 76, 1054, 370, 29, 2);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 70 - 196, y: 944, size: 196 }, 1.3);
}

function drawTicketPassPoster(
  ctx: CanvasRenderingContext2D,
  opts: RenderSharePosterOptions,
  assets: ResolvedAssets,
): void {
  const resolved = resolveFallbackLabels(opts.labels);
  const subtitle = resolveSubtitleText(opts.subtitle, opts.labels.officialPass);
  const footer = resolveFooterText(opts.footerText, resolved.fallbackFooter);

  ctx.fillStyle = '#eef2f6';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  drawRoundedRectPath(ctx, 36, 36, POSTER_W - 72, POSTER_H - 72, 32);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  drawCoverWindow(ctx, 60, 60, POSTER_W - 120, 730, 22, opts.albumTitle, assets.coverImg, resolved.fallbackCollection);

  const tearY = 854;
  ctx.save();
  ctx.setLineDash([10, 10]);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(64, tearY);
  ctx.lineTo(POSTER_W - 64, tearY);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#eef2f6';
  ctx.beginPath();
  ctx.arc(36, tearY, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(POSTER_W - 36, tearY, 22, 0, Math.PI * 2);
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#db2777';
  ctx.font = '700 18px monospace';
  ctx.fillText(`${opts.labels.ticketAccess} · ${opts.storeName.toUpperCase()}`, 64, 906, 370);
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.albumTitle, 64, 952, 370);
  ctx.fillStyle = '#475569';
  ctx.font = '600 21px system-ui, -apple-system, sans-serif';
  ctx.fillText(subtitle, 64, 990, 370);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 21px system-ui, -apple-system, sans-serif';
  drawWrappedText(ctx, footer, 64, 1034, 370, 27, 2);

  drawCircularStoreBadge(
    ctx,
    88,
    1126,
    24,
    opts.storeName,
    assets.logoImg,
    ['#0f172a', '#334155'],
    resolved.fallbackInitial,
  );
  ctx.fillStyle = '#334155';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(opts.storeName, 124, 1134, 310);

  drawPosterQr(ctx, opts, assets, { x: POSTER_W - 64 - 220, y: 916, size: 220 }, 1.3);
}

const POSTER_DRAWERS: Record<
  SharePosterTemplateId,
  (ctx: CanvasRenderingContext2D, opts: RenderSharePosterOptions, assets: ResolvedAssets) => void
> = {
  poster_classic_card: drawClassicCardPoster,
  poster_fullbleed_hero: drawFullbleedHeroPoster,
  poster_xiaohongshu_note: drawXiaohongshuNotePoster,
  poster_polaroid_retro: drawPolaroidRetroPoster,
  poster_dark_luxury: drawDarkLuxuryPoster,
  poster_magazine_vogue: drawMagazineVoguePoster,
  poster_taobao_promo: drawTaobaoPromoPoster,
  poster_apple_gallery: drawAppleGalleryPoster,
  poster_aurora_glass: drawAuroraGlassPoster,
  poster_split_bauhaus: drawSplitBauhausPoster,
  poster_botanical_cream: drawBotanicalCreamPoster,
  poster_ticket_pass: drawTicketPassPoster,
};

/** 将选定分享海报模板（内置方案 7 液态水滴二维码）绘制到 Canvas 并返回安全导出 PNG Data URL */
export async function renderSharePosterToCanvas(
  canvas: HTMLCanvasElement,
  options: RenderSharePosterOptions,
): Promise<string> {
  canvas.width = POSTER_W;
  canvas.height = POSTER_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const templateId = resolveSharePosterTemplateId(options.templateId);
  const drawer = POSTER_DRAWERS[templateId];
  const [logoImg, coverImg] = await Promise.all([
    loadCorsSafeImage(options.logoUrl),
    loadCorsSafeImage(options.coverUrl),
  ]);

  drawer(ctx, options, { logoImg, coverImg });
  try {
    return canvas.toDataURL('image/png');
  } catch {
    // 若外链素材造成画布污染无法导出，自动仅保留安全占位完成可下载海报绘制
    drawer(ctx, options, { logoImg: null, coverImg: null });
    return canvas.toDataURL('image/png');
  }
}

/** 构造微信/私域发圈标准短文案模板（含店名、标题与可追踪短链）。 */
export function buildPrivateShareCopyTemplate(options: {
  storeName: string;
  title: string;
  shortUrl: string;
  locale: string;
}): string {
  return i18n.t('social.shareCopyTemplate', {
    lng: options.locale,
    storeName: options.storeName,
    title: options.title,
    shortUrl: options.shortUrl,
  });
}

/** 将主图居中裁剪为正方形并均分为 9 张 3x3 宫格 PNG 文件，用于微信/私域发图。 */
export async function renderNineGridTiles(
  imageUrl: string,
  baseFileName: string,
): Promise<Array<{ name: string; blob: Blob }>> {
  const loaded = await loadCorsSafeImage(imageUrl);
  if (!loaded) return [];
  const srcWidth = loaded.naturalWidth || loaded.width;
  const srcHeight = loaded.naturalHeight || loaded.height;
  const cropSide = Math.min(srcWidth, srcHeight);
  if (cropSide <= 0) return [];
  const sx = Math.floor((srcWidth - cropSide) / 2);
  const sy = Math.floor((srcHeight - cropSide) / 2);
  const tilePx = Math.max(300, Math.min(600, Math.floor(cropSide / 3)));

  const safeBase =
    baseFileName
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'share';

  const tiles: Array<{ name: string; blob: Blob }> = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const tileCanvas = document.createElement('canvas');
      tileCanvas.width = tilePx;
      tileCanvas.height = tilePx;
      const ctx = tileCanvas.getContext('2d');
      if (!ctx) continue;
      const srcTileSide = cropSide / 3;
      ctx.drawImage(
        loaded,
        sx + col * srcTileSide,
        sy + row * srcTileSide,
        srcTileSide,
        srcTileSide,
        0,
        0,
        tilePx,
        tilePx,
      );
      const blob = await new Promise<Blob | null>((resolve) =>
        tileCanvas.toBlob(resolve, 'image/png'),
      );
      if (blob) {
        tiles.push({
          name: `${safeBase}-grid-${row * 3 + col + 1}.png`,
          blob,
        });
      }
    }
  }
  return tiles;
}
