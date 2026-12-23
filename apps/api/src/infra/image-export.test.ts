import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import { createImageExportVariants } from './image-processing.js';

describe('image export variants', () => {
  it('creates source-size, medium and thumbnail WebP files without replacing the source', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'media-export-test-'));
    const inputPath = join(directory, 'source.png');
    const plainDirectory = join(directory, 'plain');
    const markedDirectory = join(directory, 'marked');
    await mkdir(plainDirectory);
    await mkdir(markedDirectory);
    try {
      await sharp({
        create: {
          width: 2400,
          height: 1200,
          channels: 3,
          background: '#e53935',
        },
      })
        .png()
        .toFile(inputPath);
      const originalBytes = await readFile(inputPath);
      const plain = await createImageExportVariants(inputPath, plainDirectory);
      const marked = await createImageExportVariants(
        inputPath,
        markedDirectory,
        'Watermark <Store> & Co',
      );

      const [sourceMetadata, mediumMetadata, thumbnailMetadata] =
        await Promise.all([
          sharp(plain.sourceSize).metadata(),
          sharp(plain.medium).metadata(),
          sharp(plain.thumbnail).metadata(),
        ]);
      expect(sourceMetadata).toMatchObject({
        format: 'webp',
        width: 2400,
        height: 1200,
      });
      expect(mediumMetadata).toMatchObject({
        format: 'webp',
        width: 1600,
        height: 800,
      });
      expect(thumbnailMetadata).toMatchObject({
        format: 'webp',
        width: 480,
        height: 240,
      });

      const [plainPixels, markedPixels] = await Promise.all([
        sharp(plain.sourceSize)
          .extract({ left: 1800, top: 900, width: 600, height: 300 })
          .raw()
          .toBuffer(),
        sharp(marked.sourceSize)
          .extract({ left: 1800, top: 900, width: 600, height: 300 })
          .raw()
          .toBuffer(),
      ]);
      expect(
        plainPixels.reduce(
          (different, value, index) =>
            different + Number(value !== markedPixels[index]),
          0,
        ),
      ).toBeGreaterThan(0);
      expect(await readFile(inputPath)).toEqual(originalBytes);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 15000);

  it('rejects images above the configured pixel limit before generating variants', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'media-export-limit-'));
    const inputPath = join(directory, 'oversized.svg');
    await writeFile(
      inputPath,
      '<svg xmlns="http://www.w3.org/2000/svg" width="6500" height="6500"/>',
    );
    try {
      await expect(
        createImageExportVariants(inputPath, directory),
      ).rejects.toThrow(/pixel limit/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 15000);
});
