import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKSPACE_PACKAGE_PATHS = [
  'package.json',
  'apps/api/package.json',
  'apps/web/package.json',
  'packages/config/package.json',
  'packages/contracts/package.json',
];

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** 解析标准三段 SemVer 版本号，不合法时直接抛错阻断构建。 */
export function parseSemver(version) {
  const match = SEMVER_RE.exec(String(version).trim());
  if (!match) {
    throw new Error(`Invalid SemVer version: "${version}" (expected x.y.z)`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** 计算递进或显式指定的下一版本号。 */
export function incrementSemver(current, target = 'patch') {
  const [major, minor, patch] = parseSemver(current);
  if (target === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (target === 'minor') return `${major}.${minor + 1}.0`;
  if (target === 'major') return `${major + 1}.0.0`;
  parseSemver(target);
  return target;
}

/** 校验根包与所有工作区子包 package.json 的版本号是否全部一致。 */
export function assertConsistentVersion(rootDir = resolve(import.meta.dirname, '..')) {
  const versions = WORKSPACE_PACKAGE_PATHS.map((relPath) => {
    const absPath = join(rootDir, relPath);
    const pkg = JSON.parse(readFileSync(absPath, 'utf8'));
    const version = String(pkg.version ?? '');
    parseSemver(version);
    return { relPath, version };
  });

  const expected = versions[0].version;
  const mismatch = versions.find((entry) => entry.version !== expected);
  if (mismatch) {
    throw new Error(
      `Workspace version mismatch: ${versions[0].relPath}=${expected}, ${mismatch.relPath}=${mismatch.version}`,
    );
  }
  return expected;
}

/** 统一递进更新根包与全部子包 package.json 的版本号，避免局部遗漏。 */
export function bumpWorkspaceVersions(
  target = 'patch',
  rootDir = resolve(import.meta.dirname, '..'),
) {
  const previous = assertConsistentVersion(rootDir);
  const next = incrementSemver(previous, target);

  for (const relPath of WORKSPACE_PACKAGE_PATHS) {
    const absPath = join(rootDir, relPath);
    const pkg = JSON.parse(readFileSync(absPath, 'utf8'));
    pkg.version = next;
    writeFileSync(absPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  }

  return {
    previous,
    next,
    updatedPaths: [...WORKSPACE_PACKAGE_PATHS],
  };
}

function runCli() {
  const command = process.argv[2] ?? 'check';
  const target = process.argv[3] ?? 'patch';

  if (command === 'check') {
    const version = assertConsistentVersion();
    console.log(`VERSION_OK version=${version}`);
    return;
  }

  if (command === 'bump') {
    const result = bumpWorkspaceVersions(target);
    console.log(`VERSION_BUMPED ${result.previous} -> ${result.next}`);
    return;
  }

  console.error('Usage: node scripts/release-version.mjs [check|bump] [patch|minor|major|x.y.z]');
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
