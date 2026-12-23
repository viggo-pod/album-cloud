import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SUMS_FILENAME = 'SHA256SUMS.txt';

// 源码仓库校验排除：依赖、编译产物、运行态数据、环境密钥与测试缓存不纳入校验
const SOURCE_EXCLUDE_DIRS = new Set([
  '.git',
  '.serena',
  '.codebase-memory',
  'node_modules',
  'dist',
  'runtime',
  'coverage',
  'data',
  'backups',
  'playwright-report',
  'test-results',
]);

// 发布包校验排除：持久化数据目录与生产现场独立的 .env 配置不纳入静态指纹
const RELEASE_EXCLUDE_TOP_DIRS = new Set(['data', 'backups']);
const IGNORED_FILE_NAMES = new Set([
  '.env',
  '.DS_Store',
  'compose.local.yaml',
  DEFAULT_SUMS_FILENAME,
]);
const CHUNK_BYTES = 1 << 20;

/** 按 1 MiB 分块计算文件 SHA-256 十六进制摘要，控制大文件内存占用。 */
export function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  try {
    let bytesRead = 0;
    while ((bytesRead = readSync(fd, buffer, 0, CHUNK_BYTES, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function toPosixRel(rootDir, absPath) {
  return relative(rootDir, absPath).split('\\').join('/');
}

function isIgnoredSourceEntry(name, isDir) {
  if (isDir) return SOURCE_EXCLUDE_DIRS.has(name);
  if (IGNORED_FILE_NAMES.has(name)) return true;
  if (name.startsWith('.env.') && name !== '.env.example') return true;
  if (name.endsWith('.tsbuildinfo') || name.endsWith('.old')) return true;
  return false;
}

function isIgnoredReleaseEntry(relPosix, name, isDir) {
  const topSegment = relPosix.split('/')[0];
  if (isDir) return RELEASE_EXCLUDE_TOP_DIRS.has(topSegment) || name === '.git';
  if (IGNORED_FILE_NAMES.has(name)) return true;
  if (name.endsWith('.old')) return true;
  if (relPosix === 'deploy/.env' || name.startsWith('.env.')) return true;
  return false;
}

/** 递归收集受控文件列表，并按 POSIX 相对路径字典序稳定排序。 */
export function collectControlledFiles(rootDir, mode = 'source') {
  const absRoot = resolve(rootDir);
  const collected = [];

  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const relPosix = toPosixRel(absRoot, fullPath);
      const isDir = entry.isDirectory();
      const ignored =
        mode === 'release'
          ? isIgnoredReleaseEntry(relPosix, entry.name, isDir)
          : isIgnoredSourceEntry(entry.name, isDir);
      if (ignored) continue;
      if (isDir) {
        walk(fullPath);
      } else if (entry.isFile()) {
        collected.push({ absPath: fullPath, relPosix });
      }
    }
  }

  walk(absRoot);
  return collected.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
}

/** 参照 package_release.py 输出兼容 `sha256sum -c` 的标准校验清单文件。 */
export function writeSha256Sums({
  rootDir,
  mode = 'source',
  outFile = join(rootDir, DEFAULT_SUMS_FILENAME),
}) {
  const absRoot = resolve(rootDir);
  const files = collectControlledFiles(absRoot, mode);
  const lines = files.map((file) => `${sha256File(file.absPath)}  ${file.relPosix}`);
  const content = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  writeFileSync(outFile, content, 'utf8');
  chmodSync(outFile, 0o644);
  return { count: files.length, outFile };
}

/** 解析 SHA256SUMS.txt 并逐条校验文件哈希；strict 模式下同步拦截清单外未登记文件。 */
export function verifySha256Sums({
  rootDir,
  mode = 'source',
  sumsFile = join(rootDir, DEFAULT_SUMS_FILENAME),
  strict = true,
}) {
  const absRoot = resolve(rootDir);
  if (!existsSync(sumsFile)) {
    throw new Error(`Missing checksum file: ${sumsFile}`);
  }
  const rawLines = readFileSync(sumsFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);

  const expectedEntries = new Map();
  const mismatches = [];
  const missing = [];

  for (const line of rawLines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) {
      throw new Error(`Malformed SHA256SUMS line: "${line}"`);
    }
    const [, expectedHash, relPosix] = match;
    expectedEntries.set(relPosix, expectedHash);
    const absPath = resolve(absRoot, relPosix);
    if (!existsSync(absPath)) {
      missing.push(relPosix);
      continue;
    }
    const actualHash = sha256File(absPath);
    if (actualHash !== expectedHash) {
      mismatches.push({ relPosix, expectedHash, actualHash });
    }
  }

  const untracked = [];
  if (strict) {
    for (const file of collectControlledFiles(absRoot, mode)) {
      if (!expectedEntries.has(file.relPosix)) {
        untracked.push(file.relPosix);
      }
    }
  }

  return {
    ok: missing.length === 0 && mismatches.length === 0 && untracked.length === 0,
    total: expectedEntries.size,
    missing,
    mismatches,
    untracked,
  };
}

function parseFlag(args, flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

function runCli() {
  const [, , command = 'verify', ...rest] = process.argv;
  const repoRoot = resolve(import.meta.dirname, '..');
  const rootDir = resolve(parseFlag(rest, '--root', repoRoot));
  const mode = parseFlag(rest, '--mode', 'source');
  const sumsFile = resolve(parseFlag(rest, '--file', join(rootDir, DEFAULT_SUMS_FILENAME)));

  if (command === 'generate') {
    const { count, outFile } = writeSha256Sums({ rootDir, mode, outFile: sumsFile });
    console.log(`SHA256SUMS_GENERATED file=${outFile} files=${count} mode=${mode}`);
    return;
  }

  if (command === 'verify') {
    const strict = !rest.includes('--no-strict');
    const result = verifySha256Sums({ rootDir, mode, sumsFile, strict });
    if (!result.ok) {
      console.error('SHA256SUMS verification failed:');
      for (const path of result.missing) console.error(`  MISSING: ${path}`);
      for (const item of result.mismatches) {
        console.error(`  MODIFIED: ${item.relPosix} (expected ${item.expectedHash}, got ${item.actualHash})`);
      }
      for (const path of result.untracked) console.error(`  UNTRACKED: ${path}`);
      process.exitCode = 1;
      return;
    }
    console.log(`SHA256SUMS_OK files=${result.total} mode=${mode}`);
    return;
  }

  console.error('Usage: node scripts/checksums.mjs [generate|verify] [--root dir] [--mode source|release] [--file path] [--no-strict]');
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
