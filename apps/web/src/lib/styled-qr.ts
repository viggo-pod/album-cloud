import {
  DEFAULT_STORE_QR_TEMPLATE,
  resolveStoreQrTemplateId,
  STORE_QR_TEMPLATE_IDS,
  type StoreQrTemplateId,
} from '@album-cloud/contracts';
import QRCode from 'qrcode';
import { i18n } from '../i18n/index.js';

export {
  DEFAULT_STORE_QR_TEMPLATE,
  resolveStoreQrTemplateId,
  STORE_QR_TEMPLATE_IDS,
  type StoreQrTemplateId,
};

export interface StoreQrTemplateMeta {
  id: StoreQrTemplateId;
  order: number;
  labelKey: string;
  tagKey: string;
}

export const STORE_QR_TEMPLATES: readonly StoreQrTemplateMeta[] =
  STORE_QR_TEMPLATE_IDS.map((id, idx) => ({
    id,
    order: idx + 1,
    labelKey: `settings.qrTemplate.${id}`,
    tagKey: `settings.qrTemplateTag.${id}`,
  }));

/** 解析店铺二维码模板对应的国际化名称与标签键。 */
export function resolveQrTemplateMeta(candidate?: string | null): StoreQrTemplateMeta {
  const id = resolveStoreQrTemplateId(candidate);
  return STORE_QR_TEMPLATES.find((tpl) => tpl.id === id) ?? STORE_QR_TEMPLATES[0]!;
}

export type RectRadii = number | [number, number, number, number];

export interface LiquidQrMatrixOptions {
  storeName: string;
  logoUrl?: string | null;
  logoImg?: HTMLImageElement | null;
  showLogo?: boolean;
  quietModules?: number;
  fallbackInitial?: string;
}

export interface LiquidStoreQrCardOptions {
  url: string;
  storeName: string;
  fallbackStoreName?: string;
  fallbackInitial?: string;
  subtitle?: string;
  logoUrl?: string | null;
  showLogo?: boolean;
  templateId?: string | null;
}

/** 通用圆角矩形路径（支持单值圆角或四角独立半径） */
export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radii: RectRadii,
): void {
  const cap = Math.min(w, h) / 2;
  const clamp = (value: number) => Math.max(0, Math.min(value, cap));
  const [rawTl, rawTr, rawBr, rawBl] = Array.isArray(radii)
    ? radii
    : [radii, radii, radii, radii];
  const tl = clamp(rawTl);
  const tr = clamp(rawTr);
  const br = clamp(rawBr);
  const bl = clamp(rawBl);
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

/** 跨域安全加载图片；未设置 CORS 或加载超时返回 null 以便调用方平滑降级 */
export function loadCorsSafeImage(src?: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  const trimmed = src.trim();
  if (!trimmed) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = trimmed;
  });
}

/** 判断坐标是否属于三大 7x7 定位眼区域 */
export function isFinderPatternCell(row: number, col: number, size: number): boolean {
  return (
    (row <= 6 && col <= 6) ||
    (row <= 6 && col >= size - 7) ||
    (row >= size - 7 && col <= 6)
  );
}

/** 判断坐标是否位于中心店铺徽标的安全裁剪区 */
export function isCenterLogoCutoutCell(
  row: number,
  col: number,
  size: number,
  showLogo: boolean,
): boolean {
  if (!showLogo) return false;
  const center = (size - 1) / 2;
  const radius = Math.max(2.4, size * 0.11);
  return Math.abs(row - center) <= radius && Math.abs(col - center) <= radius;
}

/** 计算中心 Logo 遮罩区占总矩阵模块的面积比（用于验证处于 ECC-H 30% 容错边界内） */
export function computeCenterLogoBudgetRatio(size: number, showLogo: boolean): number {
  if (!showLogo || size <= 0) return 0;
  let masked = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isCenterLogoCutoutCell(r, c, size, true)) masked += 1;
    }
  }
  return masked / (size * size);
}

/** 返回当前浏览器真实站点源地址；无浏览器上下文时返回空字符串，严禁回退示例域名。 */
export function resolvePreviewQrOrigin(): string {
  return typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : '';
}

