#!/usr/bin/env bash
# backup-db.sh — ERP PostgreSQL 备份（每日 cron 与部署迁移前共用）。
#
# 用法：
#   deploy/backup-db.sh                  # 每日备份，文件 erp-YYYYMMDD-HHMMSS.dump
#   BACKUP_LABEL=pre-migrate deploy/backup-db.sh
#                                        # 部署迁移前备份，文件 erp-pre-migrate-*.dump
#
# 环境变量：
#   DATABASE_URL            连接串；未设时从 ENV_FILE（默认 /etc/erp.env）读取
#   ENV_FILE                环境文件路径（默认 /etc/erp.env）
#   BACKUP_DIR              备份目录（默认 /var/backups/erp-pg）
#   BACKUP_LABEL            文件名标签（默认空；只允许字母数字与连字符）
#   RETAIN_DAYS             本机保留天数（默认 14；只清理同标签的过期备份）
#   BACKUP_KEEP_MIN         无论多旧至少保留的最新份数（默认 3，防长期停机后清光）
#   BACKUP_RSYNC_TARGET     异地目标（rsync 语法，如 user@host:/path/）；未设=未启用异地
#   BACKUP_RCLONE_TARGET    异地目标（rclone 语法，如 remote:bucket/path）；与 rsync 二选一
#   ERP_FILE_STORE_DIR      印刷稿磁盘目录；设了则与 DB 同时间戳打包 tar 一起备份到 NAS
#   BACKUP_NAS_TARGET       NAS 目标（rsync 语法，如 user@nas:/volume1/erp-backup/）；优先于 RSYNC_TARGET
#   BACKUP_ALERT_WEBHOOK    失败告警 webhook URL（只走 env，不打印）
#   BACKUP_OFFSITE_REQUIRED 1=异地同步失败视为备份失败（默认 0：本地备份已校验通过，
#                           异地失败只告警不阻断部署；每日 cron 建议设 1 让失败显形）
#
# 行为：pg_dump 自定义格式（-Fc，含 order_files 的 bytea 文件内容，体积随附件增长）
#   → 临时文件落盘 → 非空校验 + pg_restore --list 可读校验 → 原子改名
#   → 写 .sha256 校验和 → 异地同步（可选）→ 按保留策略清理过期备份。
# 任一步失败退出码非 0 且不留下半成品 .dump，调用方（部署脚本）据此中止。

set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/erp.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp-pg}"
BACKUP_LABEL="${BACKUP_LABEL:-}"
RETAIN_DAYS="${RETAIN_DAYS:-14}"
BACKUP_KEEP_MIN="${BACKUP_KEEP_MIN:-3}"
BACKUP_OFFSITE_REQUIRED="${BACKUP_OFFSITE_REQUIRED:-0}"

err()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
STATUS_FILE="${BACKUP_STATUS_FILE:-$BACKUP_DIR/backup-status.json}"
write_status() { # $1=ok|failed $2=message
  mkdir -p "$BACKUP_DIR" 2>/dev/null || true
  printf '{"status":"%s","at":"%s","message":"%s"}\n' "$1" "$(date -Iseconds)" "$2" > "$STATUS_FILE" 2>/dev/null || true
}
alert_fail() {
  write_status failed "$1"
  if [[ -n "${BACKUP_ALERT_WEBHOOK:-}" ]] && command -v curl >/dev/null 2>&1; then
    curl -fsS -m 10 -X POST -H 'Content-Type: application/json' \
      -d "{\"text\":\"ERP 备份失败: $1\"}" "$BACKUP_ALERT_WEBHOOK" >/dev/null 2>&1 || true
  fi
}
trap 'alert_fail "backup-db.sh 异常退出（行 $LINENO）"' ERR

[[ "$BACKUP_LABEL" =~ ^[A-Za-z0-9-]*$ ]] || err "BACKUP_LABEL 只允许字母数字与连字符：$BACKUP_LABEL"
[[ "$RETAIN_DAYS" =~ ^[0-9]+$ ]] || err "RETAIN_DAYS 必须是整数天数：$RETAIN_DAYS"
[[ "$BACKUP_KEEP_MIN" =~ ^[0-9]+$ ]] || err "BACKUP_KEEP_MIN 必须是整数：$BACKUP_KEEP_MIN"

