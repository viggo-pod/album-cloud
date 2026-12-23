#!/usr/bin/env bash
# 在线 PostgreSQL pg_dump 热备与可选异地同步脚本（无需停止 API / Worker / Lifecycle）
set -euo pipefail

backup_dir="${1:-./backups/$(date -u +%Y%m%dT%H%M%SZ)}"
compose_file="${COMPOSE_FILE:-deploy/compose.yaml}"
env_file="${ENV_FILE:-deploy/.env}"
project_name="${COMPOSE_PROJECT_NAME:-album-cloud-prod}"

db_container="$(docker compose --project-name "$project_name" --env-file "$env_file" -f "$compose_file" ps -q db)"
if [[ -z "$db_container" ]]; then
  echo 'db container must exist before running online backup' >&2
  exit 1
fi
db_state="$(docker inspect --format '{{.State.Status}}' "$db_container")"
if [[ "$db_state" != 'running' ]]; then
  echo "db container must be running for online pg_dump backup (current: $db_state)" >&2
  exit 1
fi

started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
database_name="$(docker compose --project-name "$project_name" --env-file "$env_file" -f "$compose_file" exec -T db printenv POSTGRES_DB | tr -d '\r\n')"
database_user="$(docker compose --project-name "$project_name" --env-file "$env_file" -f "$compose_file" exec -T db printenv POSTGRES_USER | tr -d '\r\n')"

storage_driver="${STORAGE_DRIVER:-}"
if [[ -z "$storage_driver" && -f "$env_file" ]]; then
  storage_driver="$(awk -F= '$1 == "STORAGE_DRIVER" {print $2}' "$env_file" | tail -n 1 | tr -d '\r\n')"
fi
storage_driver="${storage_driver:-local}"

mkdir -p "$backup_dir"
chmod 700 "$backup_dir" 2>/dev/null || true

# pg_dump 默认在单个 REPEATABLE READ 事务中执行在线一致性快照导出，先写临时文件再原子替换
database_snapshot_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
tmp_dump="$backup_dir/.database.sql.tmp"
rm -f "$tmp_dump"
docker compose --project-name "$project_name" --env-file "$env_file" -f "$compose_file" exec -T db pg_dump \
  --username="$database_user" \
  --no-owner --no-privileges --clean --if-exists \
  "$database_name" > "$tmp_dump"
if [[ ! -s "$tmp_dump" ]]; then
  rm -f "$tmp_dump"
  echo 'pg_dump produced an empty database dump' >&2
  exit 1
fi
mv "$tmp_dump" "$backup_dir/database.sql"
chmod 600 "$backup_dir/database.sql" 2>/dev/null || true

database_sha256="$(sha256sum "$backup_dir/database.sql" | awk '{print $1}')"
printf '%s  database.sql\n' "$database_sha256" > "$backup_dir/database.sql.sha256"

# 可选异地同步（配置 BACKUP_RCLONE_REMOTE 或 BACKUP_SYNC_CMD 时执行，未配置显式跳过）
manifest_root="$(dirname "$backup_dir")"
backup_name="$(basename "${backup_dir%/}")"
remote_sync_status="skipped"
if [[ -n "${BACKUP_RCLONE_REMOTE:-}" ]]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo 'BACKUP_RCLONE_REMOTE is set but rclone binary is missing' >&2
    exit 1
  fi
  rclone copy "$backup_dir" "${BACKUP_RCLONE_REMOTE%/}/$backup_name"
  remote_sync_status="synced:rclone"
  if [[ -n "${BACKUP_R2_RCLONE_SOURCE:-}" ]]; then
    rclone sync "${BACKUP_R2_RCLONE_SOURCE%/}" "${BACKUP_RCLONE_REMOTE%/}/r2-media"
    remote_sync_status="synced:rclone+r2"
  fi
elif [[ -n "${BACKUP_SYNC_CMD:-}" ]]; then
  BACKUP_DIR="$backup_dir" BACKUP_NAME="$backup_name" bash -c "$BACKUP_SYNC_CMD"
  remote_sync_status="synced:cmd"
fi

completed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

tmp_manifest="$backup_dir/.backup-manifest.json.tmp"
cat > "$tmp_manifest" <<EOF
{
  "startedAt": "$started_at",
  "databaseSnapshotAt": "$database_snapshot_at",
  "completedAt": "$completed_at",
  "coverageThroughAt": "$database_snapshot_at",
  "writesQuiesced": false,
  "snapshotMode": "pg-online-hot-backup",
  "storageDriver": "$storage_driver",
  "database": "database.sql",
  "databaseSha256": "$database_sha256",
  "remoteSync": "$remote_sync_status"
}
EOF
mv "$tmp_manifest" "$backup_dir/backup-manifest.json"

latest_manifest="${BACKUP_LATEST_MANIFEST:-$manifest_root/backup-manifest.json}"
mkdir -p "$(dirname "$latest_manifest")"
tmp_latest_manifest="${latest_manifest}.tmp"
cat > "$tmp_latest_manifest" <<EOF
{
  "startedAt": "$started_at",
  "databaseSnapshotAt": "$database_snapshot_at",
  "completedAt": "$completed_at",
  "coverageThroughAt": "$database_snapshot_at",
  "writesQuiesced": false,
  "snapshotMode": "pg-online-hot-backup",
  "storageDriver": "$storage_driver",
  "database": "$backup_name/database.sql",
  "databaseSha256": "$database_sha256",
  "remoteSync": "$remote_sync_status"
}
EOF
mv "$tmp_latest_manifest" "$latest_manifest"
printf 'Online PostgreSQL hot backup written to %s (remoteSync=%s)\n' "$backup_dir" "$remote_sync_status"
