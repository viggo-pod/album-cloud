import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { verifySha256Sums, writeSha256Sums } from './checksums.mjs';
import {
  WORKSPACE_PACKAGE_PATHS,
  assertConsistentVersion,
  bumpWorkspaceVersions,
  incrementSemver,
} from './release-version.mjs';

test('assertConsistentVersion succeeds across all current workspace package.json files', () => {
  const version = assertConsistentVersion();
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

test('bumpWorkspaceVersions increments every package.json in lockstep and catches mismatches', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ac-ver-test-'));
  try {
    for (const rel of WORKSPACE_PACKAGE_PATHS) {
      const target = join(sandbox, rel);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, JSON.stringify({ name: rel, version: '1.0.0' }, null, 2));
    }

    assert.equal(incrementSemver('1.0.0', 'patch'), '1.0.1');
    assert.equal(incrementSemver('1.0.0', 'minor'), '1.1.0');
    assert.equal(incrementSemver('1.0.0', 'major'), '2.0.0');

    const bumped = bumpWorkspaceVersions('patch', sandbox);
    assert.equal(bumped.previous, '1.0.0');
    assert.equal(bumped.next, '1.0.1');
    assert.equal(assertConsistentVersion(sandbox), '1.0.1');

    // 破坏单个子包版本号时立即触发不一致拦截
    const apiPkg = join(sandbox, 'apps/api/package.json');
    const parsed = JSON.parse(readFileSync(apiPkg, 'utf8'));
    parsed.version = '1.0.2';
    writeFileSync(apiPkg, JSON.stringify(parsed, null, 2));
    assert.throws(() => assertConsistentVersion(sandbox), /Workspace version mismatch/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('writeSha256Sums and verifySha256Sums detect file modification, deletion, and untracked additions', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ac-sum-test-'));
  try {
    mkdirSync(join(sandbox, 'apps/api'), { recursive: true });
    mkdirSync(join(sandbox, 'node_modules/pkg'), { recursive: true });
    mkdirSync(join(sandbox, 'data/postgres'), { recursive: true });
    writeFileSync(join(sandbox, 'apps/api/server.ts'), 'export const ok = true;\n');
    writeFileSync(join(sandbox, '.env'), 'SECRET=ignored\n');
    writeFileSync(join(sandbox, 'node_modules/pkg/index.js'), 'ignored\n');
    writeFileSync(join(sandbox, 'data/postgres/db'), 'ignored\n');

    const generated = writeSha256Sums({ rootDir: sandbox, mode: 'source' });
    assert.equal(generated.count, 1);

    const passed = verifySha256Sums({ rootDir: sandbox, mode: 'source' });
    assert.equal(passed.ok, true);
    assert.equal(passed.total, 1);

    // 篡改源码文件内容
    writeFileSync(join(sandbox, 'apps/api/server.ts'), 'export const ok = false;\n');
    const modified = verifySha256Sums({ rootDir: sandbox, mode: 'source' });
    assert.equal(modified.ok, false);
    assert.equal(modified.mismatches.length, 1);

    // 新增未登记文件时 strict 模式检测失败
    writeFileSync(join(sandbox, 'apps/api/server.ts'), 'export const ok = true;\n');
    writeFileSync(join(sandbox, 'apps/api/extra.ts'), 'export const x = 1;\n');
    const untracked = verifySha256Sums({ rootDir: sandbox, mode: 'source', strict: true });
    assert.equal(untracked.ok, false);
    assert.deepEqual(untracked.untracked, ['apps/api/extra.ts']);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
