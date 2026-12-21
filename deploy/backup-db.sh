#!/usr/bin/env bash
# backup-db.sh — ERP PostgreSQL 备份（每日 cron 与部署迁移前共用）。
#
# 用法：
#   deploy/backup-db.sh                  # 每日备份，文件 erp-YYYYMMDD-HHMMSS.dump
#   BACKUP_LABEL=pre-migrate deploy/backup-db.sh
#                                        # 部署迁移前备份，文件 erp-pre-migrate-*.dump
#
# 环境变量：
#   以下变量未在进程环境设置时，统一从 ENV_FILE（默认 /etc/erp.env）白名单读取
#   （只取 KEY= 行，不 source 执行文件内容；进程环境优先于文件）
#   DATABASE_URL            连接串
#   ENV_FILE                环境文件路径（默认 /etc/erp.env）
#   BACKUP_DIR              本地备份目录（默认 /var/backups/erp）
#   BACKUP_LABEL            文件名标签（默认空；只允许字母数字与连字符）
#   RETAIN_DAYS             本机保留天数（默认 14；只清理同标签的过期备份）
#   BACKUP_KEEP_MIN         无论多旧至少保留的最新份数（默认 3，防长期停机后清光）
#   BACKUP_RSYNC_TARGET     异地目标（rsync 语法，如 user@host:/path/）；未设=未启用异地
#   BACKUP_RCLONE_TARGET    异地目标（rclone 语法，如 remote:bucket/path）；与 rsync 二选一
#   ERP_FILE_STORE_DIR      印刷稿磁盘目录；设了则与 DB 同时间戳打包 tar 一起备份到 NAS
#   BACKUP_NAS_TARGET       NAS 目标：本地挂载目录（如 /mnt/nas-erp/erp-backup，优先）
#                           或 rsync 语法 user@nas:/volume1/erp-backup/；优先于 RSYNC_TARGET
#   BACKUP_NAS_RETAIN_DAYS  NAS 日备保留天数（默认 7；之后每周留最新 1 份）
#   BACKUP_NAS_KEEP_WEEKS   NAS 周备保留周数（默认 4；超期删除，至少保留最新 1 份）
#   BACKUP_NAS_MOUNT_CHECK  1=本地 NAS 目标必须是已挂载文件系统（默认 1；未挂载直接失败，
#                           不把备份写进本地空目录冒充已同步 NAS；仅测试/特殊场景设 0）
#   BACKUP_ALERT_WEBHOOK    失败告警 webhook URL（只走 env，不打印）
#   BACKUP_OFFSITE_REQUIRED 1=异地同步失败视为备份失败（默认 0：本地备份已校验通过，
#                           异地失败只告警不阻断部署；每日 cron 建议设 1 让失败显形）
#   ERP_PRE_MIGRATE_FILES_BACKUP
#                           迁移前备份（BACKUP_LABEL=pre-migrate）默认只备数据库、
#                           不打包文稿文件目录（文件靠每日 NAS 备份兜底，迁移本身
#                           不改文件）；设 1 恢复迁移前全量打包文件目录（慢）。
#                           每日备份不受此开关影响，始终 DB+文件一起备。
#
# 行为：pg_dump 自定义格式（-Fc，含 order_files 的 bytea 文件内容，体积随附件增长）
#   → 临时文件落盘 → 非空校验 + pg_restore --list 可读校验 → 原子改名
#   → 写 .sha256 校验和 → 异地同步（可选）→ 按保留策略清理过期备份。
# 任一步失败退出码非 0 且不留下半成品 .dump，调用方（部署脚本）据此中止。

set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/erp.env}"

# 从 ENV_FILE 白名单读取未在进程环境设置的变量（不 source，避免执行任意内容）。
# cron 只需 ENV_FILE=/etc/erp.env 一项，文件目录/NAS/保留/告警配置都在 erp.env 里生效。
read_env_file() {
  [[ -f "$ENV_FILE" ]] || return 0
  local key val
  for key in DATABASE_URL ERP_FILE_STORE_DIR BACKUP_DIR BACKUP_NAS_TARGET \
             BACKUP_RSYNC_TARGET BACKUP_RCLONE_TARGET BACKUP_OFFSITE_REQUIRED \
             RETAIN_DAYS BACKUP_KEEP_MIN BACKUP_NAS_RETAIN_DAYS \
             BACKUP_NAS_KEEP_WEEKS BACKUP_NAS_MOUNT_CHECK BACKUP_ALERT_WEBHOOK \
             BACKUP_STATUS_FILE ERP_PRE_MIGRATE_FILES_BACKUP; do
    [[ -n "${!key:-}" ]] && continue
    val="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    if [[ -n "$val" ]]; then printf -v "$key" '%s' "$val"; fi
  done
  return 0
}
read_env_file

BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp}"
BACKUP_LABEL="${BACKUP_LABEL:-}"
RETAIN_DAYS="${RETAIN_DAYS:-14}"
BACKUP_KEEP_MIN="${BACKUP_KEEP_MIN:-3}"
BACKUP_OFFSITE_REQUIRED="${BACKUP_OFFSITE_REQUIRED:-0}"
BACKUP_NAS_RETAIN_DAYS="${BACKUP_NAS_RETAIN_DAYS:-7}"
BACKUP_NAS_KEEP_WEEKS="${BACKUP_NAS_KEEP_WEEKS:-4}"
BACKUP_NAS_MOUNT_CHECK="${BACKUP_NAS_MOUNT_CHECK:-1}"
ERP_PRE_MIGRATE_FILES_BACKUP="${ERP_PRE_MIGRATE_FILES_BACKUP:-0}"
# 迁移前备份默认只备数据：文稿目录可达数 GB，tar.gz 单线程压缩几乎不缩小，
# 每次部署都全量打包校验太慢；文件靠每日 NAS 备份（03:17）兜底。
SKIP_FILES_TAR=0
if [[ "$BACKUP_LABEL" == "pre-migrate" && "$ERP_PRE_MIGRATE_FILES_BACKUP" != "1" ]]; then
  SKIP_FILES_TAR=1
fi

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
fail() { alert_fail "$1"; err "$1"; }
trap 'alert_fail "backup-db.sh 异常退出（行 $LINENO）"' ERR

[[ "$BACKUP_LABEL" =~ ^[A-Za-z0-9-]*$ ]] || err "BACKUP_LABEL 只允许字母数字与连字符：$BACKUP_LABEL"
[[ "$RETAIN_DAYS" =~ ^[0-9]+$ ]] || err "RETAIN_DAYS 必须是整数天数：$RETAIN_DAYS"
[[ "$BACKUP_KEEP_MIN" =~ ^[0-9]+$ ]] || err "BACKUP_KEEP_MIN 必须是整数：$BACKUP_KEEP_MIN"
[[ "$BACKUP_NAS_RETAIN_DAYS" =~ ^[0-9]+$ ]] || err "BACKUP_NAS_RETAIN_DAYS 必须是整数：$BACKUP_NAS_RETAIN_DAYS"
[[ "$BACKUP_NAS_KEEP_WEEKS" =~ ^[0-9]+$ ]] || err "BACKUP_NAS_KEEP_WEEKS 必须是整数：$BACKUP_NAS_KEEP_WEEKS"

command -v pg_dump >/dev/null 2>&1 || err "pg_dump 未安装；apt-get install -y postgresql-client"
command -v pg_restore >/dev/null 2>&1 || err "pg_restore 未安装（备份校验需要）；apt-get install -y postgresql-client"

[[ -n "${DATABASE_URL:-}" ]] || err "DATABASE_URL 未设置且 $ENV_FILE 中没有"

