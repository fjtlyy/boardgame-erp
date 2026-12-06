#!/usr/bin/env bash
# 示例：每日 cron 备份（crontab: 0 2 * * * /opt/erp/deploy/pg-backup.example.sh）
# 修改 BACKUP_DIR / DATABASE_URL / 保留天数后使用。

set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp-pg}"
RETAIN_DAYS="${RETAIN_DAYS:-7}"
mkdir -p "$BACKUP_DIR"

# 从环境文件读取（与 Next 共用），或在此处 export DATABASE_URL=...
# shellcheck source=/dev/null
[[ -f /etc/erp.env ]] && source /etc/erp.env

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL not set" >&2
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
FILE="$BACKUP_DIR/erp-${STAMP}.dump"
pg_dump --dbname="$DATABASE_URL" -Fc -f "$FILE"
echo "Wrote $FILE"

find "$BACKUP_DIR" -name 'erp-*.dump' -mtime "+${RETAIN_DAYS}" -delete 2>/dev/null || true
