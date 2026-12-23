# S3 / Cloudflare R2 Storage Contract (`v1.0.0`)

## Access Model

S3-compatible / Cloudflare R2 Buckets 保持私有访问边界。管理端与 API 通过 `S3CompatibleStorageAdapter` 执行受控读写；当配置 `R2_PUBLIC_WORKER_ORIGIN` 时，仅未开启水印保护且祖先目录链全部公开的已发布变体（`thumbnail.webp` / `medium.webp` / `poster.webp` / `video.mp4`）同步至 `public/media/<uuid>/...` 由 Worker 分发，删除、转私密或开启水印时立即撤回并配合 `CLOUDFLARE_ZONE_ID` + `CLOUDFLARE_PURGE_TOKEN` 执行边缘缓存清理。

## Upload & Presigned URL Contract

- `StorageAdapter.put` 要求调用方提供非负安全整数 `contentLength`，S3-compatible endpoint 使用 AWS SDK 的 `WHEN_REQUIRED` checksum 模式。
- 预签名 URL 有效期由 `R2_PRESIGNED_URL_TTL_SECONDS` 控制（允许范围 `60–180` 秒，默认 `120` 秒）。
- 生产环境（`NODE_ENV=production`）启用 `STORAGE_DRIVER=s3` 时，`packages/config` 强制校验 `S3_ENDPOINT` 与 `R2_PUBLIC_WORKER_ORIGIN` 必须使用 HTTPS 且非本机/示例主机名，且 `S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 必须成套提供。

## Operational & Backup Boundaries

- 最小 IAM / Bucket 权限矩阵见 [`s3-iam-policy.md`](./s3-iam-policy.md)。
- 备份脚本 `deploy/backup/backup.sh` 对 `STORAGE_DRIVER=local` 和 `STORAGE_DRIVER=s3` 均执行 PostgreSQL 在线 `pg_dump` 热备（并写入 `storageDriver` 至 `backup-manifest.json`），但不直接备份远端 S3/R2 对象；对象持久化需由底层对象存储策略（Versioning / Lifecycle / Replication）或配合 `BACKUP_RCLONE_REMOTE` + `BACKUP_R2_RCLONE_SOURCE` 的 `rclone sync` 独立保障。
- 若需验证 S3/R2 连通性与权限边界，请在目标环境使用独立最小权限凭据执行对象读写、未授权直读 `403` 校验及清理前缀隔离验证。
