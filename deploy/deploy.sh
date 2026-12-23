#!/usr/bin/env bash
set -euo pipefail

# 单站云相册 Docker 部署脚本：生成 6 位随机 Base62 管理入口并完成 Compose 构建、迁移与健康检查
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${ENV_FILE:-${SCRIPT_DIR}/.env}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-album-cloud-prod}"
HTTP_PORT_OVERRIDE="${HTTP_PORT:-}"
ROTATE_ADMIN_ENTRY=0
ALLOW_LOCAL_DEPLOY="${ALLOW_LOCAL_DEPLOY:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    --project-name)
      PROJECT_NAME="$2"
      shift 2
      ;;
    --rotate-admin-entry)
      ROTATE_ADMIN_ENTRY=1
      shift
      ;;
    --allow-local)
      ALLOW_LOCAL_DEPLOY=1
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

generate_base62_6() {
  python3 - <<'PY'
import secrets
alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
print("".join(secrets.choice(alphabet) for _ in range(6)))
PY
}

generate_hex_secret() {
  python3 - <<'PY'
import secrets
print(secrets.token_hex(24))
PY
}

read_env_value() {
  local key="$1"
  if [[ -f "${ENV_FILE}" ]]; then
    python3 - "${ENV_FILE}" "${key}" <<'PY'
import pathlib, sys

path = pathlib.Path(sys.argv[1])
key = sys.argv[2]
prefix = f"{key}="
result = ""
for raw_line in path.read_text(encoding="utf-8").splitlines():
    line = raw_line.rstrip("\r")
    if not line.startswith(prefix):
        continue
    val = line[len(prefix):].strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
        val = val[1:-1]
    result = val
print(result)
PY
  fi
}

upsert_env_value() {
  local key="$1"
  local value="$2"
  python3 - "$ENV_FILE" "$key" "$value" <<'PY'
import os, pathlib, sys

path = pathlib.Path(sys.argv[1])
key = sys.argv[2]
value = sys.argv[3]
lines = path.read_text().splitlines() if path.exists() else []
prefix = f"{key}="
updated = False
out = []
for line in lines:
    if line.startswith(prefix):
        out.append(f"{prefix}{value}")
        updated = True
    else:
        out.append(line)
if not updated:
    out.append(f"{prefix}{value}")
path.write_text("\n".join(out) + "\n")
os.chmod(path, 0o600)
PY
}

mkdir -p "$(dirname "${ENV_FILE}")"
touch "${ENV_FILE}"
chmod 600 "${ENV_FILE}"

CURRENT_CODE="$(read_env_value ADMIN_ENTRY_CODE)"
if [[ "${ROTATE_ADMIN_ENTRY}" -eq 1 || ! "${CURRENT_CODE}" =~ ^[0-9a-zA-Z]{6}$ ]]; then
  ADMIN_ENTRY_CODE="$(generate_base62_6)"
  upsert_env_value "ADMIN_ENTRY_CODE" "${ADMIN_ENTRY_CODE}"
else
  ADMIN_ENTRY_CODE="${CURRENT_CODE}"
fi

HTTP_PORT="${HTTP_PORT_OVERRIDE:-$(read_env_value HTTP_PORT)}"
HTTP_PORT="${HTTP_PORT:-18080}"
upsert_env_value "HTTP_PORT" "${HTTP_PORT}"

POSTGRES_DB="$(read_env_value POSTGRES_DB)"
POSTGRES_DB="${POSTGRES_DB:-album_cloud}"
upsert_env_value "POSTGRES_DB" "${POSTGRES_DB}"

POSTGRES_USER="$(read_env_value POSTGRES_USER)"
POSTGRES_USER="${POSTGRES_USER:-album}"
upsert_env_value "POSTGRES_USER" "${POSTGRES_USER}"

POSTGRES_PASSWORD="$(read_env_value POSTGRES_PASSWORD)"
if [[ -z "${POSTGRES_PASSWORD}" ]]; then
  POSTGRES_PASSWORD="$(generate_hex_secret)"
  upsert_env_value "POSTGRES_PASSWORD" "${POSTGRES_PASSWORD}"
fi

