#!/usr/bin/env bash
# 每日 cron 备份入口（crontab: 0 2 * * * /opt/erp/deploy/pg-backup.example.sh）
# 实际逻辑在同目录 backup-db.sh：校验、保留策略、异地同步都在那里。
# install-pg-backup.sh 会把两个脚本一起装到 /usr/local/bin。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "$SCRIPT_DIR/backup-db.sh" ]]; then
  exec bash "$SCRIPT_DIR/backup-db.sh" "$@"
elif [[ -x /usr/local/bin/erp-backup-db ]]; then
  exec /usr/local/bin/erp-backup-db "$@"
else
  echo "找不到 backup-db.sh（应在同目录或 /usr/local/bin/erp-backup-db）" >&2
  exit 1
fi
