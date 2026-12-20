#!/usr/bin/env bash
# install-pg-backup.sh — 在 PG_HOST 上安装每日 pg_dump 备份。
#
# 用法（首次）：
#   sudo DB_USER=erp_app DB_NAME=postgres deploy/install-pg-backup.sh
#
# 行为：
#   - 复制 deploy/pg-backup.example.sh + backup-db.sh 到 /usr/local/bin/
#   - 写 /etc/erp-backup.env（DATABASE_URL，mode 600，所有者 postgres）
#   - 注册 /etc/cron.d/erp-backup（每日 02:00，postgres 用户跑）
#   - mkdir -p /var/backups/erp，所有权 postgres:postgres
#
# 备份目录：/var/backups/erp；保留 14 天且至少 3 份（改 RETAIN_DAYS/BACKUP_KEEP_MIN）。
# 异地备份：安装时传 BACKUP_RSYNC_TARGET=user@host:/path/ 或
#           BACKUP_RCLONE_TARGET=remote:bucket/path，未传则只在本机并在日志告警。
#           每日备份异地失败默认视为失败（BACKUP_OFFSITE_REQUIRED=1 写入 env）。

set -euo pipefail

DB_USER="${DB_USER:-erp_app}"
DB_NAME="${DB_NAME:-postgres}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5433}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp}"
RETAIN_DAYS="${RETAIN_DAYS:-14}"
BACKUP_KEEP_MIN="${BACKUP_KEEP_MIN:-3}"
BACKUP_RSYNC_TARGET="${BACKUP_RSYNC_TARGET:-}"
BACKUP_RCLONE_TARGET="${BACKUP_RCLONE_TARGET:-}"
BACKUP_NAS_TARGET="${BACKUP_NAS_TARGET:-}"
ERP_FILE_STORE_DIR="${ERP_FILE_STORE_DIR:-}"
# 本脚本与 pg-backup.example.sh 同目录（可单独 scp 整个 deploy/ 到 /tmp/erp-deploy）
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"

[[ $EUID -eq 0 ]] || { echo "请用 sudo 运行" >&2; exit 1; }
command -v pg_dump >/dev/null || { echo "pg_dump 未安装；apt-get install -y postgresql-client" >&2; exit 1; }
id postgres >/dev/null 2>&1 || { echo "缺 postgres 系统用户" >&2; exit 1; }

if [[ -z "${DB_PASS:-}" ]]; then
  read -rsp "请输入 ${DB_USER}@${DB_HOST}:${DB_PORT} 的密码（用于 pg_dump 连接）: " DB_PASS
  echo
fi
[[ -n "$DB_PASS" ]] || { echo "密码不能为空（可设环境变量 DB_PASS）" >&2; exit 1; }

install -m 700 -o postgres -g postgres "$SRC_DIR/pg-backup.example.sh" /usr/local/bin/erp-backup
install -m 700 -o postgres -g postgres "$SRC_DIR/backup-db.sh" /usr/local/bin/erp-backup-db
install -m 700 -o postgres -g postgres "$SRC_DIR/restore-drill.sh" /usr/local/bin/erp-restore-drill

install -m 600 -o postgres -g postgres /dev/null /etc/erp-backup.env
cat >/etc/erp-backup.env <<EOF
DATABASE_URL=postgresql://${DB_USER}:${DB_PASS}@${DB_HOST}:${DB_PORT}/${DB_NAME}
BACKUP_DIR=${BACKUP_DIR}
RETAIN_DAYS=${RETAIN_DAYS}
BACKUP_KEEP_MIN=${BACKUP_KEEP_MIN}
BACKUP_RSYNC_TARGET=${BACKUP_RSYNC_TARGET}
BACKUP_RCLONE_TARGET=${BACKUP_RCLONE_TARGET}
BACKUP_NAS_TARGET=${BACKUP_NAS_TARGET}
ERP_FILE_STORE_DIR=${ERP_FILE_STORE_DIR}
BACKUP_NAS_RETAIN_DAYS=7
BACKUP_NAS_KEEP_WEEKS=4
BACKUP_OFFSITE_REQUIRED=1
EOF
chmod 600 /etc/erp-backup.env
chown postgres:postgres /etc/erp-backup.env

if [[ -z "$BACKUP_NAS_TARGET" && -z "$BACKUP_RSYNC_TARGET" && -z "$BACKUP_RCLONE_TARGET" ]]; then
  echo "WARNING: 未配置异地备份目标，备份只在本机。建议重跑并传 BACKUP_RSYNC_TARGET 或 BACKUP_RCLONE_TARGET" >&2
fi

mkdir -p "$BACKUP_DIR"
chown postgres:postgres "$BACKUP_DIR"
chmod 750 "$BACKUP_DIR"

cat >/etc/cron.d/erp-backup <<'EOF'
# ERP daily PG dump
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 2 * * * postgres set -a; . /etc/erp-backup.env; set +a; /usr/local/bin/erp-backup >>/var/log/erp-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/erp-backup
touch /var/log/erp-backup.log
chown postgres:postgres /var/log/erp-backup.log

cat <<EOF

==> 完成。
  立即跑一次验证：
    sudo -u postgres bash -lc 'set -a; . /etc/erp-backup.env; set +a; /usr/local/bin/erp-backup'
  应当在 ${BACKUP_DIR}/ 下看到 erp-YYYYMMDD-HHMMSS.dump（及 .sha256）
  恢复演练（恢复到临时空库，不触碰生产，见 docs/backup-restore.md）：
    CONFIRM_RESTORE_DRILL=1 RESTORE_DATABASE_URL='postgres://.../erp_restore_drill' \
      /usr/local/bin/erp-restore-drill ${BACKUP_DIR}/erp-XXXX.dump
EOF