/** 提取 ECC-H 容错级别下的二维矩阵（1 为深色模块，0 为浅色背景），拒绝空内容生成虚假二维码。 */
export function createQrBooleanMatrix(text: string): number[][] {
  const normalized = text.trim();
  if (!normalized) {
    throw new Error('QR target URL is required');
  }
  const qr = QRCode.create(normalized, {
    errorCorrectionLevel: 'H',
  });
  const size = qr.modules.size;
  const rows: number[][] = [];
  for (let r = 0; r < size; r++) {
    const line: number[] = [];
    for (let c = 0; c < size; c++) {
      line.push(qr.modules.get(r, c) ? 1 : 0);
    }
    rows.push(line);
  }
  return rows;
}

function isActiveDataCell(
  matrix: number[][],
  row: number,
  col: number,
  size: number,
  showLogo: boolean,
): boolean {
  if (row < 0 || row >= size || col < 0 || col >= size) return false;
  if (isFinderPatternCell(row, col, size) || isCenterLogoCutoutCell(row, col, size, showLogo)) {
    return false;
  }
  return Boolean(matrix[row]?.[col]);
}

/** 绘制方案 7 专属的叶形液态外框 + 圆润内核定位眼 */
function drawLiquidFinderEye(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: number,
  outerColor: string,
  innerColor: string,
): void {
  const s = cell * 7;
  const stroke = cell;
  ctx.save();
  drawRoundedRectPath(ctx, x, y, s, s, [s * 0.46, s * 0.22, s * 0.46, s * 0.22]);
  ctx.fillStyle = outerColor;
  ctx.fill();

  drawRoundedRectPath(
    ctx,
    x + stroke,
    y + stroke,
    s - 2 * stroke,
    s - 2 * stroke,
    [s * 0.34, s * 0.14, s * 0.34, s * 0.14],
  );
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x + s / 2, y + s / 2, cell * 1.52, 0, Math.PI * 2);
  ctx.fillStyle = innerColor;
  ctx.fill();
  ctx.restore();
}

/** 在指定中心绘制带白色护城河底衬的店铺徽标（优先使用真实图片，失败自动回退首字母徽章） */
export function drawCircularStoreBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  storeName: string,
  logoImg?: HTMLImageElement | null,
  colors: [string, string] = ['#4f46e5', '#7c3aed'],
  fallbackInitial?: string,
): void {
  ctx.save();
  const moat = radius + Math.max(3, radius * 0.16);
  ctx.beginPath();
  ctx.arc(cx, cy, moat, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  if (logoImg && logoImg.naturalWidth > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    // 按 cover 规则居中裁剪图标
    const side = radius * 2;
    const scale = Math.max(side / logoImg.naturalWidth, side / logoImg.naturalHeight);
    const drawW = logoImg.naturalWidth * scale;
    const drawH = logoImg.naturalHeight * scale;
    ctx.drawImage(logoImg, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
    ctx.restore();
    ctx.restore();
    return;
  }

  const grad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
  grad.addColorStop(0, colors[0]);
  grad.addColorStop(1, colors[1]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  const initialFallback =
    fallbackInitial?.trim() || i18n.t('admin.shareDialog.posterLabel.fallbackInitial');
  const initial = (storeName.trim() || initialFallback).slice(0, 1).toUpperCase();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(radius * 0.94)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initial, cx, cy + 1);
  ctx.restore();
}

/** 将方案 7（2D 四向邻域液态融合水滴码）绘制到目标矩形区域内 */
export function drawLiquidQrMatrix(
  ctx: CanvasRenderingContext2D,
  url: string,
  rect: { x: number; y: number; size: number },
  options: LiquidQrMatrixOptions,
): void {
  const showLogo = options.showLogo ?? true;
  const quiet = options.quietModules ?? 1.6;
  const matrix = createQrBooleanMatrix(url);
  const n = matrix.length;
  const cell = rect.size / (n + quiet * 2);
  const originX = rect.x + quiet * cell;
  const originY = rect.y + quiet * cell;

  const grad = ctx.createLinearGradient(
    originX,
    originY,
    originX + n * cell,
    originY + n * cell,
  );
  grad.addColorStop(0, '#3730a3');
  grad.addColorStop(1, '#7c3aed');

  ctx.save();
  ctx.fillStyle = grad;
  const eps = Math.max(0.25, cell * 0.03);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!isActiveDataCell(matrix, r, c, n, showLogo)) continue;
      const up = isActiveDataCell(matrix, r - 1, c, n, showLogo);
      const dn = isActiveDataCell(matrix, r + 1, c, n, showLogo);
      const lf = isActiveDataCell(matrix, r, c - 1, n, showLogo);
      const rt = isActiveDataCell(matrix, r, c + 1, n, showLogo);
      const rad = cell * 0.48;
      drawRoundedRectPath(
        ctx,
        originX + c * cell - (lf ? eps : 0),
        originY + r * cell - (up ? eps : 0),
        cell + (lf ? eps : 0) + (rt ? eps : 0),
        cell + (up ? eps : 0) + (dn ? eps : 0),
        [
          !up && !lf ? rad : 0,
          !up && !rt ? rad : 0,
          !dn && !rt ? rad : 0,
          !dn && !lf ? rad : 0,
        ],
      );
      ctx.fill();
    }
  }
  ctx.restore();

  drawLiquidFinderEye(ctx, originX, originY, cell, '#4338ca', '#7c3aed');
  drawLiquidFinderEye(ctx, originX + (n - 7) * cell, originY, cell, '#4338ca', '#7c3aed');
  drawLiquidFinderEye(ctx, originX, originY + (n - 7) * cell, cell, '#4338ca', '#7c3aed');

  if (showLogo) {
    const badgeR = Math.max(12, cell * n * 0.105);
    drawCircularStoreBadge(
      ctx,
      originX + (n * cell) / 2,
      originY + (n * cell) / 2,
      badgeR,
      options.storeName,
      options.logoImg,
      ['#4f46e5', '#7c3aed'],
      options.fallbackInitial,
    );
  }
}

