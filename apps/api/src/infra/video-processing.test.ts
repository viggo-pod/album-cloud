import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { transcodeVideo } from './video-processing.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('transcodeVideo', () => {
  it('produces an MP4 and WebP poster with fixed codecs and no shell interpolation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'video-processing-test-'));
    temporaryDirectories.push(directory);
    const executable = join(directory, 'fake-ffmpeg');
    await writeFile(
      executable,
      `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const args = process.argv.slice(2);
const output = args.at(-1);
writeFileSync(output, Buffer.from('generated artifact'));
appendFileSync(join(dirname(output), 'arguments.jsonl'), JSON.stringify(args) + '\\n');
`,
    );
    await chmod(executable, 0o755);
    const inputPath = join(directory, 'source ; safe.mp4');
    await writeFile(inputPath, 'input');

    const output = await transcodeVideo(
      inputPath,
      join(directory, 'generated'),
      executable,
    );
    const invocations = (
      await readFile(join(directory, 'generated', 'arguments.jsonl'), 'utf8')
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);

    expect(output.videoPath).toBe(join(directory, 'generated', 'video.mp4'));
    expect(output.posterPath).toBe(join(directory, 'generated', 'poster.webp'));
    expect(invocations).toHaveLength(2);
    expect(invocations[0]).toContain('libx264');
    expect(invocations[0]).toContain('+faststart');
    expect(invocations[0]).toContain(inputPath);
    expect(invocations[1]).toContain('libwebp');
    expect(invocations[1]).toContain(output.videoPath);
  });
});
