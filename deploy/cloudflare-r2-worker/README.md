# Cloudflare R2 单一私有桶与 Worker 边缘隔离部署指南

## 架构与安全边界

1. **单一私有 Bucket，禁止直绑公网域名**：
   - 在 Cloudflare Dashboard 开通 R2 后，仅创建 1 个私有 Bucket（如 `album-cloud-media-private`）。
   - **严禁**开启 `r2.dev` 公开地址或将自定义域名直接绑定到 R2 Bucket，避免绕过权限直接读取私密相册、水印相册或原图 `original.*`。
2. **公开变体（`public/media/<uuid>/*`）强制经本 Worker 出网**：
   - `worker.mjs` 仅放行 `public/media/<uuid>/(thumbnail.webp|medium.webp|poster.webp|video.mp4)`。
   - 原图（`original.*`）、未公开/私密前缀及开启水印保护的相册/文件夹变体永不进入 `public/`，且 Worker 正则直接拦截并返回 `404`。
   - Worker 原生支持 HTTP `Range` / `206 Partial Content` / `416` 与 Edge Cache，并强制输出 `X-Robots-Tag: noindex, nofollow`、搜索引擎爬虫拦截（`403`）、私域聊天预览 UA 放行与可选 Hotlink `ALLOWED_REFERER_HOSTS` 校验。
3. **私密相册、水印图片与受控原图走 API**：
   - 私密相册变体或未开启水印的授权原图下载，由 Fastify API 实时鉴权后 302 跳转至 60~180 秒（默认 120 秒）R2 Presigned URL（响应头 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer`）。
   - 开启水印保护的图片由 API 内存实时渲染水印后返回（若未配置水印文本则 fail-closed 返回 `403`）。
4. **状态切换与主动 Purge**：
   - 当相册从 `public` 转为 `private` / `draft` / `archived` / 到期、开启水印或媒资删除时，API / lifecycle-worker 会先删除 `public/media/<uuid>/` 对象，并调用 Cloudflare Cache Purge API 清除边缘节点缓存。

## 上线步骤

1. 在 Cloudflare Dashboard 启用 R2，创建单一私有 Bucket，并生成具备 Object Read & Write 权限的 R2 S3 API Token（Access Key ID / Secret Access Key）与 Account S3 Endpoint（`https://<account_id>.r2.cloudflarestorage.com`）。
2. 生成具备目标域名 Zone `Cache Purge` 权限的 Cloudflare API Token，记录 `CLOUDFLARE_ZONE_ID` 与 `CLOUDFLARE_PURGE_TOKEN`。
3. 复制 `wrangler.toml.example` 为 `wrangler.toml`（勿提交含真实域名的内部配置），并替换以下字段后执行 `wrangler deploy`：
   - `bucket_name`（私有 Bucket 名）
   - `routes[].pattern`（如 `media.example.com/public/*`）
   - `routes[].zone_name`（你的 Cloudflare 根域名）
   - `ALLOWED_REFERER_HOSTS`（允许的站内 Referer 主机名，逗号分隔）
4. 在宿主机 `deploy/.env` 补全以下变量后执行 `bash deploy/deploy.sh`：
   - `STORAGE_DRIVER=s3`
   - `S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com`
   - `S3_REGION=auto`
   - `S3_BUCKET=<private-bucket-name>`
   - `S3_ACCESS_KEY_ID=<r2-access-key>`
   - `S3_SECRET_ACCESS_KEY=<r2-secret-key>`
   - `S3_FORCE_PATH_STYLE=false`
   - `R2_PUBLIC_WORKER_ORIGIN=https://media.example.com`（替换为你的 Worker 域名）
   - `R2_PRESIGNED_URL_TTL_SECONDS=120`
   - `CLOUDFLARE_ZONE_ID=<zone-id>`
   - `CLOUDFLARE_PURGE_TOKEN=<purge-token>`
5. **R2 防误删冷备**：在 Cloudflare R2 Bucket 开启 Object Versioning / Retention 或配置定时 `rclone sync --backup-dir` 异地只追加归档；源站 `deploy/backup/backup.sh` 仅负责 PostgreSQL 在线 `pg_dump` 热备（可选通过 `BACKUP_RCLONE_REMOTE` + `BACKUP_R2_RCLONE_SOURCE` 联动同步）。
