# S3 IAM Policy

## 目标

S3 / Cloudflare R2 Bucket 必须保持私有；管理端与受控下载经 API 校验权限后分发，公开变体仅在配置 `R2_PUBLIC_WORKER_ORIGIN` 且未开启水印保护时经受控 Worker 代理输出，不得修改 Bucket Policy、创建公开 ACL 或绕过水印/权限边界。

## 角色边界

以下资源 ARN 使用部署时的具体 Bucket 名替换 `<MEDIA_BUCKET>`；示例是权限契约，不代表真实生产凭据。

### API

- `s3:GetBucketVersioning` 仅限 `arn:aws:s3:::<MEDIA_BUCKET>`；`s3:GetObject`、`s3:PutObject`、`s3:DeleteObject` 仅限 `arn:aws:s3:::<MEDIA_BUCKET>/media/*` 与 `public/media/*`（其中 `HeadObject` 由 `s3:GetObject` 覆盖）。
- 不授予 `s3:ListAllMyBuckets`、`s3:PutBucketPolicy`、`s3:PutObjectAcl` 或公开读取权限。

### Worker

- 除 API 的媒体读写权限外，异步清理任务需要 `s3:ListBucket`，并限制 `s3:prefix` 为 `media/` 与 `public/media/`。
- 任务处理器不得删除 Bucket 根目录、其他 Bucket 或未通过 payload 校验的 prefix。

### Lifecycle

- `s3:ListBucket`、`s3:GetObject`、`s3:DeleteObject` 仅限媒体生命周期清理与公开前缀撤回。
- CDN 缓存失效通过 Cloudflare Cache Purge API 执行，不将 Bucket 设为公开 Origin。

### Backup

- `deploy/backup/backup.sh` 仅负责 PostgreSQL 在线 `pg_dump` 热备，在 `STORAGE_DRIVER=s3` 模式下同样可执行，但**不会自动备份远端 S3/R2 对象**。
- 对象级灾备需依托对象存储自身的 Versioning / Retention / Replication，或配合 `BACKUP_RCLONE_REMOTE` + `BACKUP_R2_RCLONE_SOURCE` 使用独立最小权限凭据执行 `rclone sync`。
- 备份 Bucket 应与媒体 Bucket 分离，禁止向媒体运行角色授予备份 Bucket 的删除权限。

## Bucket Policy 基线

- 默认拒绝匿名 `s3:GetObject`。
- 拒绝 `aws:SecureTransport=false` 的请求。
- 禁止 `s3:PutObjectAcl` 写入 `public-read`。
- 上线前建议在目标对象存储上使用独立最小权限凭据人工验证：媒体对象读写正常、未授权直读返回 `403`、清理前缀无法越界。
