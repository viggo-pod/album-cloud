<div align="center">

# 🖼️ album-cloud

A lightweight, self-hosted cloud album for one site — built in the style of 微购相册 (wegooooo.com), with no store, no orders, and no visitor sign-ups.

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/cycliclab/album-cloud)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/cycliclab/album-cloud/pulls)

**[English](README.md) · [简体中文](README-zh.md)**

</div>

**album-cloud** is a **mobile-first**, open-source album you can host on your own server, inspired by [微购相册](https://www.wegooooo.com/) (wegooooo.com) without orders, pricing, or checkout. It is built mainly for phone browsers; desktop works, but desktop is not the primary focus. Visitors browse folders and masonry albums right away without creating an account. On the admin side you get batch uploads, optional on-the-fly watermarking, S3 / Cloudflare R2 storage, and background jobs for transcoding and cleanup.

> **Mobile-first note:** Both the public gallery and the admin panel are designed for mobile browsers first. Desktop layout is supported as a convenience, not a primary target. A standalone desktop client is on the roadmap below.

---

## Screenshots

| Public Directory (Mobile) | Public Album (Mobile · Dark) | Favorites (Mobile) |
| :---: | :---: | :---: |
| ![Public Directory Mobile](docs/screenshots/en/public-directory-mobile.png) | ![Public Album Mobile Dark](docs/screenshots/en/public-album-mobile.png) | ![Public Favorites Mobile](docs/screenshots/en/public-favorites-mobile.png) |

| Admin Login (Mobile) | Admin Directory (Mobile · Dark) | Admin Media Library (Mobile) | Admin Center (Mobile · Dark) |
| :---: | :---: | :---: | :---: |
| ![Admin Login Mobile](docs/screenshots/en/admin-login-mobile.png) | ![Admin Directory Mobile Dark](docs/screenshots/en/admin-directory-mobile.png) | ![Admin Media Mobile](docs/screenshots/en/admin-media-mobile.png) | ![Admin Center Mobile Dark](docs/screenshots/en/admin-me-mobile.png) |

**Public Directory (Desktop · Dark)**

![Public Directory Desktop Dark](docs/screenshots/en/public-directory-desktop.png)

---

## What It Does

- **Public gallery**: Nested folders and masonry album views, photo/video lightbox, original downloads with optional in-memory watermarking, local favorites and browsing history, short links (`/to?code=<code>`), share posters, Web Push alerts for new albums, and English/Chinese UI switching.
- **Admin panel**: Accessed via a custom 6-character Base62 URL prefix (`/<ADMIN_ENTRY_CODE>/login`). Create and sort folders/albums, batch upload media, restore or permanently delete items in the recycle bin, and update contact links, site info, and privacy/terms pages.
- **Background workers**: Separate `task-worker` and `lifecycle` processes handle video transcoding, expiry cleanup, unused file cleanup, translation, Feishu alerts, Google Drive backups, and Web Push sends.
- **Storage options**: Use local disk out of the box, or switch to S3 / Cloudflare R2 (with an optional Worker proxy in `deploy/cloudflare-r2-worker/`). Watermarked files are not synced to the public bucket prefix (`public/`).
- **PWA**: Includes `manifest.webmanifest` (the admin manifest is served under `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` so the entry code stays hidden) and a Service Worker that only caches static files and the app shell, never API calls, sessions, or media.
- **Single-file database migration**: All tables live in one re-runnable PostgreSQL 17 migration (`apps/api/src/db/migrations/0000_baseline.sql`, 20 tables and 18 enums; new albums default to `status = 'published'` and `visibility = 'public'`).

---

## How It Fits Together

```mermaid
flowchart TD
    V[Visitor / Admin Browser] --> N["Nginx (SPA, rate limits, /api proxy)"]
    N -->|Static / Shell| W["Public & Admin SPAs"]
    N -->|/api, /health, /media, /to| A[Fastify API Server]
    A --> P[(PostgreSQL 17)]
    A --> S["Local / S3 / Cloudflare R2 Storage"]
    A -->|Enqueue jobs| Q[Task & Lifecycle Queue]
    Q --> TW["task-worker (transcode, push, translate, backup)"]
    Q --> LW["lifecycle-worker (expiry, GC, cleanup)"]
    TW --> S
    LW --> S
```

### 1. Public & Admin Web Apps
- **Public app** (`apps/web/public/App.tsx`):
  - Routes: `/`, `/folders/:slug`, `/albums/:slug`, `/albums/:slug?photo=:mediaId`, `/favorites`, `/history`, `/to?code=<code>`, `/unavailable`, `/privacy-policy`, `/terms-of-service`
  - Redirects: `/privacy` → `/privacy-policy`, `/terms` → `/terms-of-service`, `/albums/:slug/photo/:mediaId` → `/albums/:slug?photo=:mediaId`
- **Admin app** (`apps/web/admin/App.tsx`):
  - `/<ADMIN_ENTRY_CODE>/login`, `/<ADMIN_ENTRY_CODE>`, `/<ADMIN_ENTRY_CODE>/folders/:id`, `/<ADMIN_ENTRY_CODE>/albums/:id`, `/<ADMIN_ENTRY_CODE>/media`, `/<ADMIN_ENTRY_CODE>/recycle-bin`, `/<ADMIN_ENTRY_CODE>/me`

### 2. API & Endpoint List
- Fastify API backed by PostgreSQL 17; full endpoint list lives in `packages/contracts/src/api-manifest.ts`.
- `/health/ready` only returns ready once PostgreSQL responds.

### 3. CLI Commands
Run these after building `apps/api` (or via `pnpm --filter @album-cloud/api <script>` from the repo root):
- `node dist/db/migrate.js` (`db:migrate`): run `0000_baseline.sql` (needs `DATABASE_URL`).
- `node dist/cli/init-store.js` (`store:init`): create the initial single-site record (needs `DATABASE_URL` and `SITE_NAME`).
- `node dist/cli/task-worker.js` (`task:worker`): start the background task worker.
- `LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js --dry-run | --execute`: check or clean up expired albums and unused files (requires `LIFECYCLE_ENABLED=1` plus either `--dry-run` or `--execute`).

### 4. Note on Reverse Proxies
`deploy/nginx.conf` trusts `CF-Connecting-IP` from internal and Cloudflare CIDR ranges to get the real client IP. If you put a **non-Cloudflare** proxy in front (Caddy, Traefik, host Nginx, etc.), strip or overwrite `CF-Connecting-IP` there — or remove the private `set_real_ip_from` lines in `deploy/nginx.conf` — so visitors cannot spoof headers to dodge rate limits.

---

## Requirements & Configuration

### Requirements
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose (for container deploy and E2E tests)
- `ffmpeg` (optional for local video transcoding; already in the Docker image)

### No Real Credentials Included
There are **no real domains, accounts, passwords, keys, webhooks, or third-party credentials** in this repo. Copy the templates and fill in your own values:

```bash
# Local development
cp .env.example .env

# Production deployment
cp deploy/.env.example deploy/.env
```

### Required Environment Variables (`packages/config`)

| Variable | What it's for | Rules / `deploy/deploy.sh` behavior |
| :--- | :--- | :--- |
| `APP_ORIGIN` | Full frontend origin URL | Required for public deploy (e.g. `https://album.example.com`; no `localhost`/`example.*`) |
| `PUBLIC_BASE_URL` | Base URL for share and short links | Required for public deploy (e.g. `https://album.example.com`) |
| `POSTGRES_DB` | PostgreSQL database name | Default `album_cloud` |
| `POSTGRES_USER` | PostgreSQL username | Default `album` (local example `app`) |
| `POSTGRES_PASSWORD` | PostgreSQL password | Strong random value (auto-generated by `deploy/deploy.sh` if blank) |
| `DATABASE_URL` | PostgreSQL connection string | Required locally; built automatically in Compose |
| `SESSION_SECRET` | Session signing secret | Random string, >= 32 chars (auto-generated by `deploy/deploy.sh` if blank) |
| `ADMIN_ENTRY_CODE` | Admin URL prefix (6-char Base62) | Random value recommended (auto-generated by `deploy/deploy.sh` if blank; manual `Dockerfile.web` builds must pass `--build-arg VITE_ADMIN_ENTRY_CODE=...`) |
| `ADMIN_EMAIL` | Admin login email | Real email required publicly (no `.local`/`example.*`) |
| `ADMIN_PASSWORD` | Admin login password | Strong password, >= 12 chars (auto-generated by `deploy/deploy.sh` if blank; recreate `api` after changing) |
| `SITE_NAME` | Site display name | Required (e.g. `"My Album"`) |
| `MEDIA_ROOT` | Local media folder | Required locally (e.g. `./data/media`); fixed to `/data/media` in Compose |
| `COOKIE_SECURE` | Send cookies over HTTPS only | `false` for local/HTTP, `true` for HTTPS prod (auto-set by `deploy/deploy.sh`) |
| `MAX_UPLOAD_BYTES` | Per-file upload limit (bytes) | Required positive integer (e.g. `134217728`) |
| `LOG_LEVEL` | Log level | Required (`fatal`/`error`/`warn`/`info`/`debug`/`trace`) |

### Optional Integrations (Off When Empty)

| Feature | Variables | Notes |
| :--- | :--- | :--- |
| Extra CORS origins | `ALLOWED_ORIGINS` | Comma-separated; defaults to trusting only `APP_ORIGIN` |
| S3 / Cloudflare R2 | `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Defaults to `local`. Use `us-east-1` for generic S3 or `auto` for R2 (`deploy/.env.example` defaults to `auto`). `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` are all required when `s3` is enabled |
| R2 Public Worker | `R2_PUBLIC_WORKER_ORIGIN`, `R2_PRESIGNED_URL_TTL_SECONDS` | See `deploy/cloudflare-r2-worker/README.md` and `wrangler.toml.example`; watermarked files are never synced to `public/` |
| Cloudflare Cache Purge | `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | **Set both together** |
| Web Push Alerts | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **Set all 4 together** (`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` is 32-byte base64url, 43 chars); `deploy/deploy.sh` generates a full set if blank |
| Auto Translation | `TRANSLATION_PROVIDER`, `GOOGLE_TRANSLATE_API_KEY`, `TRANSLATION_MONTHLY_CHAR_LIMIT`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`, `TRANSLATION_API_REGION` | Supports `google` or `azure` |
| Feishu Webhook | `FEISHU_WEBHOOK_URL`, `FEISHU_WEBHOOK_SECRET` | Only official Feishu HTTPS webhook domains are allowed |
| Google Drive Backup | `GDRIVE_BACKUP_ENABLED`, `GDRIVE_FOLDER_ID`, `GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`, `GDRIVE_SERVICE_ACCOUNT_KEY_FILE`, `GDRIVE_OAUTH_CLIENT_ID`, `GDRIVE_OAUTH_CLIENT_SECRET`, `GDRIVE_OAUTH_REFRESH_TOKEN` | Service Account (fixed to `https://oauth2.googleapis.com/token`) or OAuth |
| Ports & Tuning | `HTTP_PORT` (`18080`), `LIFECYCLE_INTERVAL_SECONDS` (`3600`), `BACKUP_DIR`, `BACKUP_RCLONE_REMOTE`, `BACKUP_R2_RCLONE_SOURCE`, `BACKUP_SYNC_CMD`, `BACKUP_LATEST_MANIFEST`, `FFMPEG_TIMEOUT_MS`, `TASK_WORKER_ID`, `TASK_LEASE_MS` | Backup variables are explained in `deploy/backup/restore.md` |
| Legal & Privacy Info | Set in Admin "Me / Site Settings" plus `INFRA_PROVIDER_NAME`, `STORAGE_PROVIDER_NAME` | Fills in operator, contact email, and address in the Privacy Policy and Terms |

---

## Getting Started

### Local Dev

```bash
cp .env.example .env
# Fill in the required values listed above

pnpm install
pnpm dev
```

Vite proxies `/api`, `/health`, and `/media` to `http://127.0.0.1:3000` by default (override with `VITE_API_PROXY_TARGET`).

### Docker Compose (Using the Deploy Script)

```bash
cp deploy/.env.example deploy/.env
# Fill in APP_ORIGIN, PUBLIC_BASE_URL, SITE_NAME, ADMIN_EMAIL, etc.

# Public deploy (checks for non-local domains, real email, and HTTPS storage endpoints)
bash deploy/deploy.sh --env-file deploy/.env

# Local loopback test
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose (Manual)

The default Compose project name is `album-cloud-prod` (matching `deploy/deploy.sh`, `deploy/backup/backup.sh`, and `deploy/backup/restore.md`):

```bash
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## Project Layout

```text
album-cloud/
├── apps/
│   ├── api/                         # Fastify API, DB migration & workers
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # Vite SPAs (public gallery & admin)
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # Env parsing & validation
│   └── contracts/                   # Shared schemas, DTOs & API manifest
├── deploy/
│   ├── backup/                      # Backup script & restore guide
│   ├── cloudflare-r2-worker/        # Optional R2 proxy Worker
│   ├── compose.yaml                 # Production Compose file
│   ├── compose.e2e.yaml             # E2E Compose file
│   ├── deploy.sh                    # Deploy script with basic safety checks
│   ├── Dockerfile.api               # Production API image (+ .dev)
│   ├── Dockerfile.web               # Production Nginx web image (+ .dev)
│   ├── nginx.conf                   # Routing, headers & rate limits
│   └── .env.example                 # Production env template
├── docs/                            # Docs (lifecycle, storage, IAM, tasks, privacy, scope)
├── e2e/                             # Playwright tests
├── scripts/                         # Build, release, checksum & E2E scripts
├── .env.example                     # Local env template
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## Checks, E2E & Backups

### Local Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### E2E Tests (Playwright)

```bash
pnpm e2e:install
pnpm e2e:up        # Starts db/api/web by default; set E2E_START_TASK_WORKER=1 to include task-worker
pnpm e2e           # Runs e2e/full-journey.spec.ts (desktop + mobile Chromium)
pnpm e2e:down
```

You can also run the other specs in `e2e/` (`design-system.spec.ts`, `lifecycle-coverage.spec.ts`, `pwa.spec.ts`, `single-site-scope.spec.ts`) with `pnpm exec playwright test --config=playwright.e2e.config.ts e2e/<spec>`. To change the default port `18085`:

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e
HTTP_PORT=18086 pnpm e2e:down
```

### Backup & Restore

Full steps are in `deploy/backup/restore.md`. To run an online backup:

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## Roadmap

- **Desktop client (`desktop`)**: Planned only. The current public repo ships the mobile-first web apps and API (`apps/web`, `apps/api`); desktop support is not the main direction right now.

---

## More Docs

- Lifecycle rules: [`docs/lifecycle.md`](docs/lifecycle.md)
- S3 storage rules & IAM policy: [`docs/s3-storage-contract.md`](docs/s3-storage-contract.md), [`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- Background task notes: [`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- Privacy & data controls: [`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- Single-site scope: [`docs/single-site-web-scope.md`](docs/single-site-web-scope.md)
- Cloudflare R2 Worker proxy: [`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## License

Released under the [MIT License](LICENSE).