interface QrThemeSpec {
  cardBg: string;
  cardBorder: string;
  qrBg: string;
  pillStart: string;
  pillEnd: string;
  captionFg: string;
  moduleStyle: 'liquid' | 'square' | 'dots';
  moduleFgStart: string;
  moduleFgEnd: string;
}

const QR_THEME_SPECS: Record<StoreQrTemplateId, QrThemeSpec> = {
  qr_liquid_fluid: {
    cardBg: '#ffffff',
    cardBorder: '#e0e7ff',
    qrBg: '#ffffff',
    pillStart: '#eef2ff',
    pillEnd: '#f3e8ff',
    captionFg: '#4338ca',
    moduleStyle: 'liquid',
    moduleFgStart: '#1e1b4b',
    moduleFgEnd: '#4f46e5',
  },
  qr_classic_card: {
    cardBg: '#ffffff',
    cardBorder: '#d4d4d8',
    qrBg: '#ffffff',
    pillStart: '#f4f4f5',
    pillEnd: '#e4e4e7',
    captionFg: '#18181b',
    moduleStyle: 'square',
    moduleFgStart: '#18181b',
    moduleFgEnd: '#18181b',
  },
  qr_fullbleed_dark: {
    cardBg: '#0f172a',
    cardBorder: '#334155',
    qrBg: '#ffffff',
    pillStart: '#1e293b',
    pillEnd: '#334155',
    captionFg: '#f8fafc',
    moduleStyle: 'square',
    moduleFgStart: '#0f172a',
    moduleFgEnd: '#1e293b',
  },
  qr_xiaohongshu_note: {
    cardBg: '#fff5f5',
    cardBorder: '#fecdd3',
    qrBg: '#ffffff',
    pillStart: '#ffe4e6',
    pillEnd: '#fecdd3',
    captionFg: '#be123c',
    moduleStyle: 'dots',
    moduleFgStart: '#be123c',
    moduleFgEnd: '#e11d48',
  },
  qr_polaroid_retro: {
    cardBg: '#faf6ef',
    cardBorder: '#dfd3c3',
    qrBg: '#ffffff',
    pillStart: '#efe7da',
    pillEnd: '#e6dac8',
    captionFg: '#4a3f35',
    moduleStyle: 'square',
    moduleFgStart: '#3c3228',
    moduleFgEnd: '#594a3c',
  },
  qr_dark_luxury: {
    cardBg: '#14171f',
    cardBorder: '#d4af37',
    qrBg: '#faf8f2',
    pillStart: '#232733',
    pillEnd: '#1c1f29',
    captionFg: '#f5d77f',
    moduleStyle: 'square',
    moduleFgStart: '#1f2937',
    moduleFgEnd: '#111827',
  },
  qr_magazine_vogue: {
    cardBg: '#fafafa',
    cardBorder: '#171717',
    qrBg: '#ffffff',
    pillStart: '#171717',
    pillEnd: '#262626',
    captionFg: '#fafafa',
    moduleStyle: 'square',
    moduleFgStart: '#0a0a0a',
    moduleFgEnd: '#262626',
  },
  qr_taobao_promo: {
    cardBg: '#fff7ed',
    cardBorder: '#fdba74',
    qrBg: '#ffffff',
    pillStart: '#ffedd5',
    pillEnd: '#fed7aa',
    captionFg: '#c2410c',
    moduleStyle: 'dots',
    moduleFgStart: '#c2410c',
    moduleFgEnd: '#ea580c',
  },
  qr_apple_gallery: {
    cardBg: '#f5f5f7',
    cardBorder: '#d2d2d7',
    qrBg: '#ffffff',
    pillStart: '#e8e8ed',
    pillEnd: '#f5f5f7',
    captionFg: '#1d1d1f',
    moduleStyle: 'dots',
    moduleFgStart: '#1d1d1f',
    moduleFgEnd: '#424245',
  },
  qr_aurora_glass: {
    cardBg: '#eff6ff',
    cardBorder: '#bfdbfe',
    qrBg: '#ffffff',
    pillStart: '#dbeafe',
    pillEnd: '#e0e7ff',
    captionFg: '#1e40af',
    moduleStyle: 'liquid',
    moduleFgStart: '#1e3a8a',
    moduleFgEnd: '#0284c7',
  },
  qr_split_bauhaus: {
    cardBg: '#fefce8',
    cardBorder: '#1e293b',
    qrBg: '#ffffff',
    pillStart: '#dbeafe',
    pillEnd: '#fee2e2',
    captionFg: '#1e293b',
    moduleStyle: 'square',
    moduleFgStart: '#1d4ed8',
    moduleFgEnd: '#b91c1c',
  },
  qr_botanical_cream: {
    cardBg: '#fbf6ee',
    cardBorder: '#d9c5a9',
    qrBg: '#ffffff',
    pillStart: '#f3e8d8',
    pillEnd: '#efe0cb',
    captionFg: '#6b4c35',
    moduleStyle: 'dots',
    moduleFgStart: '#5c4033',
    moduleFgEnd: '#7c5844',
  },
};

