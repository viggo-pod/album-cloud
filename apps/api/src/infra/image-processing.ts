import sharp from 'sharp';
import { join } from 'node:path';

export const MAX_IMAGE_PIXELS = 40_000_000;

export interface ImageMetadata {
  height: number;
  width: number;
  format: string;
}

export async function readImageMetadata(
  inputPath: string | Buffer,
): Promise<ImageMetadata> {
  const metadata = await sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).metadata();
  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new Error('Image metadata is incomplete');
  }
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new Error('Image pixel limit exceeded');
  }
  return {
    height: metadata.height,
    width: metadata.width,
    format: metadata.format,
  };
}

export async function createImageVariants(
  inputPath: string,
  outputDirectory: string,
): Promise<void> {
  await sharp(inputPath, { limitInputPixels: MAX_IMAGE_PIXELS })
    .resize({
      width: 480,
      height: 480,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toFile(`${outputDirectory}/thumbnail.webp`);
  await sharp(inputPath, { limitInputPixels: MAX_IMAGE_PIXELS })
    .resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 86 })
    .toFile(`${outputDirectory}/medium.webp`);
}

function createWatermarkSvg(
  width: number,
  height: number,
  text: string,
): Buffer {
  const escapedText = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
  const margin = Math.max(8, Math.round(Math.min(width, height) * 0.04));
  const maxFontSize = Math.max(
    6,
    Math.floor((width - margin * 2) / Math.max(1, text.length * 0.7)),
  );
  const fontSize = Math.max(
    6,
    Math.min(48, Math.round(Math.min(width, height) * 0.08), maxFontSize),
  );
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${width - margin}" y="${height - margin}" text-anchor="end" font-family="Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff" stroke="#000" stroke-opacity=".65" stroke-width="${Math.max(1, fontSize / 10)}" paint-order="stroke">${escapedText}</text></svg>`,
  );
}

function dimensionsInside(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxDimension / width, maxDimension / height);
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

export interface ImageExportVariants {
  sourceSize: string;
  medium: string;
  thumbnail: string;
}

export async function createImageExportVariants(
  inputPath: string,
  outputDirectory: string,
  watermarkText?: string,
): Promise<ImageExportVariants> {
  const metadata = await sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).metadata();
  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new Error('Image metadata is incomplete');
  }
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new Error('Image pixel limit exceeded');
  }
  const rotated =
    metadata.orientation !== undefined &&
    metadata.orientation >= 5 &&
    metadata.orientation <= 8;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  const sourceSizeWatermark = watermarkText
    ? createWatermarkSvg(width, height, watermarkText)
    : undefined;
  const mediumSize = dimensionsInside(width, height, 1600);
  const mediumWatermark = watermarkText
    ? createWatermarkSvg(mediumSize.width, mediumSize.height, watermarkText)
    : undefined;
  const thumbnailSize = dimensionsInside(width, height, 480);
  const thumbnailWatermark = watermarkText
    ? createWatermarkSvg(
        thumbnailSize.width,
        thumbnailSize.height,
        watermarkText,
      )
    : undefined;
  const sourceSize = join(outputDirectory, 'source-size.webp');
  const medium = join(outputDirectory, 'medium.webp');
  const thumbnail = join(outputDirectory, 'thumbnail.webp');

  const source = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).rotate();
  if (sourceSizeWatermark) source.composite([{ input: sourceSizeWatermark }]);
  await source.webp({ quality: 90 }).toFile(sourceSize);

  const mediumImage = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .rotate()
    .resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    });
  if (mediumWatermark) mediumImage.composite([{ input: mediumWatermark }]);
  await mediumImage.webp({ quality: 86 }).toFile(medium);

  const thumbnailImage = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .rotate()
    .resize({
      width: 480,
      height: 480,
      fit: 'inside',
      withoutEnlargement: true,
    });
  if (thumbnailWatermark)
    thumbnailImage.composite([{ input: thumbnailWatermark }]);
  await thumbnailImage.webp({ quality: 82 }).toFile(thumbnail);

  return { sourceSize, medium, thumbnail };
}

export interface TextWatermarkOptions {
  text: string;
  position:
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'center-left'
    | 'center'
    | 'center-right'
    | 'bottom-left'
    | 'bottom-center'
    | 'bottom-right';
  opacity: number;
  fontSize: number;
}

function escapeSvgText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** 按九宫格位置生成文字水印 SVG 图层（字号按画面短边等比缩放）。 */
export function createPositionedWatermarkSvg(
  width: number,
  height: number,
  options: TextWatermarkOptions,
): Buffer {
  const margin = Math.max(8, Math.round(Math.min(width, height) * 0.04));
  const scaled = Math.max(
    10,
    Math.round((options.fontSize * Math.min(width, height)) / 800),
  );
  const maxByWidth = Math.floor(
    (width - margin * 2) / Math.max(1, options.text.length * 0.7),
  );
  const fontSize = Math.max(6, Math.min(scaled, maxByWidth));
  const [vertical, horizontal] = (() => {
    if (options.position === 'center') return ['center', 'center'] as const;
    const [v, h] = options.position.split('-') as [string, string];
    return [v, h] as const;
  })();
  const anchor =
    horizontal === 'left' ? 'start' : horizontal === 'right' ? 'end' : 'middle';
  const x =
    horizontal === 'left'
      ? margin
      : horizontal === 'right'
        ? width - margin
        : width / 2;
  const y =
    vertical === 'top'
      ? margin + fontSize
      : vertical === 'bottom'
        ? height - margin
        : height / 2 + fontSize / 3;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff" fill-opacity="${options.opacity}" stroke="#000" stroke-opacity="${options.opacity * 0.65}" stroke-width="${Math.max(1, fontSize / 10)}" paint-order="stroke">${escapeSvgText(options.text)}</text></svg>`,
  );
}

/**
 * 在内存中为原图渲染带文字水印的衍生下载图；不改动存储中的干净原图，
 * 保持原始编码格式（JPEG/PNG/WebP）。
 */
export async function renderWatermarkedImage(
  input: Buffer,
  options: TextWatermarkOptions,
): Promise<{ data: Buffer; contentType: string; extension: string }> {
  const metadata = await sharp(input, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).metadata();
  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new Error('Image metadata is incomplete');
  }
  const rotated =
    metadata.orientation !== undefined &&
    metadata.orientation >= 5 &&
    metadata.orientation <= 8;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  const pipeline = sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS })
    .rotate()
    .composite([
      { input: createPositionedWatermarkSvg(width, height, options) },
    ]);
  if (metadata.format === 'png') {
    return {
      data: await pipeline.png().toBuffer(),
      contentType: 'image/png',
      extension: '.png',
    };
  }
  if (metadata.format === 'webp') {
    return {
      data: await pipeline.webp({ quality: 92 }).toBuffer(),
      contentType: 'image/webp',
      extension: '.webp',
    };
  }
  return {
    data: await pipeline.jpeg({ quality: 92 }).toBuffer(),
    contentType: 'image/jpeg',
    extension: '.jpg',
  };
}
