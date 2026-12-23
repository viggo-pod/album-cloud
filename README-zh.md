<div align="center">

# 🖼️ album-cloud

极简相册单站点，微购相册类型的极简开源版本（自部署、无电商、无访客账号）。

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/viggo-pod/album-cloud)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-cloud/pulls)

**[简体中文](README-zh.md) · [English](README.md)**

</div>

**album-cloud 是一个面向单站点展示场景的极简开源云相册，定位为 [微购相册](https://www.wegooooo.com/)（wegooooo.com）类型的轻量化自部署版本** —— 将高速公开目录/瀑布流浏览端与安全加固的管理后台结合，内置内存动态水印、S3/Cloudflare R2 对象存储、异步任务队列与自动化存储生命周期管理。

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

## 核心特性

- **公开访客端**：支持多级目录树与相册瀑布流浏览、照片/视频灯箱查看、原图下载（可选内存动态水印）、本地收藏与浏览历史、短链跳转（`/to?code=<code>`）、海报分享、新品 Web Push 订阅及中英文切换。
- **安全加固的管理后台**：通过自定义 6 位 Base62 入口路径访问（`/<ADMIN_ENTRY_CODE>/login`），支持目录/相册 CRUD、批量上传与排序、回收站（恢复/彻底删除）、社交链接与联系方式配置、站点信息与法务信息维护。
- **异步任务与存储生命周期**：由独立 `task-worker` 与 `lifecycle` 进程处理视频转码、过期清理、存储垃圾回收、多语言翻译、飞书告警通知、Google Drive 快照备份与 Web Push 推送任务。
- **存储与边缘代理灵活性**：支持本地磁盘存储及 S3 兼容对象存储 / Cloudflare R2（可选配 `deploy/cloudflare-r2-worker/` 代理）；启用水印保护的衍生变体不会同步至 `public/`。
- **PWA 支持**：内置 `manifest.webmanifest`（管理端 manifest 挂在 `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` 下，避免泄露入口码）与 Service Worker（仅缓存静态资源与 SPA shell，不缓存 API 响应、会话与媒体内容）。
- **单一幂等数据库基线**：收敛为单个基线迁移文件（`apps/api/src/db/migrations/0000_baseline.sql`，20 张表、18 个枚举；新建相册默认 `status = 'published'`、`visibility = 'public'`）。

---

## 架构与请求流程

```mermaid
flowchart TD
    V[访客 / 管理员浏览器] --> N["Nginx 边缘层 (SPA / 限流 / /api 代理)"]
    N -->|静态资源与 Shell| W["双入口 Web SPA (public & admin)"]
    N -->|/api, /health, /media, /to| A[Fastify API 服务]
    A --> P[(PostgreSQL 17)]
    A --> S["本地 / S3 / Cloudflare R2 存储"]
    A -->|入队异步任务| Q[任务与生命周期队列]
    Q --> TW["task-worker (转码 / 推送 / 翻译 / 备份)"]
    Q --> LW["lifecycle-worker (过期 / GC / 清理)"]
    TW --> S
    LW --> S
```

### 1. 公开与管理双入口 Web
- **公开端 SPA**（`apps/web/public/App.tsx`）：
  - 规范路由：`/`、`/folders/:slug`、`/albums/:slug`、`/albums/:slug?photo=:mediaId`、`/favorites`、`/history`、`/to?code=<code>`（短链入口）、`/unavailable`、`/privacy-policy`、`/terms-of-service`
  - 兼容重定向：`/privacy` → `/privacy-policy`、`/terms` → `/terms-of-service`、`/albums/:slug/photo/:mediaId` → `/albums/:slug?photo=:mediaId`
- **管理端 SPA**（`apps/web/admin/App.tsx`）：
  - `/<ADMIN_ENTRY_CODE>/login`、`/<ADMIN_ENTRY_CODE>`、`/<ADMIN_ENTRY_CODE>/folders/:id`、`/<ADMIN_ENTRY_CODE>/albums/:id`、`/<ADMIN_ENTRY_CODE>/media`、`/<ADMIN_ENTRY_CODE>/recycle-bin`、`/<ADMIN_ENTRY_CODE>/me`

### 2. API 服务与契约清单
- 基于 Fastify 与 PostgreSQL 17 构建；完整接口清单见 `packages/contracts/src/api-manifest.ts`。
- API 仅在 PostgreSQL 就绪后通过 `/health/ready` 探针。

### 3. CLI 入口说明
以下命令在 `apps/api` 编译后运行（也可在仓库根目录通过 `pnpm --filter @album-cloud/api <script>` 调用）：
- `node dist/db/migrate.js`（`db:migrate`）：执行幂等基线迁移 `0000_baseline.sql`（依赖 `DATABASE_URL`）。
- `node dist/cli/init-store.js`（`store:init`）：初始化默认单站记录（依赖 `DATABASE_URL`、`SITE_NAME`）。
- `node dist/cli/task-worker.js`（`task:worker`）：启动异步任务 Worker。
- `LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js --dry-run | --execute`：执行存储与相册生命周期扫描/清理（需显式指定 `LIFECYCLE_ENABLED=1` 及 `--dry-run` 或 `--execute`）。

### 4. 反向代理安全提示
`deploy/nginx.conf` 默认在受信内网/Cloudflare CIDR 下信任 `CF-Connecting-IP` 还原真实 IP。若源站前置的是**非 Cloudflare** 反代（如 Caddy/Traefik/宿主机 Nginx），请务必在边缘剥离或重写 `CF-Connecting-IP`，或移除 `deploy/nginx.conf` 中的私网 `set_real_ip_from`，防止请求伪造头绕过限流。

---

## 环境要求与配置

### 环境要求
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose（容器化部署与 E2E）
- `ffmpeg`（本地运行视频转码时可选；Docker 镜像已内置）

### 零密钥声明
本仓库**不包含任何真实域名、账号、密码、密钥、Webhook 或第三方凭证**。启动或部署前，请复制模板并自行填写：

```bash
# 本地开发
cp .env.example .env

# 生产部署
cp deploy/.env.example deploy/.env
```

### 必填字段（`packages/config` 启动强校验）

| 变量名 | 说明 | 要求 / `deploy/deploy.sh` 行为 |
| :--- | :--- | :--- |
| `APP_ORIGIN` | 前端完整访问源站 | 公网部署必填（如 `https://album.example.com`，禁止 `localhost`/`example.*`） |
| `PUBLIC_BASE_URL` | 生成分享链接/短链的公网基地址 | 公网部署必填（如 `https://album.example.com`） |
| `POSTGRES_DB` | PostgreSQL 数据库名 | 默认 `album_cloud` |
| `POSTGRES_USER` | PostgreSQL 用户名 | 默认 `album`（本地示例 `app`） |
| `POSTGRES_PASSWORD` | PostgreSQL 密码 | 强随机密码（`deploy/deploy.sh` 留空时自动生成） |
| `DATABASE_URL` | PostgreSQL 连接串 | 本地必填；Compose 自动拼装 |
| `SESSION_SECRET` | 会话签名密钥 | >= 32 位随机字符串（`deploy/deploy.sh` 留空时自动生成） |
| `ADMIN_ENTRY_CODE` | 后台登录入口前缀（6 位 Base62） | 公网推荐随机生成（`deploy/deploy.sh` 留空时自动生成；手动构建 `Dockerfile.web` 必须显式传 `--build-arg VITE_ADMIN_ENTRY_CODE=...`） |
| `ADMIN_EMAIL` | 管理员登录邮箱 | 公网部署必填真实邮箱（禁止 `.local`/`example.*`） |
| `ADMIN_PASSWORD` | 管理员登录密码 | >= 12 位强密码（`deploy/deploy.sh` 留空时自动生成；修改后重建 `api` 生效） |
| `SITE_NAME` | 站点名称 | 必填（如 `"My Album"`） |
| `MEDIA_ROOT` | 本地媒体存储根目录 | 本地必填（如 `./data/media`）；Compose 固定 `/data/media` |
| `COOKIE_SECURE` | Cookie 是否仅限 HTTPS | 本地/HTTP 填 `false`，生产 HTTPS 填 `true`（`deploy/deploy.sh` 可自动推导） |
| `MAX_UPLOAD_BYTES` | 单文件上传上限（字节） | 必填正整数（如 `134217728`） |
| `LOG_LEVEL` | 日志级别 | 必填（`fatal`/`error`/`warn`/`info`/`debug`/`trace`） |

### 可选扩展字段（留空即禁用对应能力）

| 模块 | 变量名 | 说明与约束 |
| :--- | :--- | :--- |
| 跨域源白名单 | `ALLOWED_ORIGINS` | 英文逗号分隔额外允许的 Origin；留空时仅信任 `APP_ORIGIN` |
| S3 / Cloudflare R2 存储 | `STORAGE_DRIVER=s3`、`S3_ENDPOINT`、`S3_REGION`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`S3_FORCE_PATH_STYLE` | 默认 `local`。通用 S3 的 `S3_REGION` 默认 `us-east-1`，Cloudflare R2 用 `auto`（`deploy/.env.example` 默认 `auto`）。启用 `s3` 时 `S3_BUCKET`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` 必齐 |
| R2 公网 Worker 代理 | `R2_PUBLIC_WORKER_ORIGIN`、`R2_PRESIGNED_URL_TTL_SECONDS` | 见 `deploy/cloudflare-r2-worker/README.md` 与 `wrangler.toml.example`；启用水印保护的变体不会同步至 `public/` |
| Cloudflare 缓存清理 | `CLOUDFLARE_ZONE_ID`、`CLOUDFLARE_PURGE_TOKEN` | **须成对填写** |
| Web Push 订阅提醒 | `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`、`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **须 4 项同时填写**（其中 `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` 为 32 字节 base64url，即 43 字符）；`deploy/deploy.sh` 留空时自动成套生成 |
| 多语言自动翻译 | `TRANSLATION_PROVIDER`、`GOOGLE_TRANSLATE_API_KEY`、`TRANSLATION_MONTHLY_CHAR_LIMIT`、`TRANSLATION_API_URL`、`TRANSLATION_API_KEY`、`TRANSLATION_API_REGION` | 支持 `google` 或 `azure` |
| 飞书告警/通知 Webhook | `FEISHU_WEBHOOK_URL`、`FEISHU_WEBHOOK_SECRET` | 仅允许飞书官方 HTTPS Webhook 域 |
| Google Drive 异地备份 | `GDRIVE_BACKUP_ENABLED`、`GDRIVE_FOLDER_ID`、`GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`、`GDRIVE_SERVICE_ACCOUNT_KEY_FILE`、`GDRIVE_OAUTH_CLIENT_ID`、`GDRIVE_OAUTH_CLIENT_SECRET`、`GDRIVE_OAUTH_REFRESH_TOKEN` | 服务账号（固定 `https://oauth2.googleapis.com/token`）与 OAuth 二选一 |
| 运维与调优 | `HTTP_PORT`（默认 `18080`）、`LIFECYCLE_INTERVAL_SECONDS`（默认 `3600`）、`BACKUP_DIR`、`BACKUP_RCLONE_REMOTE`、`BACKUP_R2_RCLONE_SOURCE`、`BACKUP_SYNC_CMD`、`BACKUP_LATEST_MANIFEST`、`FFMPEG_TIMEOUT_MS`、`TASK_WORKER_ID`、`TASK_LEASE_MS` | 备份相关变量详见 `deploy/backup/restore.md` |
| 隐私与法务主体信息 | 在后台「我的 / 站点设置」及 `INFRA_PROVIDER_NAME`、`STORAGE_PROVIDER_NAME` 填写 | 《隐私政策》与《服务条款》中的运营主体、联系邮箱与地址会在运行时自动替换占位符 |

---

## 快速启动与部署

### 本地开发

```bash
cp .env.example .env
# 按上表补全 .env 中的必填字段

pnpm install
pnpm dev
```

Vite 开发服务器默认将 `/api`、`/health`、`/media` 代理至 `http://127.0.0.1:3000`（可通过 `VITE_API_PROXY_TARGET` 覆盖）。

### Docker Compose 部署（推荐：部署脚本）

```bash
cp deploy/.env.example deploy/.env
# 编辑 deploy/.env，填入 APP_ORIGIN、PUBLIC_BASE_URL、SITE_NAME、ADMIN_EMAIL 等必填字段

# 公网部署（强制校验非本地域名、真实邮箱与 HTTPS 存储端点）
bash deploy/deploy.sh --env-file deploy/.env

# 仅本机回环冒烟验证
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose 部署（手动）

默认 Compose 项目名统一为 `album-cloud-prod`（与 `deploy/deploy.sh`、`deploy/backup/backup.sh`、`deploy/backup/restore.md` 一致）：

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
│   ├── api/                         # Fastify API、数据库基线迁移与 CLI Worker
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # 双入口 Vite SPA（公开访客端与管理后台）
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # 运行时环境变量强校验与默认配置
│   └── contracts/                   # 共享 Schema、DTO 与 API 清单
├── deploy/
│   ├── backup/                      # 在线热备脚本与恢复手册
│   ├── cloudflare-r2-worker/        # 可选 Cloudflare R2 公网代理 Worker
│   ├── compose.yaml                 # 生产 Compose 编排
│   ├── compose.e2e.yaml             # E2E 测试 Compose 编排
│   ├── deploy.sh                    # 安全加固的一键部署脚本
│   ├── Dockerfile.api               # 生产 API 镜像（含 .dev）
│   ├── Dockerfile.web               # 生产 Nginx 前端镜像（含 .dev）
│   ├── nginx.conf                   # 边缘路由、安全响应头与限流配置
│   └── .env.example                 # 生产环境变量模板
├── docs/                            # 生命周期、存储、IAM、任务、隐私与范围文档
├── e2e/                             # Playwright 端到端测试套件
├── scripts/                         # 构建、打包、校验和与 E2E 辅助脚本
├── .env.example                     # 本地开发环境变量模板
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## 验证、E2E 与备份

### 常用校验命令

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### 端到端测试（E2E）

```bash
pnpm e2e:install
pnpm e2e:up        # 默认只启动 db/api/web；如需一并启动 task-worker，可设 E2E_START_TASK_WORKER=1
pnpm e2e           # 运行核心全链路 e2e/full-journey.spec.ts（桌面 + 移动 Chromium）
pnpm e2e:down
```

`e2e/` 下另有 `design-system.spec.ts`、`lifecycle-coverage.spec.ts`、`pwa.spec.ts`、`single-site-scope.spec.ts`，可通过 `pnpm exec playwright test --config=playwright.e2e.config.ts e2e/<spec>` 按需运行。若默认端口 `18085` 冲突可覆盖：

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e
HTTP_PORT=18086 pnpm e2e:down
```

### 备份与恢复

详见 `deploy/backup/restore.md`。在线热备示例：

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## 延伸文档

- 生命周期契约：[`docs/lifecycle.md`](docs/lifecycle.md)
- S3 存储契约与最小 IAM 策略：[`docs/s3-storage-contract.md`](docs/s3-storage-contract.md)、[`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- 异步任务契约：[`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- 隐私与数据控制：[`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- 单站 Web 范围说明：[`docs/single-site-web-scope.md`](docs/single-site-web-scope.md)
- Cloudflare R2 Worker 代理：[`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## 开源协议

本项目采用 [MIT License](LICENSE) 授权。
