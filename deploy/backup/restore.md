# Backup and Restore

`deploy/backup/backup.sh` 采用 **PostgreSQL 在线热备（`pg_dump` 一致性事务快照）**，无论 `STORAGE_DRIVER` 为 `local` 还是 `s3` 均会执行数据库热备，生成 `database.sql`、`database.sql.sha256` 与 `backup-manifest.json`（`snapshotMode: "pg-online-hot-backup"`，`writesQuiesced: false`），并支持通过环境变量同步到异地存储。

## Create an online hot backup

无需停止 `api`、`lifecycle` 或 `task-worker`，确保 Compose 数据库 `db` 处于运行状态即可执行（默认 Compose 项目名统一为 `album-cloud-prod`）：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml up -d db
./deploy/backup/backup.sh ./backups/$(date -u +%Y%m%dT%H%M%SZ)
```

可选环境变量：

| 变量名 | 用途 |
| :--- | :--- |
| `COMPOSE_PROJECT_NAME` | Compose 项目名（默认 `album-cloud-prod`） |
| `BACKUP_DIR` | 覆盖 `compose.yaml` 挂载到容器 `/backups` 的宿主机备份目录（若自定义输出目录需同步设置） |
| `BACKUP_LATEST_MANIFEST` | 自定义最新 `backup-manifest.json` 输出路径（默认 `<backup_dir父目录>/backup-manifest.json`） |
| `BACKUP_RCLONE_REMOTE` | 指定 `rclone` 远端路径以同步备份目录 |
| `BACKUP_R2_RCLONE_SOURCE` | 配合 `BACKUP_RCLONE_REMOTE` 同步 R2 媒体至远端 `r2-media/` |
| `BACKUP_SYNC_CMD` | 未配置 `BACKUP_RCLONE_REMOTE` 时执行的自定义同步命令 |

```bash
BACKUP_RCLONE_REMOTE=r2-backup:album-pg-backups ./deploy/backup/backup.sh
```

脚本不会把数据库密码写入文件；备份目录权限限定为 `0700`（`database.sql` 为 `0600`），只应由部署管理员读取。

## Restore a database

恢复前先停止 `api`、`web`、`lifecycle` 与 `task-worker`，避免恢复期间继续写入，校验 `sha256sum -c database.sql.sha256` 后导入：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml stop api web lifecycle task-worker
(cd ./backups/restore-drill && sha256sum -c database.sql.sha256)
db_user="$(docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db printenv POSTGRES_USER | tr -d '\r\n')"
db_name="$(docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db printenv POSTGRES_DB | tr -d '\r\n')"
docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml exec -T db psql -U "$db_user" -d "$db_name" < ./backups/restore-drill/database.sql
```

恢复后启动全栈服务并验证 `/health/ready` 与公开接口正常响应：

```bash
docker compose -p "${COMPOSE_PROJECT_NAME:-album-cloud-prod}" --env-file deploy/.env -f deploy/compose.yaml up -d
curl --fail http://127.0.0.1:${HTTP_PORT:-18080}/health/ready
```