# ── NAS 目标预检：本地挂载目录必须真的挂载，未挂载直接失败 ──────────────────
# 否则备份会写进本地空挂载点目录，看似同步成功、实际 NAS 上什么都没有。
NAS_LOCAL_DIR=""
if [[ -n "${BACKUP_NAS_TARGET:-}" && "$BACKUP_NAS_TARGET" == /* ]]; then
  NAS_LOCAL_DIR="${BACKUP_NAS_TARGET%/}"
  if [[ "$BACKUP_NAS_MOUNT_CHECK" == "1" ]]; then
    # NAS 目录本身或其祖先（至少两级路径，如 /mnt/nas-erp）必须是挂载点；
    # 只查到 / 或 /tmp 这类系统挂载不算 NAS 已挂载。
    probe="$NAS_LOCAL_DIR"; mounted=0
    while [[ "$probe" =~ ^/[^/]+/[^/]+ ]]; do
      if command -v mountpoint >/dev/null 2>&1 && mountpoint -q "$probe" 2>/dev/null; then mounted=1; break; fi
      probe="$(dirname "$probe")"
    done
    [[ $mounted -eq 1 ]] || fail "NAS 未挂载：$NAS_LOCAL_DIR 不在已挂载文件系统上，备份中止（先挂载 NAS 再跑，不要写本地目录冒充）"
  fi
  mkdir -p "$NAS_LOCAL_DIR" || fail "NAS 备份目录不可创建：$NAS_LOCAL_DIR"
  [[ -w "$NAS_LOCAL_DIR" ]] || fail "NAS 备份目录不可写：$NAS_LOCAL_DIR"
fi

# 文件目录已配置却不存在 = 配置错误，失败显形，不静默只备数据库
if [[ $SKIP_FILES_TAR -eq 0 && -n "${ERP_FILE_STORE_DIR:-}" && ! -d "${ERP_FILE_STORE_DIR}" ]]; then
  fail "ERP_FILE_STORE_DIR 已配置但目录不存在：$ERP_FILE_STORE_DIR（印刷稿不会被备份，视为失败）"
fi

mkdir -p "$BACKUP_DIR"
[[ -w "$BACKUP_DIR" ]] || err "备份目录不可写：$BACKUP_DIR"

PREFIX="erp"
[[ -n "$BACKUP_LABEL" ]] && PREFIX="erp-${BACKUP_LABEL}"
STAMP="$(date +%Y%m%d-%H%M%S)"
FILE="$BACKUP_DIR/${PREFIX}-${STAMP}.dump"
TMP_FILE="${FILE}.tmp.$$"
trap 'rm -f "$TMP_FILE"' EXIT

# pg_dump 客户端主版本须 >= 服务器主版本，否则明确报错不生成半成品
if ! command -v psql >/dev/null 2>&1; then
  warn "psql 未安装，跳过 pg_dump 客户端/服务器主版本预检（建议安装 postgresql-client）"
elif true; then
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
if [[ $SKIP_FILES_TAR -eq 1 ]]; then
  # 明示跳过，并尽量报最近一次每日 NAS 备份时间（NAS 目录里最新非 pre-migrate dump）
  last_nas=""
  if [[ -n "$NAS_LOCAL_DIR" && -d "$NAS_LOCAL_DIR" ]]; then
    last_nas="$(ls -t "$NAS_LOCAL_DIR"/erp-2*.dump 2>/dev/null | head -n 1 || true)"
    [[ -n "$last_nas" ]] && last_nas="，最近一次每日备份：$(basename "$last_nas")（$(date -r "$last_nas" '+%Y-%m-%d %H:%M' 2>/dev/null || echo 时间未知)）"
  fi
  echo "文稿文件未做部署前打包，只备份数据库并校验；文件依赖每日 NAS 备份（03:17）兜底${last_nas}。如需迁移前全量打包文件，设 ERP_PRE_MIGRATE_FILES_BACKUP=1 重跑。"
elif [[ -n "${ERP_FILE_STORE_DIR:-}" && -d "${ERP_FILE_STORE_DIR}" ]]; then
  FILES_TAR="$BACKUP_DIR/${PREFIX}-${STAMP}-files.tar.gz"
  tar -czf "$FILES_TAR.tmp" -C "$(dirname "$ERP_FILE_STORE_DIR")" "$(basename "$ERP_FILE_STORE_DIR")" \
    || { alert_fail "文件目录打包失败"; err "文件目录打包失败：$ERP_FILE_STORE_DIR"; }
  mv "$FILES_TAR.tmp" "$FILES_TAR"
  (cd "$BACKUP_DIR" && sha256sum "$(basename "$FILES_TAR")" > "$(basename "$FILES_TAR").sha256")
  echo "文件目录备份：$FILES_TAR"
fi

# ── 异地同步（NAS 本地挂载优先，其次 rsync/rclone）──────────────────────────
offsite_failed=0
if [[ -n "$NAS_LOCAL_DIR" ]]; then
  echo "同步到 NAS（挂载目录）→ $NAS_LOCAL_DIR"
  if cp -a "$FILE" "${FILE}.sha256" "$NAS_LOCAL_DIR/" \
     && { [[ -z "$FILES_TAR" ]] || cp -a "$FILES_TAR" "${FILES_TAR}.sha256" "$NAS_LOCAL_DIR/"; }; then
    # 在 NAS 上验校验和，确认落盘内容完整
    if ! (cd "$NAS_LOCAL_DIR" && sha256sum -c "$(basename "$FILE").sha256" >/dev/null 2>&1); then
      offsite_failed=1
      warn "NAS 上校验和验证失败：$NAS_LOCAL_DIR/$(basename "$FILE")"
    fi
  else
    offsite_failed=1
  fi
elif [[ -n "${BACKUP_NAS_TARGET:-}" || -n "${BACKUP_RSYNC_TARGET:-}" ]]; then
  BACKUP_RSYNC_TARGET="${BACKUP_NAS_TARGET:-${BACKUP_RSYNC_TARGET:-}}"
  command -v rsync >/dev/null 2>&1 || fail "已配置异地目标但 rsync 未安装"
  echo "异地同步（rsync）→ $BACKUP_RSYNC_TARGET"
  rsync -a "$FILE" "${FILE}.sha256" ${FILES_TAR:+"$FILES_TAR" "${FILES_TAR}.sha256"} "$BACKUP_RSYNC_TARGET" 2>/dev/null \
    || rsync -a "$FILE" "$BACKUP_RSYNC_TARGET" \
    || offsite_failed=1
elif [[ -n "${BACKUP_RCLONE_TARGET:-}" ]]; then
  command -v rclone >/dev/null 2>&1 || fail "已配置 BACKUP_RCLONE_TARGET 但 rclone 未安装"
  echo "异地同步（rclone）→ $BACKUP_RCLONE_TARGET"
  rclone copy "$FILE" "$BACKUP_RCLONE_TARGET" ${FILES_TAR:+"$FILES_TAR"} || offsite_failed=1
else
  warn "未配置异地备份（BACKUP_NAS_TARGET / BACKUP_RSYNC_TARGET / BACKUP_RCLONE_TARGET 均未设）：备份只在本机，本机磁盘损坏即丢失。配置方法见 docs/backup-restore.md"
fi
if [[ $offsite_failed -eq 1 ]]; then
  if [[ "$BACKUP_OFFSITE_REQUIRED" == "1" ]]; then
    fail "异地/NAS 同步失败（BACKUP_OFFSITE_REQUIRED=1，视为备份失败；本地备份保留在 $FILE）"
  fi
  warn "异地/NAS 同步失败，本地备份已校验通过保留在 $FILE；请检查 NAS 挂载与连通性"
fi

# ── NAS 保留清理：日备 BACKUP_NAS_RETAIN_DAYS 天全留，之后每周留最新 1 份 ──
# 保留 BACKUP_NAS_KEEP_WEEKS 周，更旧删除；至少保留最新 1 份。仅本地挂载目录可清理。
if [[ -n "$NAS_LOCAL_DIR" && $offsite_failed -eq 0 ]]; then
  now_epoch="$(date +%s)"
  declare -A week_kept=()
  mapfile -t NAS_ALL < <(ls "$NAS_LOCAL_DIR/${PREFIX}-"*.dump 2>/dev/null | sort -r || true)
  idx=0
  for old in "${NAS_ALL[@]}"; do
    idx=$((idx+1))
    base="$(basename "$old")"
    stamp="${base#"${PREFIX}-"}"; stamp="${stamp%.dump}"
    file_epoch="$(date -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2}" +%s 2>/dev/null || echo "")"
    [[ -n "$file_epoch" ]] || continue
    age_days=$(( (now_epoch - file_epoch) / 86400 ))
    keep=0
    if [[ $idx -eq 1 ]]; then keep=1
    elif [[ $age_days -le $BACKUP_NAS_RETAIN_DAYS ]]; then keep=1
    elif [[ $age_days -le $((BACKUP_NAS_RETAIN_DAYS + BACKUP_NAS_KEEP_WEEKS * 7)) ]]; then
      week_key="$(date -d "@$file_epoch" +%G-%V)"
      if [[ -z "${week_kept[$week_key]:-}" ]]; then week_kept[$week_key]=1; keep=1; fi
    fi
    if [[ $keep -eq 0 ]]; then
      echo "清理 NAS 过期备份（日备 ${BACKUP_NAS_RETAIN_DAYS} 天 + 周备 ${BACKUP_NAS_KEEP_WEEKS} 周之外）：$old"
      rm -f "$old" "${old}.sha256" "${old%.dump}-files.tar.gz" "${old%.dump}-files.tar.gz.sha256"
    fi
  done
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