SESSION_SECRET="$(read_env_value SESSION_SECRET)"
if [[ ${#SESSION_SECRET} -lt 32 ]]; then
  SESSION_SECRET="$(generate_hex_secret)"
  upsert_env_value "SESSION_SECRET" "${SESSION_SECRET}"
fi

is_local_or_placeholder_url() {
  python3 - "$1" <<'PY'
import sys, urllib.parse

raw = sys.argv[1].strip()
parsed = urllib.parse.urlparse(raw)
host = (parsed.hostname or "").strip().lower().strip("[]")
exact = {
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "::1",
    "example.com",
    "example.org",
    "example.net",
    "example.test",
}
suffixes = (
    ".localhost",
    ".local",
    ".example",
    ".example.com",
    ".example.org",
    ".example.net",
    ".example.test",
)
if not host or host in exact or any(host.endswith(s) for s in suffixes):
    sys.exit(0)
sys.exit(1)
PY
}

is_local_or_placeholder_email() {
  python3 - "$1" <<'PY'
import sys

email = sys.argv[1].strip()
host = email.split("@", 1)[1].strip().lower().strip("[]") if "@" in email else ""
exact = {
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "::1",
    "example.com",
    "example.org",
    "example.net",
    "example.test",
}
suffixes = (
    ".localhost",
    ".local",
    ".example",
    ".example.com",
    ".example.org",
    ".example.net",
    ".example.test",
)
if not host or host in exact or any(host.endswith(s) for s in suffixes):
    sys.exit(0)
sys.exit(1)
PY
}

APP_ORIGIN="$(read_env_value APP_ORIGIN)"
PUBLIC_BASE_URL="$(read_env_value PUBLIC_BASE_URL)"
if [[ "${ALLOW_LOCAL_DEPLOY}" -eq 1 ]]; then
  APP_ORIGIN="${APP_ORIGIN:-http://127.0.0.1:${HTTP_PORT}}"
  PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-http://127.0.0.1:${HTTP_PORT}}"
else
  if [[ -z "${APP_ORIGIN}" || -z "${PUBLIC_BASE_URL}" ]]; then
    echo "ERROR: APP_ORIGIN and PUBLIC_BASE_URL must be explicitly set in ${ENV_FILE} for public deployment (or pass --allow-local for loopback smoke test)." >&2
    exit 1
  fi
  if is_local_or_placeholder_url "${APP_ORIGIN}" || is_local_or_placeholder_url "${PUBLIC_BASE_URL}"; then
    echo "ERROR: APP_ORIGIN/PUBLIC_BASE_URL cannot point to localhost, loopback, .local, or example.* in public deployment." >&2
    exit 1
  fi
fi
upsert_env_value "APP_ORIGIN" "${APP_ORIGIN}"
upsert_env_value "PUBLIC_BASE_URL" "${PUBLIC_BASE_URL}"

NODE_ENV_VAL="$(read_env_value NODE_ENV || true)"
if [[ -z "${NODE_ENV_VAL}" ]]; then
  if [[ "${ALLOW_LOCAL_DEPLOY}" -eq 1 ]]; then
    NODE_ENV_VAL="development"
  else
    NODE_ENV_VAL="production"
  fi
fi
if [[ "${ALLOW_LOCAL_DEPLOY}" -eq 1 && "${NODE_ENV_VAL}" == "production" ]] && (is_local_or_placeholder_url "${APP_ORIGIN}" || is_local_or_placeholder_url "${PUBLIC_BASE_URL}"); then
  echo "ERROR: --allow-local loopback URLs cannot run with NODE_ENV=production; set NODE_ENV=development or configure public URLs." >&2
  exit 1
fi
upsert_env_value "NODE_ENV" "${NODE_ENV_VAL}"
if [[ -z "$(read_env_value COOKIE_SECURE)" ]]; then
  if [[ "${ALLOW_LOCAL_DEPLOY}" -ne 1 && "${APP_ORIGIN}" == https://* ]]; then
    upsert_env_value "COOKIE_SECURE" "true"
  else
    upsert_env_value "COOKIE_SECURE" "false"
  fi
fi
[[ -n "$(read_env_value LOG_LEVEL)" ]] || upsert_env_value "LOG_LEVEL" "info"
[[ -n "$(read_env_value MAX_UPLOAD_BYTES)" ]] || upsert_env_value "MAX_UPLOAD_BYTES" "134217728"

SITE_NAME="$(read_env_value SITE_NAME)"
if [[ -z "${SITE_NAME}" ]]; then
  echo "ERROR: SITE_NAME must be explicitly configured in ${ENV_FILE}." >&2
  exit 1
fi
upsert_env_value "SITE_NAME" "${SITE_NAME}"

ADMIN_EMAIL="$(read_env_value ADMIN_EMAIL)"
if [[ -z "${ADMIN_EMAIL}" ]]; then
  echo "ERROR: ADMIN_EMAIL must be explicitly configured in ${ENV_FILE} (placeholder .local or example.* emails are prohibited)." >&2
  exit 1
fi
if [[ "${ALLOW_LOCAL_DEPLOY}" -ne 1 ]] && is_local_or_placeholder_email "${ADMIN_EMAIL}"; then
  echo "ERROR: ADMIN_EMAIL cannot use .local or example.* domains in public deployment." >&2
  exit 1
fi
upsert_env_value "ADMIN_EMAIL" "${ADMIN_EMAIL}"

ADMIN_PASSWORD="$(read_env_value ADMIN_PASSWORD)"
if [[ -z "${ADMIN_PASSWORD}" ]]; then
  ADMIN_PASSWORD="Admin_$(generate_hex_secret | cut -c1-24)"
  upsert_env_value "ADMIN_PASSWORD" "${ADMIN_PASSWORD}"
fi

VAPID_PUBLIC_KEY="$(read_env_value VAPID_PUBLIC_KEY)"
VAPID_PRIVATE_KEY="$(read_env_value VAPID_PRIVATE_KEY)"
VAPID_SUBJECT="$(read_env_value VAPID_SUBJECT)"
PUSH_SUBSCRIPTION_ENCRYPTION_KEY="$(read_env_value PUSH_SUBSCRIPTION_ENCRYPTION_KEY)"
if [[ -z "${VAPID_PUBLIC_KEY}" || -z "${VAPID_PRIVATE_KEY}" ]]; then
  read -r GEN_VAPID_PUB GEN_VAPID_PRIV < <(
    node --input-type=module -e '
      import crypto from "node:crypto";
      const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = privateKey.export({ format: "jwk" });
      const pub = Buffer.concat([
        Buffer.from([0x04]),
        Buffer.from(jwk.x, "base64url"),
        Buffer.from(jwk.y, "base64url"),
      ]).toString("base64url");
      console.log(`${pub} ${jwk.d}`);
    '
  )
  # 任一侧缺失时成对刷新公私钥，避免单侧补齐导致 VAPID 签名校验失败
  upsert_env_value "VAPID_PUBLIC_KEY" "${GEN_VAPID_PUB}"
  upsert_env_value "VAPID_PRIVATE_KEY" "${GEN_VAPID_PRIV}"
fi
[[ -n "${VAPID_SUBJECT}" ]] || upsert_env_value "VAPID_SUBJECT" "mailto:${ADMIN_EMAIL}"
if [[ -z "${PUSH_SUBSCRIPTION_ENCRYPTION_KEY}" ]]; then
  GEN_PUSH_ENC_KEY="$(node --input-type=module -e 'import crypto from "node:crypto"; console.log(crypto.randomBytes(32).toString("base64url"));')"
  upsert_env_value "PUSH_SUBSCRIPTION_ENCRYPTION_KEY" "${GEN_PUSH_ENC_KEY}"
fi

validate_public_https_url() {
  local name="$1"
  local value="$2"
  if [[ -n "${value}" ]] && { [[ "${value}" != https://* ]] || is_local_or_placeholder_url "${value}"; }; then
    echo "ERROR: ${name} must use HTTPS and a non-placeholder host in public deployment." >&2
    exit 1
  fi
}

STORAGE_DRIVER_VAL="$(read_env_value STORAGE_DRIVER || true)"
STORAGE_DRIVER_VAL="${STORAGE_DRIVER_VAL:-local}"
if [[ "${STORAGE_DRIVER_VAL}" == "s3" ]]; then
  if [[ -z "$(read_env_value S3_BUCKET)" || -z "$(read_env_value S3_ACCESS_KEY_ID)" || -z "$(read_env_value S3_SECRET_ACCESS_KEY)" ]]; then
    echo "ERROR: STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY in ${ENV_FILE}." >&2
    exit 1
  fi
  if [[ "${ALLOW_LOCAL_DEPLOY}" -ne 1 ]]; then
    validate_public_https_url "S3_ENDPOINT" "$(read_env_value S3_ENDPOINT || true)"
  fi
fi
if [[ "${ALLOW_LOCAL_DEPLOY}" -ne 1 ]]; then
  validate_public_https_url "R2_PUBLIC_WORKER_ORIGIN" "$(read_env_value R2_PUBLIC_WORKER_ORIGIN || true)"
fi
CF_ZONE_VAL="$(read_env_value CLOUDFLARE_ZONE_ID || true)"
CF_PURGE_VAL="$(read_env_value CLOUDFLARE_PURGE_TOKEN || true)"
if [[ -n "${CF_ZONE_VAL}" && -z "${CF_PURGE_VAL}" ]] || [[ -z "${CF_ZONE_VAL}" && -n "${CF_PURGE_VAL}" ]]; then
  echo "ERROR: CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN must be configured together." >&2
  exit 1
fi

COMPOSE_FILES=(-f "${SCRIPT_DIR}/compose.yaml")
if [[ -f "${SCRIPT_DIR}/compose.local.yaml" ]]; then
  COMPOSE_FILES+=(-f "${SCRIPT_DIR}/compose.local.yaml")
fi
COMPOSE_CMD=(docker compose --project-name "${PROJECT_NAME}" --env-file "${ENV_FILE}" "${COMPOSE_FILES[@]}")

cd "${REPO_ROOT}"
mkdir -p data/postgres data/media backups
# api/worker 容器以 node(1000:1000) 运行，确保宿主机 bind-mount 的 data/media 具备最小必要权限
chown -R 1000:1000 data/media 2>/dev/null || chmod 775 data/media || true
# 开发仓库直接部署时先打包纯运行时产物（发布目录则已携带 runtime/）
if [[ -f "${REPO_ROOT}/scripts/build-release.mjs" ]]; then
  VITE_ADMIN_ENTRY_CODE="${ADMIN_ENTRY_CODE}" node "${REPO_ROOT}/scripts/build-release.mjs"
elif [[ ! -d "${REPO_ROOT}/runtime/api/dist" || ! -d "${REPO_ROOT}/runtime/web/public" || ! -d "${REPO_ROOT}/runtime/web/admin" ]]; then
  echo "Missing runtime artifacts in ${REPO_ROOT}/runtime" >&2
  exit 1
elif [[ -f "${REPO_ROOT}/SHA256SUMS.txt" ]]; then
  # 纯运行态发布目录部署前执行全量文件摘要校验，确保构建产物与上线内容一致
  sha256sum -c "${REPO_ROOT}/SHA256SUMS.txt" --quiet
  echo "SHA256SUMS_VERIFIED root=${REPO_ROOT}"
fi
# 先构建镜像并等待数据库就绪，停用旧业务容器后再执行迁移前备份、Schema 迁移与单店初始化
"${COMPOSE_CMD[@]}" build
"${COMPOSE_CMD[@]}" up -d --wait db
"${COMPOSE_CMD[@]}" stop api lifecycle task-worker web >/dev/null 2>&1 || true
if ! EXISTING_TABLES="$("${COMPOSE_CMD[@]}" exec -T db psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';")"; then
  echo "ERROR: Failed to inspect existing database tables before migration." >&2
  exit 1
fi
EXISTING_TABLES="$(printf '%s' "${EXISTING_TABLES}" | tr -d '[:space:]')"
if ! [[ "${EXISTING_TABLES}" =~ ^[0-9]+$ ]]; then
  echo "ERROR: Unexpected table count output from PostgreSQL: ${EXISTING_TABLES}" >&2
  exit 1
fi
if [[ "${EXISTING_TABLES}" -gt 0 ]]; then
  BACKUP_TS="$(date -u +%Y%m%dT%H%M%SZ)"
  BACKUP_TARGET="backups/pre-migrate-${BACKUP_TS}.sql.gz"
  BACKUP_TMP="${BACKUP_TARGET}.tmp.$$"
  if ! (
    umask 077
    "${COMPOSE_CMD[@]}" exec -T db pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" | gzip -c > "${BACKUP_TMP}"
  ); then
    rm -f "${BACKUP_TMP}"
    echo "ERROR: Pre-migration pg_dump failed." >&2
    exit 1
  fi
  chmod 600 "${BACKUP_TMP}"
  mv -f "${BACKUP_TMP}" "${BACKUP_TARGET}"
fi
"${COMPOSE_CMD[@]}" run --rm --no-deps api node dist/db/migrate.js
# 初始化单店默认记录（仅在 organizations 为空时写入，管理员凭证由环境变量托管）
"${COMPOSE_CMD[@]}" run --rm --no-deps api node dist/cli/init-store.js
"${COMPOSE_CMD[@]}" up -d --remove-orphans

for attempt in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${HTTP_PORT}/health/ready" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

curl -fsS "http://127.0.0.1:${HTTP_PORT}/health/ready" >/dev/null
curl -fsS "http://127.0.0.1:${HTTP_PORT}/" >/dev/null
curl -fsS "http://127.0.0.1:${HTTP_PORT}/${ADMIN_ENTRY_CODE}/login" >/dev/null

echo "DEPLOY_OK project=${PROJECT_NAME} env=${ENV_FILE}"
echo "PUBLIC_URL=http://127.0.0.1:${HTTP_PORT}/"
echo "ADMIN_ENTRY_URL=http://127.0.0.1:${HTTP_PORT}/${ADMIN_ENTRY_CODE}/login"
echo "ADMIN_EMAIL=${ADMIN_EMAIL}"
