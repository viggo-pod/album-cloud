<div align="center">

# 🖼️ album-cloud

自己部署的单站云相册，微购相册（wegooooo.com）风格的轻量开源版，不含电商，访客也不用注册。

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/viggo-pod/album-cloud)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-cloud/pulls)

**[简体中文](README-zh.md) · [English](README.md)**

</div>

**album-cloud** 是一个**移动端优先**、只做相册展示的开源工具，参考了 [微购相册](https://www.wegooooo.com/)（wegooooo.com）的浏览体验，去掉了商品、定价和下单这些电商功能。主要面向手机浏览和操作，桌面浏览器虽然能用，但不是重点方向。访客打开就能按目录和瀑布流看图，不用登录注册；后台支持批量传图、按需加动态水印、接 S3 / Cloudflare R2 存储，以及自动转码和清理过期文件。

> **移动端优先说明**：公开相册和管理后台都是按手机端体验来做的，桌面端只是顺带兼容，不是主要方向。独立桌面端属于后续计划（见下方 Roadmap）。

---

## 界面预览

| 公开目录（移动端） | 公开相册（移动端 · 深色） | 本地收藏（移动端） |
| :---: | :---: | :---: |
| ![公开目录移动端](docs/screenshots/zh/public-directory-mobile.png) | ![公开相册移动端深色](docs/screenshots/zh/public-album-mobile.png) | ![本地收藏移动端](docs/screenshots/zh/public-favorites-mobile.png) |

| 后台登录（移动端） | 后台目录管理（移动端 · 深色） | 素材库（移动端） | 管理中心（移动端 · 深色） |
| :---: | :---: | :---: | :---: |
| ![后台登录移动端](docs/screenshots/zh/admin-login-mobile.png) | ![后台目录管理移动端深色](docs/screenshots/zh/admin-directory-mobile.png) | ![素材库移动端](docs/screenshots/zh/admin-media-mobile.png) | ![管理中心移动端深色](docs/screenshots/zh/admin-me-mobile.png) |

**公开目录（桌面端 · 深色）**

![公开目录桌面端深色](docs/screenshots/zh/public-directory-desktop.png)

---

## 主要功能

- **公开访客端**：多级目录树和瀑布流相册、图片/视频灯箱预览、原图下载（可选内存动态水印）、本地收藏与浏览历史、短链跳转（`/to?code=<code>`）、海报分享、新相册 Web Push 提醒，以及中英文切换。
- **管理后台**：用自定义的 6 位 Base62 路径访问（`/<ADMIN_ENTRY_CODE>/login`），支持目录和相册增删改、批量上传与排序、回收站（恢复或彻底删除）、社交与联系方式、站点信息和隐私/条款页面配置。
- **后台任务和自动清理**：独立的 `task-worker` 与 `lifecycle` 进程负责视频转码、过期清理、无用文件回收、翻译、飞书通知、Google Drive 备份和 Web Push 推送。
- **存储方式灵活**：默认存本地磁盘，也可以切到 S3 兼容存储或 Cloudflare R2（可选配 `deploy/cloudflare-r2-worker/` 代理）；加过水印的文件不会同步到 `public/`。
- **PWA 支持**：自带 `manifest.webmanifest`（后台 manifest 放在 `/<ADMIN_ENTRY_CODE>/manifest.webmanifest`，不会暴露入口码）和 Service Worker，只缓存静态资源和页面外壳，不缓存接口数据、登录态和图片视频。
- **数据库初始化（单文件）**：所有表都放在一个可重复执行的迁移文件里（`apps/api/src/db/migrations/0000_baseline.sql`，20 张表、18 个枚举；新建相册默认 `status = 'published'`、`visibility = 'public'`）。

---

## 整体结构

```mermaid
flowchart TD
    V[访客 / 管理员浏览器] --> N["Nginx 反向代理 (SPA / 限流 / /api 转发)"]
    N -->|静态资源与页面外壳| W["前台与后台双入口 SPA"]
    N -->|/api, /health, /media, /to| A[Fastify API 服务]
    A --> P[(PostgreSQL 17)]
    A --> S["本地 / S3 / Cloudflare R2 存储"]
    A -->|投递任务| Q[任务与清理队列]
    Q --> TW["task-worker (转码 / 推送 / 翻译 / 备份)"]
    Q --> LW["lifecycle-worker (过期 / 垃圾回收 / 清理)"]
    TW --> S
    LW --> S
```

### 1. 前台与后台两个前端入口
- **前台 SPA**（`apps/web/public/App.tsx`）：
  - 正式路由：`/`、`/folders/:slug`、`/albums/:slug`、`/albums/:slug?photo=:mediaId`、`/favorites`、`/history`、`/to?code=<code>`（短链入口）、`/unavailable`、`/privacy-policy`、`/terms-of-service`
  - 自动跳转：`/privacy` → `/privacy-policy`、`/terms` → `/terms-of-service`、`/albums/:slug/photo/:mediaId` → `/albums/:slug?photo=:mediaId`
- **后台 SPA**（`apps/web/admin/App.tsx`）：
  - `/<ADMIN_ENTRY_CODE>/login`、`/<ADMIN_ENTRY_CODE>`、`/<ADMIN_ENTRY_CODE>/folders/:id`、`/<ADMIN_ENTRY_CODE>/albums/:id`、`/<ADMIN_ENTRY_CODE>/media`、`/<ADMIN_ENTRY_CODE>/recycle-bin`、`/<ADMIN_ENTRY_CODE>/me`

### 2. API 与接口清单
- 后端用 Fastify + PostgreSQL 17；完整接口清单见 `packages/contracts/src/api-manifest.ts`。
- `/health/ready` 会等 PostgreSQL 连通后才返回就绪。

### 3. 常用 CLI 脚本
在 `apps/api` 编译完之后运行（也可以在仓库根目录跑 `pnpm --filter @album-cloud/api <script>`）：
- `node dist/db/migrate.js`（`db:migrate`）：执行 `0000_baseline.sql`（需要 `DATABASE_URL`）。
- `node dist/cli/init-store.js`（`store:init`）：创建默认单站记录（需要 `DATABASE_URL`、`SITE_NAME`）。
- `node dist/cli/task-worker.js`（`task:worker`）：启动后台任务 Worker。
- `LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js --dry-run | --execute`：预演或正式执行过期相册与无用文件清理（必须带上 `LIFECYCLE_ENABLED=1` 以及 `--dry-run` 或 `--execute`）。

### 4. 反向代理提醒
`deploy/nginx.conf` 默认会在内网/Cloudflare CIDR 下信任 `CF-Connecting-IP` 来取真实访客 IP。如果你前面接的是**非 Cloudflare** 反代（比如 Caddy、Traefik 或宿主机 Nginx），记得在前面抹掉或重写 `CF-Connecting-IP`，或者把 `deploy/nginx.conf` 里的私网 `set_real_ip_from` 删掉，免得别人伪造请求头绕过限流。

---

## 环境要求与配置

### 环境要求
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose（容器部署和跑 E2E 用）
- `ffmpeg`（本地跑视频转码时可选；Docker 镜像里已经装好）

### 关于密钥和配置
仓库里**没有任何真实域名、账号、密码、密钥、Webhook 或第三方凭证**。启动前先复制模板，填上你自己的配置：

```bash
# 本地开发
cp .env.example .env

# 生产部署
cp deploy/.env.example deploy/.env
```

### 必填变量（`packages/config` 启动时校验）

| 变量名 | 用途 | 要求 / `deploy/deploy.sh` 行为 |
| :--- | :--- | :--- |
| `APP_ORIGIN` | 前端完整访问地址 | 公网部署必填（如 `https://album.example.com`，不能填 `localhost`/`example.*`） |
| `PUBLIC_BASE_URL` | 生成分享链接和短链的公网地址 | 公网部署必填（如 `https://album.example.com`） |
| `POSTGRES_DB` | PostgreSQL 数据库名 | 默认 `album_cloud` |
| `POSTGRES_USER` | PostgreSQL 用户名 | 默认 `album`（本地示例 `app`） |
| `POSTGRES_PASSWORD` | PostgreSQL 密码 | 强随机密码（`deploy/deploy.sh` 留空会自动生成） |
| `DATABASE_URL` | PostgreSQL 连接串 | 本地必填；Compose 会自动拼 |
| `SESSION_SECRET` | 会话签名密钥 | 至少 32 位随机字符（`deploy/deploy.sh` 留空会自动生成） |
| `ADMIN_ENTRY_CODE` | 后台登录入口前缀（6 位 Base62） | 公网建议随机生成（`deploy/deploy.sh` 留空会自动生成；手动构建 `Dockerfile.web` 时要传 `--build-arg VITE_ADMIN_ENTRY_CODE=...`） |
| `ADMIN_EMAIL` | 管理员登录邮箱 | 公网部署填真实邮箱（不能用 `.local`/`example.*`） |
| `ADMIN_PASSWORD` | 管理员登录密码 | 至少 12 位强密码（`deploy/deploy.sh` 留空会自动生成；改完重建 `api` 生效） |
| `SITE_NAME` | 站点名称 | 必填（如 `"My Album"`） |
| `MEDIA_ROOT` | 本地媒体目录 | 本地必填（如 `./data/media`）；Compose 固定为 `/data/media` |
| `COOKIE_SECURE` | Cookie 是否仅限 HTTPS | 本地/HTTP 填 `false`，线上 HTTPS 填 `true`（`deploy/deploy.sh` 可自动判断） |
| `MAX_UPLOAD_BYTES` | 单文件上传上限（字节） | 必填正整数（如 `134217728`） |
| `LOG_LEVEL` | 日志级别 | 必填（`fatal`/`error`/`warn`/`info`/`debug`/`trace`） |

### 可选功能（留空就关闭）

| 模块 | 变量名 | 说明 |
| :--- | :--- | :--- |
| 额外允许的跨域来源 | `ALLOWED_ORIGINS` | 英文逗号分隔；不填就只认 `APP_ORIGIN` |
| S3 / Cloudflare R2 存储 | `STORAGE_DRIVER=s3`、`S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`S3_FORCE_PATH_STYLE` | 默认 `local`。通用 S3 的 `S3_REGION` 默认 `us-east-1`，Cloudflare R2 用 `auto`（`deploy/.env.example` 默认 `auto`）。开启 `s3` 时 `S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 都要填 |
| R2 公网 Worker 代理 | `R2_PUBLIC_WORKER_ORIGIN`、`R2_PRESIGNED_URL_TTL_SECONDS` | 详见 `deploy/cloudflare-r2-worker/README.md` 和 `wrangler.toml.example`；加过水印的文件不会同步到 `public/` |
| Cloudflare 缓存清理 | `CLOUDFLARE_ZONE_ID`、`CLOUDFLARE_PURGE_TOKEN` | **两个要一起填** |
| Web Push 订阅提醒 | `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`、`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **4 个要一起填**（`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` 为 32 字节 base64url，共 43 字符）；`deploy/deploy.sh` 留空会自动生成一整套 |
| 自动翻译 | `TRANSLATION_PROVIDER`、`GOOGLE_TRANSLATE_API_KEY`、`TRANSLATION_MONTHLY_CHAR_LIMIT`、`TRANSLATION_API_URL`、`TRANSLATION_API_KEY`、`TRANSLATION_API_REGION` | 支持 `google` 或 `azure` |
| 飞书通知 Webhook | `FEISHU_WEBHOOK_URL`、`FEISHU_WEBHOOK_SECRET` | 只放行飞书官方 HTTPS Webhook 域名 |
| Google Drive 备份 | `GDRIVE_BACKUP_ENABLED`、`GDRIVE_FOLDER_ID`、`GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`、`GDRIVE_SERVICE_ACCOUNT_KEY_FILE`、`GDRIVE_OAUTH_CLIENT_ID`、`GDRIVE_OAUTH_CLIENT_SECRET`、`GDRIVE_OAUTH_REFRESH_TOKEN` | 服务账号（固定请求 `https://oauth2.googleapis.com/token`）或 OAuth 二选一 |
| 端口、备份与任务参数 | `HTTP_PORT`（默认 `18080`）、`LIFECYCLE_INTERVAL_SECONDS`（默认 `3600`）、`BACKUP_DIR`、`BACKUP_RCLONE_REMOTE`、`BACKUP_R2_RCLONE_SOURCE`、`BACKUP_SYNC_CMD`、`BACKUP_LATEST_MANIFEST`、`FFMPEG_TIMEOUT_MS`、`TASK_WORKER_ID`、`TASK_LEASE_MS` | 备份变量做法见 `deploy/backup/restore.md` |
| 隐私与条款信息 | 在后台「我的 / 站点设置」及 `INFRA_PROVIDER_NAME`、`STORAGE_PROVIDER_NAME` 填写 | 用来替换《隐私政策》和《服务条款》里的站长/公司名、联系邮箱和地址占位符 |

---

## 快速开始

### 本地开发

```bash
cp .env.example .env
# 按上表把 .env 里的必填项补齐

pnpm install
pnpm dev
```

Vite 开发服务器默认把 `/api`、`/health`、`/media` 转发到 `http://127.0.0.1:3000`（可以用 `VITE_API_PROXY_TARGET` 改）。

### Docker Compose（推荐用部署脚本）

```bash
cp deploy/.env.example deploy/.env
# 编辑 deploy/.env，填上 APP_ORIGIN、PUBLIC_BASE_URL、SITE_NAME、ADMIN_EMAIL 等必填项

# 正式公网部署（会检查域名不能是本地地址、邮箱真实且存储端点为 HTTPS）
bash deploy/deploy.sh --env-file deploy/.env

# 本机回环测试
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose（手动）

默认 Compose 项目名统一为 `album-cloud-prod`（和 `deploy/deploy.sh`、`deploy/backup/backup.sh`、`deploy/backup/restore.md` 保持一致）：

```bash
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## 目录结构

```text
album-cloud/
├── apps/
│   ├── api/                         # Fastify API、数据库迁移与 Worker
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # 前台与后台双入口 Vite SPA
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # 环境变量解析与校验
│   └── contracts/                   # 共享 Schema、DTO 与接口清单
├── deploy/
│   ├── backup/                      # 在线备份脚本与恢复说明
│   ├── cloudflare-r2-worker/        # 可选的 R2 公网代理 Worker
│   ├── compose.yaml                 # 生产 Compose 文件
│   ├── compose.e2e.yaml             # E2E 测试 Compose 文件
│   ├── deploy.sh                    # 带基础安全检查的部署脚本
│   ├── Dockerfile.api               # 生产 API 镜像（含 .dev）
│   ├── Dockerfile.web               # 生产 Nginx 前端镜像（含 .dev）
│   ├── nginx.conf                   # 路由、安全头与限流配置
│   └── .env.example                 # 生产环境变量模板
├── docs/                            # 清理规则、存储、IAM、任务、隐私与范围说明
├── e2e/                             # Playwright 端到端测试
├── scripts/                         # 构建、打包、校验和与 E2E 脚本
├── .env.example                     # 本地环境变量模板
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## 本地检查、端到端测试和备份

### 常用命令

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### 端到端测试（Playwright）

```bash
pnpm e2e:install
pnpm e2e:up        # 默认只启动 db/api/web；需要同时启动 task-worker 时设 E2E_START_TASK_WORKER=1
pnpm e2e           # 跑 e2e/full-journey.spec.ts（桌面 + 移动 Chromium）
pnpm e2e:down
```

`e2e/` 里还有 `design-system.spec.ts`、`lifecycle-coverage.spec.ts`、`pwa.spec.ts`、`single-site-scope.spec.ts`，需要时运行 `pnpm exec playwright test --config=playwright.e2e.config.ts e2e/<spec>`。端口 `18085` 冲突的话可以换一个：

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e
HTTP_PORT=18086 pnpm e2e:down
```

### 备份与恢复

完整步骤见 `deploy/backup/restore.md`。手动跑一次在线备份：

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## 后续计划（Roadmap）

- **桌面端应用（`desktop`）**：目前只在计划中。当前公开仓库只有移动端优先的 Web 与 API（`apps/web`、`apps/api`），桌面端暂不是主要方向。

---

## 更多文档

- 过期与清理规则：[`docs/lifecycle.md`](docs/lifecycle.md)
- S3 存储说明与最小 IAM 策略：[`docs/s3-storage-contract.md`](docs/s3-storage-contract.md)、[`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- 后台任务说明：[`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- 隐私与数据控制：[`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- 单站功能范围：[`docs/single-site-web-scope.md`](docs/single-site-web-scope.md)
- Cloudflare R2 Worker 代理：[`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
