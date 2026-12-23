import { expect, type Page, type TestInfo } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const productAssets = [
  'sage-knit.png',
  'tan-crossbody.png',
  'ceramic-tea.png',
  'cream-runner.png',
].map((name) =>
  readFileSync(resolve(process.cwd(), 'e2e/fixtures/products', name)),
);
const productAssetNames = [
  'sage-knit',
  'tan-crossbody',
  'ceramic-tea',
  'cream-runner',
];

function crc32(input: Buffer): number {
  let value = 0xffffffff;
  for (const byte of input) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
  }
  return (value ^ 0xffffffff) >>> 0;
}

function pngWithMarker(marker: string, base: Buffer): Buffer {
  const data = Buffer.from(`e2e\0${marker}`);
  const type = Buffer.from('tEXt');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  type.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length);
  return Buffer.concat([base.subarray(0, -12), chunk, base.subarray(-12)]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function similarityPngBase(): Buffer {
  const width = 32;
  const height = 32;
  const rowLength = 1 + width * 3;
  const pixels = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    pixels[y * rowLength] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = y * rowLength + 1 + x * 3;
      const dark = x >= width / 2;
      pixels[offset] = dark ? 28 : 238;
      pixels[offset + 1] = dark ? 92 : 194;
      pixels[offset + 2] = dark ? 140 : 72;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function similarityUploadFiles(suffix: string) {
  const base = similarityPngBase();
  return ['source', 'candidate'].map((name) => ({
    name: `similar-shared-${suffix}-${name}.png`,
    mimeType: 'image/png',
    buffer: pngWithMarker(`${name}-${suffix}`, base),
  }));
}

export function uploadFiles(testInfo: TestInfo, count = 20, markerSuffix = '') {
  return Array.from({ length: count }, (_, index) => ({
    name: `${productAssetNames[index % productAssetNames.length]}-${String(index + 1).padStart(2, '0')}.png`,
    mimeType: 'image/png',
    buffer: pngWithMarker(
      `${testInfo.project.name}-${index + 1}${markerSuffix}`,
      productAssets[index % productAssets.length],
    ),
  }));
}

export async function expectProductImagesLoaded(page: Page) {
  const images = page.locator('img');
  await images.evaluateAll((nodes) => {
    for (const image of nodes) {
      if (image instanceof HTMLImageElement) image.loading = 'eager';
    }
  });
  await expect
    .poll(() =>
      images.evaluateAll(
        (nodes) =>
          nodes.length > 0 &&
          nodes.every(
            (node) =>
              node instanceof HTMLImageElement &&
              node.complete &&
              node.naturalWidth > 32 &&
              node.naturalHeight > 32,
          ),
      ),
    )
    .toBe(true);
}

export async function expectNoHorizontalOverflow(page: Page) {
  const fitsViewport = await page.evaluate(
    () =>
      Math.max(
        document.documentElement.scrollWidth,
        document.body.scrollWidth,
      ) <= window.innerWidth,
  );
  expect(fitsViewport).toBe(true);
}

export const e2eAdminEmail =
  process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@example.com';
export const e2eAdminPassword =
  process.env.E2E_ADMIN_PASSWORD ?? 'e2e-password-12345';
