import { spawn } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const DEFAULT_FFMPEG_TIMEOUT_MS = 120_000;

function resolveFfmpegTimeoutMs(): number {
  const configured = Number(process.env.FFMPEG_TIMEOUT_MS);
  return Number.isFinite(configured) && configured >= 1_000
    ? Math.floor(configured)
    : DEFAULT_FFMPEG_TIMEOUT_MS;
}

const FFMPEG_TIMEOUT_MS = resolveFfmpegTimeoutMs();

function assertSafeMediaArgPath(targetPath: string, label: string): void {
  if (
    !targetPath ||
    targetPath.startsWith('-') ||
    targetPath.includes('\0')
  ) {
    throw new Error(`Invalid ${label} path`);
  }
}

export interface TranscodedVideo {
  videoPath: string;
  posterPath: string;
}

function runFfmpeg(
  args: string[],
  executable: string,
  timeoutMs = FFMPEG_TIMEOUT_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, timeoutMs);
    timer.unref();
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
    });
    proc.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('ffmpeg execution timed out'));
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`));
      }
    });
  });
}

async function assertOutput(path: string): Promise<void> {
  const output = await stat(path);
  if (!output.isFile() || output.size === 0) {
    throw new Error('ffmpeg produced an empty video artifact');
  }
}

export async function transcodeVideo(
  inputPath: string,
  outputDirectory: string,
  executable = 'ffmpeg',
): Promise<TranscodedVideo> {
  assertSafeMediaArgPath(inputPath, 'input');
  assertSafeMediaArgPath(outputDirectory, 'output directory');
  await mkdir(outputDirectory, { recursive: true });
  const videoPath = join(outputDirectory, 'video.mp4');
  const posterPath = join(outputDirectory, 'poster.webp');
  await runFfmpeg(
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-y',
      '-i',
      inputPath,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      videoPath,
    ],
    executable,
  );
  await assertOutput(videoPath);
  await runFfmpeg(
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-y',
      '-ss',
      '0.1',
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=decrease',
      '-c:v',
      'libwebp',
      '-quality',
      '80',
      posterPath,
    ],
    executable,
  );
  await assertOutput(posterPath);
  return { videoPath, posterPath };
}
