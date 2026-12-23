<div align="center">

# 🖼️ album-cloud

Minimalist open-source single-site cloud album — a lightweight self-hosted alternative in the style of 微购相册 (wegooooo.com), with zero e-commerce and zero visitor accounts.

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/viggo-pod/album-cloud)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/viggo-pod/album-cloud/pulls)

**[English](README.md) · [简体中文](README-zh.md)**

</div>

**album-cloud is a minimalist open-source single-site cloud album, built as a lightweight self-hosted take on [微购相册](https://www.wegooooo.com/) (wegooooo.com)** — pairing a fast public directory/masonry viewer with a hardened admin workspace, dynamic watermarking, S3/Cloudflare R2 storage, async workers, and automated lifecycle management.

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

## Highlights

- **Public Gallery Experience**: Multi-level folder tree and masonry album browsing, photo/video lightbox viewer, original downloads with optional in-memory watermarking, local favorites and view history, short-link redirects (`/to?code=<code>`), shareable posters, new-album Web Push subscriptions, and English/Chinese switching.
- **Hardened Admin Workspace**: Accessed via a custom 6-character Base62 prefix (`/<ADMIN_ENTRY_CODE>/login`), featuring folder/album CRUD, batch media upload and ordering, recycle bin (restore or permanent purge), social/contact links, site metadata, and legal/privacy configuration.
- **Async Workers & Storage Lifecycle**: Dedicated `task-worker` and `lifecycle` processes handle video transcoding, expiration sweeps, storage garbage collection, multilingual translation, Feishu webhook alerts, Google Drive snapshot backups, and Web Push campaigns.
- **Storage & Edge Flexibility**: Supports local filesystem storage as well as S3-compatible backends and Cloudflare R2 with an optional Worker proxy (`deploy/cloudflare-r2-worker/`). Watermark-protected variants are excluded from public edge sync.
- **PWA Support**: Ships `manifest.webmanifest` (admin manifest served at `/<ADMIN_ENTRY_CODE>/manifest.webmanifest` to avoid leaking the entry code) and a Service Worker that caches only static assets and the SPA shell—never API responses, sessions, or media files.
- **Single-Baseline PostgreSQL Schema**: Converged into one idempotent migration (`apps/api/src/db/migrations/0000_baseline.sql`, 20 tables and 18 enums; newly created albums default to `status = 'published'` and `visibility = 'public'`).

---

## Architecture & Request Flow

```mermaid
flowchart TD
    V[Visitor / Admin Browser] --> N["Nginx Edge (SPA, rate limits, /api proxy)"]
    N -->|Static / Shell| W["Dual-Entry Web SPA (public & admin)"]
    N -->|/api, /health, /media, /to| A[Fastify API Server]
    A --> P[(PostgreSQL 17)]
    A --> S["Local / S3 / Cloudflare R2 Storage"]
    A -->|Enqueue jobs| Q[Task & Lifecycle Queue]
    Q --> TW["task-worker (transcode, push, translate, backup)"]
    Q --> LW["lifecycle-worker (expiry, GC, cleanup)"]
    TW --> S
    LW --> S
```

### 1. Public & Admin Dual-Entry Web
- **Public SPA** (`apps/web/public/App.tsx`):
  - Canonical routes: `/`, `/folders/:slug`, `/albums/:slug`, `/albums/:slug?photo=:mediaId`, `/favorites`, `/history`, `/to?code=<code>`, `/unavailable`, `/privacy-policy`, `/terms-of-service`
  - Redirect aliases: `/privacy` → `/privacy-policy`, `/terms` → `/terms-of-service`, `/albums/:slug/photo/:mediaId` → `/albums/:slug?photo=:mediaId`
- **Admin SPA** (`apps/web/admin/App.tsx`):
  - `/<ADMIN_ENTRY_CODE>/login`, `/<ADMIN_ENTRY_CODE>`, `/<ADMIN_ENTRY_CODE>/folders/:id`, `/<ADMIN_ENTRY_CODE>/albums/:id`, `/<ADMIN_ENTRY_CODE>/media`, `/<ADMIN_ENTRY_CODE>/recycle-bin`, `/<ADMIN_ENTRY_CODE>/me`

### 2. API Server & Contracts
- Built with Fastify and backed by PostgreSQL 17; full endpoint manifest lives in `packages/contracts/src/api-manifest.ts`.
- API exposes `/health/ready` only after PostgreSQL is reachable.

### 3. CLI Entry Points
Run after building `apps/api` (or via `pnpm --filter @album-cloud/api <script>` from the repo root):
- `node dist/db/migrate.js` (`db:migrate`): Applies idempotent baseline migration `0000_baseline.sql` (requires `DATABASE_URL`).
- `node dist/cli/init-store.js` (`store:init`): Initializes the default single-site record (requires `DATABASE_URL` and `SITE_NAME`).
- `node dist/cli/task-worker.js` (`task:worker`): Starts the async task worker.
- `LIFECYCLE_ENABLED=1 node dist/cli/lifecycle-worker.js --dry-run | --execute`: Runs storage and album lifecycle scans/cleanup (requires explicit `LIFECYCLE_ENABLED=1` and either `--dry-run` or `--execute`).

### 4. Reverse Proxy Security Baseline
`deploy/nginx.conf` trusts `CF-Connecting-IP` from internal/Cloudflare CIDRs to restore client IPs. If deployed behind a **non-Cloudflare** reverse proxy (e.g. Caddy, Traefik, or host Nginx), strip or overwrite `CF-Connecting-IP` at the edge—or remove the private `set_real_ip_from` ranges in `deploy/nginx.conf`—so clients cannot spoof headers to bypass rate limits.

---

## Configuration & Prerequisites

### Prerequisites
- Node.js `>= 22.12`
- pnpm `11`
- PostgreSQL `17`
- Docker & Docker Compose (containerized deployment and E2E)
- `ffmpeg` (optional for local video transcoding; pre-installed in Docker images)

### Zero-Secrets Policy
This repository ships **no real domains, accounts, passwords, keys, webhooks, or third-party credentials**. Copy the templates and populate your own values before starting:

```bash
# Local development
cp .env.example .env

# Production deployment
cp deploy/.env.example deploy/.env
```

### Required Environment Variables (`packages/config`)

| Variable | Description | Requirements / `deploy/deploy.sh` Behavior |
| :--- | :--- | :--- |
| `APP_ORIGIN` | Full frontend origin | Required for public deployment (e.g. `https://album.example.com`; forbids `localhost`/`example.*`) |
| `PUBLIC_BASE_URL` | Public base URL for share/short links | Required for public deployment (e.g. `https://album.example.com`) |
| `POSTGRES_DB` | PostgreSQL database name | Default `album_cloud` |
| `POSTGRES_USER` | PostgreSQL user | Default `album` (local example `app`) |
| `POSTGRES_PASSWORD` | PostgreSQL password | Strong random value (auto-generated by `deploy/deploy.sh` if empty) |
| `DATABASE_URL` | PostgreSQL connection string | Required locally; assembled automatically by Compose |
| `SESSION_SECRET` | Session signing secret | Random string, >= 32 chars (auto-generated by `deploy/deploy.sh` if empty) |
| `ADMIN_ENTRY_CODE` | Admin route prefix (6-char Base62) | Random value recommended (auto-generated by `deploy/deploy.sh` if empty; manual `Dockerfile.web` builds must pass `--build-arg VITE_ADMIN_ENTRY_CODE=...`) |
| `ADMIN_EMAIL` | Admin login email | Real email required publicly (forbids `.local`/`example.*`) |
| `ADMIN_PASSWORD` | Admin login password | Strong password, >= 12 chars (auto-generated by `deploy/deploy.sh` if empty; recreate `api` after changing) |
| `SITE_NAME` | Site display name | Required (e.g. `"My Album"`) |
| `MEDIA_ROOT` | Local media storage directory | Required locally (e.g. `./data/media`); fixed to `/data/media` in Compose |
| `COOKIE_SECURE` | Restrict cookies to HTTPS | `false` for local/HTTP, `true` for HTTPS production (auto-derived by `deploy/deploy.sh`) |
| `MAX_UPLOAD_BYTES` | Per-file upload cap (bytes) | Required positive integer (e.g. `134217728`) |
| `LOG_LEVEL` | Log level | Required (`fatal`/`error`/`warn`/`info`/`debug`/`trace`) |

### Optional Integrations (Disabled When Empty)

| Module | Variables | Notes & Constraints |
| :--- | :--- | :--- |
| CORS Allowlist | `ALLOWED_ORIGINS` | Comma-separated extra origins; defaults to trusting only `APP_ORIGIN` |
| S3 / Cloudflare R2 | `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Defaults to `local`. Use `us-east-1` for generic S3 or `auto` for R2 (`deploy/.env.example` defaults to `auto`). `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` are all required when `s3` is enabled |
| R2 Public Worker | `R2_PUBLIC_WORKER_ORIGIN`, `R2_PRESIGNED_URL_TTL_SECONDS` | See `deploy/cloudflare-r2-worker/README.md` and `wrangler.toml.example`; watermarked variants are never synced to `public/` |
| Cloudflare Cache Purge | `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | **Must be configured as a pair** |
| Web Push Alerts | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` | **All 4 must be configured together** (`PUSH_SUBSCRIPTION_ENCRYPTION_KEY` is 32-byte base64url, 43 chars); auto-generated as a complete set by `deploy/deploy.sh` if empty |
| Auto Translation | `TRANSLATION_PROVIDER`, `GOOGLE_TRANSLATE_API_KEY`, `TRANSLATION_MONTHLY_CHAR_LIMIT`, `TRANSLATION_API_URL`, `TRANSLATION_API_KEY`, `TRANSLATION_API_REGION` | Supports `google` or `azure` |
| Feishu Webhook | `FEISHU_WEBHOOK_URL`, `FEISHU_WEBHOOK_SECRET` | Only official Feishu HTTPS webhook domains are permitted |
| Google Drive Backup | `GDRIVE_BACKUP_ENABLED`, `GDRIVE_FOLDER_ID`, `GDRIVE_SERVICE_ACCOUNT_JSON_BASE64`, `GDRIVE_SERVICE_ACCOUNT_KEY_FILE`, `GDRIVE_OAUTH_CLIENT_ID`, `GDRIVE_OAUTH_CLIENT_SECRET`, `GDRIVE_OAUTH_REFRESH_TOKEN` | Choose Service Account (pinned to `https://oauth2.googleapis.com/token`) or OAuth |
| Operations & Tuning | `HTTP_PORT` (`18080`), `LIFECYCLE_INTERVAL_SECONDS` (`3600`), `BACKUP_DIR`, `BACKUP_RCLONE_REMOTE`, `BACKUP_R2_RCLONE_SOURCE`, `BACKUP_SYNC_CMD`, `BACKUP_LATEST_MANIFEST`, `FFMPEG_TIMEOUT_MS`, `TASK_WORKER_ID`, `TASK_LEASE_MS` | Backup variables are detailed in `deploy/backup/restore.md` |
| Legal & Privacy Info | Set in Admin "Me / Site Settings" plus `INFRA_PROVIDER_NAME`, `STORAGE_PROVIDER_NAME` | Populates operator, contact email, and address placeholders in Privacy Policy & Terms at runtime |

---

## Quick Start & Deployment

### Local Development

```bash
cp .env.example .env
# Populate required variables from the table above

pnpm install
pnpm dev
```

Vite proxies `/api`, `/health`, and `/media` to `http://127.0.0.1:3000` by default (override via `VITE_API_PROXY_TARGET`).

### Docker Compose (Recommended: Deploy Script)

```bash
cp deploy/.env.example deploy/.env
# Fill in APP_ORIGIN, PUBLIC_BASE_URL, SITE_NAME, ADMIN_EMAIL, etc.

# Public deployment (enforces non-local domains, real email, and HTTPS storage endpoints)
bash deploy/deploy.sh --env-file deploy/.env

# Local loopback smoke test
bash deploy/deploy.sh --env-file deploy/.env --allow-local
```

### Docker Compose (Manual)

The default Compose project name is `album-cloud-prod` (aligned with `deploy/deploy.sh`, `deploy/backup/backup.sh`, and `deploy/backup/restore.md`):

```bash
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/db/migrate.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml run --rm api node dist/cli/init-store.js
docker compose -p album-cloud-prod --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

---

## Directory Structure

```text
album-cloud/
├── apps/
│   ├── api/                         # Fastify API, DB baseline migration & CLI workers
│   │   ├── drizzle.config.ts
│   │   └── src/
│   └── web/                         # Dual-entry Vite SPA (public gallery & admin workspace)
│       ├── admin/
│       ├── public/
│       ├── src/
│       ├── static/
│       └── vite.config.ts
├── packages/
│   ├── config/                      # Runtime environment validation & defaults
│   └── contracts/                   # Shared schemas, DTOs & API manifest
├── deploy/
│   ├── backup/                      # Online backup script & restore runbook
│   ├── cloudflare-r2-worker/        # Optional R2 public proxy Worker
│   ├── compose.yaml                 # Production Compose stack
│   ├── compose.e2e.yaml             # E2E Compose stack
│   ├── deploy.sh                    # Hardened deployment script
│   ├── Dockerfile.api               # Production API image (+ .dev)
│   ├── Dockerfile.web               # Production Nginx web image (+ .dev)
│   ├── nginx.conf                   # Edge routing, headers & rate-limit config
│   └── .env.example                 # Production environment template
├── docs/                            # Lifecycle, storage, IAM, tasks, privacy & scope specs
├── e2e/                             # Playwright end-to-end test suites
├── scripts/                         # Build, release, checksum & E2E helper scripts
├── .env.example                     # Local development environment template
├── LICENSE
├── README.md
├── README-zh.md
└── SHA256SUMS.txt
```

---

## Verification, E2E & Backup

### Common Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm checksums:verify
```

### End-to-End Tests (Playwright)

```bash
pnpm e2e:install
pnpm e2e:up        # Starts db/api/web by default; set E2E_START_TASK_WORKER=1 to include task-worker
pnpm e2e           # Runs e2e/full-journey.spec.ts (desktop + mobile Chromium)
pnpm e2e:down
```

Additional specs under `e2e/` (`design-system.spec.ts`, `lifecycle-coverage.spec.ts`, `pwa.spec.ts`, `single-site-scope.spec.ts`) can be run via `pnpm exec playwright test --config=playwright.e2e.config.ts e2e/<spec>`. Override the default port `18085` when needed:

```bash
HTTP_PORT=18086 pnpm e2e:up
E2E_BASE_URL=http://127.0.0.1:18086 pnpm e2e
HTTP_PORT=18086 pnpm e2e:down
```

### Backup & Restore

See `deploy/backup/restore.md` for full recovery procedures. Example online backup:

```bash
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

---

## Documentation

- Lifecycle contracts: [`docs/lifecycle.md`](docs/lifecycle.md)
- S3 storage contract & minimal IAM policy: [`docs/s3-storage-contract.md`](docs/s3-storage-contract.md), [`docs/s3-iam-policy.md`](docs/s3-iam-policy.md)
- Async task handler contracts: [`docs/task-handler-contracts.md`](docs/task-handler-contracts.md)
- Privacy & data controls: [`docs/privacy-data-controls.md`](docs/privacy-data-controls.md)
- Single-site web scope: [`docs/single-site-web-scope.md`](docs/single-site-web-scope.md)
- Cloudflare R2 Worker proxy: [`deploy/cloudflare-r2-worker/README.md`](deploy/cloudflare-r2-worker/README.md)

---

## License

This project is licensed under the [MIT License](LICENSE).
