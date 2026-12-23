import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { DEFAULT_SUMS_FILENAME, writeSha256Sums } from './checksums.mjs';
import {
  assertConsistentVersion,
  bumpWorkspaceVersions,
} from './release-version.mjs';

// 打包纯生产发布物：不包含 e2e / test / playwright / devDependencies 与后端未编译源码
const repoRoot = resolve(import.meta.dirname, '..');

function parseCliArgs() {
  const args = process.argv.slice(2);
  let outRoot = repoRoot;
  let versionTarget = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--out' && args[i + 1]) {
      outRoot = resolve(args[++i]);
    } else if (arg === '--bump' && args[i + 1]) {
      versionTarget = args[++i];
    } else if (arg === '--version' && args[i + 1]) {
      versionTarget = args[++i];
    }
  }
  return { outRoot, versionTarget };
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const EXCLUDED_RUNTIME_SCRIPT_KEYS = new Set([
  'build:e2e',
  'db:generate',
  'dev',
  'e2e:seed',
  'predev',
  'test',
  'typecheck',
]);

function sanitizeManifest(pkgPath) {
  if (!existsSync(pkgPath)) return;
  const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
  delete manifest.devDependencies;
  if (manifest.scripts && typeof manifest.scripts === 'object') {
    for (const key of EXCLUDED_RUNTIME_SCRIPT_KEYS) {
      delete manifest.scripts[key];
    }
  }
  writeFileSync(pkgPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function pruneNonRuntimeFiles(dir, insideNodeModules = false) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nextInModules = insideNodeModules || entry.name === 'node_modules';
      if (
        !insideNodeModules &&
        (entry.name === 'src' ||
          entry.name === 'e2e' ||
          entry.name === 'tests' ||
          entry.name === 'test')
      ) {
        rmSync(full, { recursive: true, force: true });
        continue;
      }
      if (
        nextInModules &&
        (entry.name === 'playwright' ||
          entry.name === 'playwright-core' ||
          entry.name === '@playwright' ||
          entry.name === 'vitest')
      ) {
        rmSync(full, { recursive: true, force: true });
        continue;
      }
      pruneNonRuntimeFiles(full, nextInModules);
      continue;
    }
    if (
      !insideNodeModules &&
      (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) ||
        /^tsconfig(\..+)?\.json$/.test(entry.name) ||
        /^(drizzle|vitest|vite|playwright)\.config(\..+)?\.[cm]?[jt]s$/.test(
          entry.name,
        ) ||
        /^playwright(\..+)?\.(ts|js|mjs)$/.test(entry.name))
    ) {
      rmSync(full, { force: true });
    }
  }
}

function assertCleanRelease(runtimeDir) {
  const stack = [runtimeDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (entry === 'node_modules') continue;
      const st = statSync(full);
      if (st.isDirectory()) {
        stack.push(full);
      } else if (
        /\.tsx?$/.test(entry) ||
        /\bplaywright\b/i.test(entry) ||
        /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry)
      ) {
        throw new Error(`Non-runtime file leaked into release bundle: ${full}`);
      }
    }
  }
}

function dirStats(targetDir) {
  let count = 0;
  let bytes = 0;
  if (!existsSync(targetDir)) return { count, bytes };
  const stack = [targetDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        count += 1;
        bytes += statSync(full).size;
      }
    }
  }
  return { count, bytes };
}

function humanBytes(size) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  for (const unit of units) {
    if (value < 1024 || unit === 'GB') {
      return unit === 'B' ? `${value} B` : `${value.toFixed(1)} ${unit}`;
    }
    value /= 1024;
  }
  return `${value.toFixed(1)} GB`;
}

function listAssets(dirPath, prefix) {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const full = join(dirPath, entry.name);
      const rel = `${prefix}/${relative(dirPath, full).split('\\').join('/')}`;
      return `- \`${rel}\` — ${humanBytes(statSync(full).size)}`;
    });
}

function buildReleaseManifest(outDir, version) {
  const sections = [
    ['runtime/api', '编译后的 Node 后端运行态及生产依赖（无未编译源码与测试）'],
    ['runtime/web/public', '用户端 Vite 静态构建产物（含 PWA 图标与 Service Worker）'],
    ['runtime/web/admin', '商家后台 Vite 静态构建产物'],
    ['deploy', 'Docker Compose 生产编排、Nginx 网关模板、备份与部署脚本'],
  ];

  const rows = [];
  let totalFiles = 0;
  let totalBytes = 0;
  for (const [rel, purpose] of sections) {
    const { count, bytes } = dirStats(join(outDir, rel));
    if (count === 0) continue;
    totalFiles += count;
    totalBytes += bytes;
    rows.push(`| \`${rel}/\` | ${purpose} | ${count} | ${humanBytes(bytes)} |`);
  }

  const publicAssets = listAssets(
    join(outDir, 'runtime/web/public/assets'),
    'runtime/web/public/assets',
  );
  const adminAssets = listAssets(
    join(outDir, 'runtime/web/admin/assets'),
    'runtime/web/admin/assets',
  );

  const manifestLines = [
    `# 发布清单 · album-cloud v${version}`,
    '',
    `> 交付版本号 **v${version}**`,
    '',
    '## 一、运行态交付范围',
    '',
    '| 路径 | 用途 | 文件数 | 大小 |',
    '|:---|:---|---:|---:|',
    ...rows,
    '',
    `**主运行态合计**：${totalFiles} 个文件，${humanBytes(totalBytes)}。`,
    '',
    '## 二、不包含内容（保留于源码仓库）',
    '',
    '- `apps/*/src`、`packages/*/src`、`e2e/`、`playwright*`、`devDependencies`',
    '- `data/`、`backups/`、`.env`、`deploy/.env`（运行时持久化卷与密钥由目标环境单独维护）',
    '',
    '## 三、前端静态资源明细',
    '',
    ...[...publicAssets, ...adminAssets],
    '',
    '## 四、完整性校验',
    '',
    `同目录 \`${DEFAULT_SUMS_FILENAME}\` 记录发布包受控文件的 SHA-256 摘要：`,
    '',
    '```bash',
    `sha256sum -c ${DEFAULT_SUMS_FILENAME}`,
    '```',
    '',
    `部署脚本 \`bash deploy/deploy.sh\` 会在检测到 \`${DEFAULT_SUMS_FILENAME}\` 时自动执行校验，全部 \`OK\` 后再启动容器。`,
    '',
  ];
  return manifestLines.join('\n');
}