function drawStyledQrMatrix(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: { x: number; y: number; size: number },
  options: LiquidQrMatrixOptions & { spec: QrThemeSpec; templateId: StoreQrTemplateId },
): void {
  const { spec } = options;
  if (spec.moduleStyle === 'liquid' && options.templateId === 'qr_liquid_fluid') {
    drawLiquidQrMatrix(ctx, text, box, options);
    return;
  }

  const matrix = createQrBooleanMatrix(text);
  const count = matrix.length;
  const quiet = options.quietModules ?? 2.2;
  const cell = box.size / (count + quiet * 2);
  const originX = box.x + quiet * cell;
  const originY = box.y + quiet * cell;
  const showLogo = options.showLogo ?? true;

  ctx.save();
  drawRoundedRectPath(ctx, box.x, box.y, box.size, box.size, cell * 1.4);
  ctx.fillStyle = spec.qrBg;
  ctx.fill();

  const grad = ctx.createLinearGradient(box.x, box.y, box.x + box.size, box.y + box.size);
  grad.addColorStop(0, spec.moduleFgStart);
  grad.addColorStop(1, spec.moduleFgEnd);
  ctx.fillStyle = grad;

  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (!isActiveDataCell(matrix, r, c, count, showLogo)) continue;
      const x = originX + c * cell;
      const y = originY + r * cell;
      if (spec.moduleStyle === 'dots' && !isFinderPatternCell(r, c, count)) {
        ctx.beginPath();
        ctx.arc(x + cell / 2, y + cell / 2, cell * 0.42, 0, Math.PI * 2);
        ctx.fill();
      } else {
        drawRoundedRectPath(
          ctx,
          x + cell * 0.04,
          y + cell * 0.04,
          cell * 0.92,
          cell * 0.92,
          spec.moduleStyle === 'square' ? cell * 0.08 : cell * 0.28,
        );
        ctx.fill();
      }
    }
  }

  if (spec.moduleStyle === 'square') {
    const drawSquareEye = (ex: number, ey: number) => {
      const s = cell * 7;
      ctx.fillStyle = spec.moduleFgStart;
      drawRoundedRectPath(ctx, ex, ey, s, s, cell * 0.45);
      ctx.fill();
      ctx.fillStyle = spec.qrBg;
      drawRoundedRectPath(ctx, ex + cell, ey + cell, s - cell * 2, s - cell * 2, cell * 0.25);
      ctx.fill();
      ctx.fillStyle = spec.moduleFgEnd;
      drawRoundedRectPath(ctx, ex + cell * 2, ey + cell * 2, cell * 3, cell * 3, cell * 0.2);
      ctx.fill();
    };
    drawSquareEye(originX, originY);
    drawSquareEye(originX + (count - 7) * cell, originY);
    drawSquareEye(originX, originY + (count - 7) * cell);
  } else {
    drawLiquidFinderEye(ctx, originX, originY, cell, spec.moduleFgStart, spec.moduleFgEnd);
    drawLiquidFinderEye(
      ctx,
      originX + (count - 7) * cell,
      originY,
      cell,
      spec.moduleFgStart,
      spec.moduleFgEnd,
    );
    drawLiquidFinderEye(
      ctx,
      originX,
      originY + (count - 7) * cell,
      cell,
      spec.moduleFgStart,
      spec.moduleFgEnd,
    );
  }

  if (showLogo) {
    drawCircularStoreBadge(
      ctx,
      originX + (count * cell) / 2,
      originY + (count * cell) / 2,
      Math.max(20, count * cell * 0.115),
      options.storeName,
      options.logoImg,
      ['#4f46e5', '#7c3aed'],
      options.fallbackInitial,
    );
  }
  ctx.restore();
}