command -v pg_dump >/dev/null 2>&1 || err "pg_dump 未安装；apt-get install -y postgresql-client"
command -v pg_restore >/dev/null 2>&1 || err "pg_restore 未安装（备份校验需要）；apt-get install -y postgresql-client"

if [[ -z "${DATABASE_URL:-}" && -f "$ENV_FILE" ]]; then
  # 只取 DATABASE_URL 一行，不整体 source 环境文件（避免执行其中任意内容）
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
  DATABASE_URL="${DATABASE_URL%\"}"; DATABASE_URL="${DATABASE_URL#\"}"
  DATABASE_URL="${DATABASE_URL%\'}"; DATABASE_URL="${DATABASE_URL#\'}"
fi
[[ -n "${DATABASE_URL:-}" ]] || err "DATABASE_URL 未设置且 $ENV_FILE 中没有"

mkdir -p "$BACKUP_DIR"
[[ -w "$BACKUP_DIR" ]] || err "备份目录不可写：$BACKUP_DIR"

PREFIX="erp"
[[ -n "$BACKUP_LABEL" ]] && PREFIX="erp-${BACKUP_LABEL}"
STAMP="$(date +%Y%m%d-%H%M%S)"
FILE="$BACKUP_DIR/${PREFIX}-${STAMP}.dump"
TMP_FILE="${FILE}.tmp.$$"
trap 'rm -f "$TMP_FILE"' EXIT

# pg_dump 客户端主版本须 >= 服务器主版本，否则明确报错不生成半成品
if command -v psql >/dev/null 2>&1; then
  SERVER_MAJOR="$(psql "$DATABASE_URL" -tAc 'show server_version_num' 2>/dev/null | cut -c1-2 || true)"
  CLIENT_MAJOR="$(pg_dump --version | grep -oE '[0-9]+' | head -1 || true)"
  if [[ -n "$SERVER_MAJOR" && -n "$CLIENT_MAJOR" && "$CLIENT_MAJOR" -lt "$SERVER_MAJOR" ]]; then
    alert_fail "pg_dump 客户端 $CLIENT_MAJOR 低于服务器 $SERVER_MAJOR"
    err "pg_dump 客户端主版本 $CLIENT_MAJOR 低于服务器 $SERVER_MAJOR：请安装 postgresql-client-$SERVER_MAJOR 后重试"
  fi
fi
echo "备份中（pg_dump -Fc，含附件 bytea，体积随文件量增长）→ $FILE"
pg_dump --dbname="$DATABASE_URL" -Fc -f "$TMP_FILE" \
  || err "pg_dump 失败，未生成备份"

[[ -s "$TMP_FILE" ]] || err "备份文件为空，视为失败：$TMP_FILE"
pg_restore --list "$TMP_FILE" >/dev/null \
  || err "备份校验失败（pg_restore --list 不可读），视为失败"

mv "$TMP_FILE" "$FILE"
trap - EXIT
chmod 600 "$FILE" 2>/dev/null || true
SIZE="$(du -h "$FILE" | cut -f1)"
echo "备份完成并通过可读校验：$FILE（$SIZE）"

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$BACKUP_DIR" && sha256sum "$(basename "$FILE")" > "$(basename "$FILE").sha256")
  echo "校验和：${FILE}.sha256"
fi

# ── 文件目录同时间点打包（与 DB 同一 STAMP，恢复时配对）────────────────────
FILES_TAR=""
if [[ -n "${ERP_FILE_STORE_DIR:-}" && -d "${ERP_FILE_STORE_DIR}" ]]; then
  FILES_TAR="$BACKUP_DIR/${PREFIX}-${STAMP}-files.tar.gz"
  tar -czf "$FILES_TAR.tmp" -C "$(dirname "$ERP_FILE_STORE_DIR")" "$(basename "$ERP_FILE_STORE_DIR")" \
    || { alert_fail "文件目录打包失败"; err "文件目录打包失败：$ERP_FILE_STORE_DIR"; }
  mv "$FILES_TAR.tmp" "$FILES_TAR"
  (cd "$BACKUP_DIR" && sha256sum "$(basename "$FILES_TAR")" > "$(basename "$FILES_TAR").sha256")
  echo "文件目录备份：$FILES_TAR"
