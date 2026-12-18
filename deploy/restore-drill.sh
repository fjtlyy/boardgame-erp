#!/usr/bin/env bash
# restore-drill.sh — 备份恢复演练：把备份恢复到一个临时空库并冒烟核对。
#
# 绝不自动覆盖生产：目标库必须由 RESTORE_DATABASE_URL 显式给出，
# 且不能与 DATABASE_URL（生产）相同；目标库已有 erp 表时默认拒绝。
#
# 用法：
#   # 1) 先建临时空库（在 PG 主机上，库名自取，如 erp_restore_drill）
#   #    createdb -h <PG_HOST> -p <PG_PORT> -U <管理员> erp_restore_drill
#   # 2) 演练
#   CONFIRM_RESTORE_DRILL=1 \
#   RESTORE_DATABASE_URL='postgres://用户:密码@主机:端口/erp_restore_drill' \
#     deploy/restore-drill.sh /var/backups/erp-pg/erp-YYYYMMDD-HHMMSS.dump
#   # 3) 演练完删临时库：dropdb ... erp_restore_drill
#
# 环境变量：
#   RESTORE_DATABASE_URL  临时库连接串（必填）
#   CONFIRM_RESTORE_DRILL 必须 =1（防误跑）
#   DATABASE_URL          生产连接串（可选；设了则校验两者不同）
#   ALLOW_NONEMPTY_TARGET 1=允许目标库已有 erp 表（会先 DROP SCHEMA erp 再恢复，慎用）

set -euo pipefail

err() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

BACKUP_FILE="${1:-}"
[[ -n "$BACKUP_FILE" ]] || err "用法：CONFIRM_RESTORE_DRILL=1 RESTORE_DATABASE_URL=... deploy/restore-drill.sh <备份文件.dump>"
[[ -f "$BACKUP_FILE" ]] || err "备份文件不存在：$BACKUP_FILE"
[[ -s "$BACKUP_FILE" ]] || err "备份文件为空：$BACKUP_FILE"
[[ "${CONFIRM_RESTORE_DRILL:-}" == "1" ]] || err "请显式 CONFIRM_RESTORE_DRILL=1 确认这是恢复演练（目标必须是临时库）"
[[ -n "${RESTORE_DATABASE_URL:-}" ]] || err "RESTORE_DATABASE_URL 未设置（临时空库连接串）"
if [[ -n "${DATABASE_URL:-}" && "$RESTORE_DATABASE_URL" == "$DATABASE_URL" ]]; then
  err "RESTORE_DATABASE_URL 与生产 DATABASE_URL 相同，拒绝执行：演练只能恢复到临时库"
fi
command -v pg_restore >/dev/null 2>&1 || err "pg_restore 未安装；apt-get install -y postgresql-client"
command -v psql >/dev/null 2>&1 || err "psql 未安装；apt-get install -y postgresql-client"

echo "校验备份可读：$BACKUP_FILE"
pg_restore --list "$BACKUP_FILE" >/dev/null || err "备份不可读（pg_restore --list 失败）"
if [[ -f "${BACKUP_FILE}.sha256" ]] && command -v sha256sum >/dev/null 2>&1; then
  (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "$BACKUP_FILE").sha256") \
    || err "校验和不一致，备份文件可能已损坏"
  echo "校验和一致"
fi

EXISTING="$(psql "$RESTORE_DATABASE_URL" -tA -c \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='erp'" 2>/dev/null)" \
  || err "连不上目标临时库（检查 RESTORE_DATABASE_URL 与临时库是否已创建）"
if [[ "$EXISTING" != "0" ]]; then
  if [[ "${ALLOW_NONEMPTY_TARGET:-}" == "1" ]]; then
    echo "目标库已有 $EXISTING 张 erp 表，ALLOW_NONEMPTY_TARGET=1：先 DROP SCHEMA erp CASCADE"
    psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -c "DROP SCHEMA erp CASCADE" >/dev/null
  else
    err "目标库已有 $EXISTING 张 erp 表，不是空库。若确认是可丢弃的演练库，设 ALLOW_NONEMPTY_TARGET=1 重跑"
  fi
fi

echo "恢复到临时库中（不触碰生产）…"
pg_restore --dbname="$RESTORE_DATABASE_URL" --no-owner --no-privileges "$BACKUP_FILE" \
  || err "pg_restore 恢复失败"

echo "冒烟核对："
psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -tA <<'SQL'
SELECT 'erp 表数量: ' || count(*) FROM information_schema.tables
 WHERE table_schema='erp' AND table_type='BASE TABLE';
SELECT '已应用迁移数: ' || count(*) || '，最新: ' || COALESCE(max(version),'无')
  FROM erp.schema_migrations;
SELECT '用户数: ' || count(*) FROM erp.users;
SELECT '订单数: ' || count(*) FROM erp.orders;
SELECT '客户数: ' || count(*) FROM erp.customers;
SQL

echo "恢复演练完成。核对上面数字与生产大致一致后，删除临时库即可（dropdb）。"