function paintStoreQrCard(
  canvas: HTMLCanvasElement,
  options: LiquidStoreQrCardOptions,
  logoImg: HTMLImageElement | null,
): void {
  const templateId = resolveStoreQrTemplateId(options.templateId);
  const spec = QR_THEME_SPECS[templateId];
  const width = 600;
  const height = 650;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  drawRoundedRectPath(ctx, 0, 0, width, height, 28);
  ctx.fillStyle = spec.cardBg;
  ctx.fill();
  ctx.strokeStyle = spec.cardBorder;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  const qrBoxSize = 556;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = 18;
  drawStyledQrMatrix(
    ctx,
    options.url,
    { x: qrBoxX, y: qrBoxY, size: qrBoxSize },
    {
      storeName: options.storeName,
      logoImg,
      showLogo: options.showLogo ?? true,
      quietModules: 1.2,
      templateId,
      spec,
      fallbackInitial: options.fallbackInitial,
    },
  );

  drawRoundedRectPath(ctx, 36, 584, width - 72, 46, 23);
  const pillGrad = ctx.createLinearGradient(36, 584, width - 36, 630);
  pillGrad.addColorStop(0, spec.pillStart);
  pillGrad.addColorStop(1, spec.pillEnd);
  ctx.fillStyle = pillGrad;
  ctx.fill();

  const storeLabel =
    options.storeName.trim() ||
    options.fallbackStoreName?.trim() ||
    i18n.t('store.title');
  const caption = options.subtitle?.trim()
    ? `${storeLabel} · ${options.subtitle.trim()}`
    : storeLabel;
  ctx.fillStyle = spec.captionFg;
  ctx.font = '700 21px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(caption, width / 2, 608, width - 112);
}

/** 按选定店铺二维码模板绘制码阵（默认 qr_liquid_fluid 液态水滴码） */
export function drawTemplateQrMatrix(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: { x: number; y: number; size: number },
  options: LiquidQrMatrixOptions & { templateId?: string | null },
): void {
  const templateId = resolveStoreQrTemplateId(options.templateId);
  const spec = QR_THEME_SPECS[templateId];
  drawStyledQrMatrix(ctx, text, box, { ...options, templateId, spec });
}

/** 按选定店铺二维码模板生成高清二维码卡片 DataURL（含 12 款模板，默认方案 1 液态水滴码） */
export async function renderStoreQrDataUrl(
  options: LiquidStoreQrCardOptions,
): Promise<string> {
  const canvas = document.createElement('canvas');
  const logoImg = await loadCorsSafeImage(options.logoUrl);
  paintStoreQrCard(canvas, options, logoImg);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    paintStoreQrCard(canvas, options, null);
    return canvas.toDataURL('image/png');
  }
}

/** 生成方案 7（液态水滴码）高清店铺二维码卡片 DataURL；若外链 Logo 污染画布则自动回退首字母徽章保证导出成功 */
export async function renderLiquidStoreQrDataUrl(
  options: LiquidStoreQrCardOptions,
): Promise<string> {
  return renderStoreQrDataUrl(options);
}