const { outRoot, versionTarget } = parseCliArgs();
const version = versionTarget
  ? bumpWorkspaceVersions(versionTarget, repoRoot).next
  : assertConsistentVersion(repoRoot);

const runtimeDir = join(outRoot, 'runtime');
const runtimeApiDir = join(runtimeDir, 'api');
const runtimeWebDir = join(runtimeDir, 'web');

// 1. 仅编译生产环境包（排除 E2E 入口与测试代码）
run('pnpm', [
  '--filter',
  '@album-cloud/config',
  '--filter',
  '@album-cloud/contracts',
  'run',
  'build',
]);
run('pnpm', ['--filter', '@album-cloud/api', 'run', 'build']);
run('pnpm', ['--filter', '@album-cloud/web', 'run', 'build']);

// 2. 导出无 devDependencies 的 API 运行时并清理残留源码、测试脚本
rmSync(runtimeDir, { recursive: true, force: true });
mkdirSync(runtimeWebDir, { recursive: true });
run('pnpm', [
  '--filter',
  '@album-cloud/api',
  'deploy',
  '--prod',
  runtimeApiDir,
]);

// 确保本地迁移脚本同步到 runtime/api/dist/db/migrations
const migrationsSrc = join(repoRoot, 'apps/api/src/db/migrations');
const migrationsDest = join(runtimeApiDir, 'dist/db/migrations');
rmSync(migrationsDest, { recursive: true, force: true });
mkdirSync(migrationsDest, { recursive: true });
cpSync(migrationsSrc, migrationsDest, { recursive: true });

pruneNonRuntimeFiles(runtimeApiDir);
sanitizeManifest(join(runtimeApiDir, 'package.json'));
sanitizeManifest(
  join(runtimeApiDir, 'node_modules/@album-cloud/config/package.json'),
);
sanitizeManifest(
  join(runtimeApiDir, 'node_modules/@album-cloud/contracts/package.json'),
);

// 3. 拷贝前端静态产物
cpSync(join(repoRoot, 'apps/web/dist/public'), join(runtimeWebDir, 'public'), {
  recursive: true,
});
cpSync(join(repoRoot, 'apps/web/dist/admin'), join(runtimeWebDir, 'admin'), {
  recursive: true,
});

assertCleanRelease(runtimeDir);

// 4. 若输出到独立发布目录，同步纯生产 deploy 文件、发布清单与 SHA256SUMS.txt
if (outRoot !== repoRoot) {
  mkdirSync(join(outRoot, 'backups'), { recursive: true });
  mkdirSync(join(outRoot, 'data/postgres'), { recursive: true });
  mkdirSync(join(outRoot, 'data/media'), { recursive: true });
  const deployOut = join(outRoot, 'deploy');
  mkdirSync(deployOut, { recursive: true });
  for (const file of [
    'compose.yaml',
    'deploy.sh',
    'Dockerfile.api',
    'Dockerfile.web',
    'nginx.conf',
  ]) {
    cpSync(join(repoRoot, 'deploy', file), join(deployOut, file));
  }
  if (existsSync(join(repoRoot, 'deploy/backup'))) {
    cpSync(join(repoRoot, 'deploy/backup'), join(deployOut, 'backup'), {
      recursive: true,
    });
  }
  if (existsSync(join(repoRoot, 'deploy/cloudflare-r2-worker'))) {
    cpSync(
      join(repoRoot, 'deploy/cloudflare-r2-worker'),
      join(deployOut, 'cloudflare-r2-worker'),
      { recursive: true },
    );
  }
  if (existsSync(join(repoRoot, '.dockerignore'))) {
    cpSync(join(repoRoot, '.dockerignore'), join(outRoot, '.dockerignore'));
  }

  const manifestPath = join(outRoot, 'MANIFEST.md');
  writeFileSync(manifestPath, buildReleaseManifest(outRoot, version), 'utf8');
  chmodSync(manifestPath, 0o644);

  const { count } = writeSha256Sums({
    rootDir: outRoot,
    mode: 'release',
    outFile: join(outRoot, DEFAULT_SUMS_FILENAME),
  });
  console.log(
    `RELEASE_PACK_OK version=v${version} out=${outRoot} checksums=${count}`,
  );
} else {
  // 开发仓库原地打包时在 runtime/ 内落盘清单，避免干扰源码根 SHA256SUMS.txt
  const { count } = writeSha256Sums({
    rootDir: runtimeDir,
    mode: 'release',
    outFile: join(runtimeDir, DEFAULT_SUMS_FILENAME),
  });
  console.log(
    `RELEASE_PACK_OK version=v${version} out=${outRoot} runtime_checksums=${count}`,
  );
}