elif [[ -n "${ERP_FILE_STORE_DIR:-}" ]]; then
  warn "ERP_FILE_STORE_DIR 已配置但目录不存在，跳过文件打包：$ERP_FILE_STORE_DIR"
fi

# ── 异地同步（可选，NAS 优先）───────────────────────────────────────────────────────────────────────────────────────────────────────
offsite_failed=0
BACKUP_RSYNC_TARGET="${BACKUP_NAS_TARGET:-${BACKUP_RSYNC_TARGET:-}}"
if [[ -n "${BACKUP_RSYNC_TARGET:-}" ]]; then
  command -v rsync >/dev/null 2>&1 || err "已配置 BACKUP_RSYNC_TARGET 但 rsync 未安装"
  echo "异地同步（rsync）→ $BACKUP_RSYNC_TARGET"
  rsync -a "$FILE" "${FILE}.sha256" ${FILES_TAR:+"$FILES_TAR" "${FILES_TAR}.sha256"} "$BACKUP_RSYNC_TARGET" 2>/dev/null \
    || rsync -a "$FILE" "$BACKUP_RSYNC_TARGET" \
    || offsite_failed=1
elif [[ -n "${BACKUP_RCLONE_TARGET:-}" ]]; then
  command -v rclone >/dev/null 2>&1 || err "已配置 BACKUP_RCLONE_TARGET 但 rclone 未安装"
  echo "异地同步（rclone）→ $BACKUP_RCLONE_TARGET"
  rclone copy "$FILE" "$BACKUP_RCLONE_TARGET" || offsite_failed=1
else
  warn "未配置异地备份（BACKUP_RSYNC_TARGET / BACKUP_RCLONE_TARGET 均未设）：备份只在本机，本机磁盘损坏即丢失。配置方法见 docs/backup-restore.md"
fi
if [[ $offsite_failed -eq 1 ]]; then
  if [[ "$BACKUP_OFFSITE_REQUIRED" == "1" ]]; then
    err "异地同步失败（BACKUP_OFFSITE_REQUIRED=1，视为备份失败；本地备份保留在 $FILE）"
  fi
  warn "异地同步失败，本地备份已校验通过保留在 $FILE；请检查异地目标连通性"
fi

# ── 保留策略：只清理同标签、超过 RETAIN_DAYS、且不在最新 KEEP_MIN 份之内的 ──
# 按修改时间从新到旧列出同标签备份，跳过前 KEEP_MIN 份，其余过期才删。
# 文件名含时间戳，按名倒序即新→旧（不用 mtime，拷贝/恢复会改 mtime）
mapfile -t ALL < <(ls "$BACKUP_DIR/${PREFIX}-"*.dump 2>/dev/null | sort -r || true)
if [[ ${#ALL[@]} -gt $BACKUP_KEEP_MIN ]]; then
  for old in "${ALL[@]:$BACKUP_KEEP_MIN}"; do
    if [[ -n "$(find "$old" -mtime "+${RETAIN_DAYS}" -print 2>/dev/null)" ]]; then
      echo "清理过期备份（>${RETAIN_DAYS} 天）：$old"
      rm -f "$old" "${old}.sha256" "${old%.dump}-files.tar.gz" "${old%.dump}-files.tar.gz.sha256"
    fi
  done
fi

write_status ok "备份完成 $FILE"
trap - ERR
echo "备份目录现有同标签备份 ${#ALL[@]} 份（保留 ${RETAIN_DAYS} 天、至少 ${BACKUP_KEEP_MIN} 份）：$BACKUP_DIR"
