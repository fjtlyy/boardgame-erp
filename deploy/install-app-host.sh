#!/usr/bin/env bash
# install-app-host.sh — 在 APP_HOST 上一键完成 Next.js standalone 部署。
#
# 用法（首次部署）：
#   sudo DB_HOST=192.168.50.100 DB_PORT=5433 \
#        DB_USER=postgres DB_NAME=postgres \
#        DB_PASS='<PG密码>' \
#        deploy/install-app-host.sh
#   （若在 PG 上已建业务账号 erp_app，则设 DB_USER=erp_app）
#   （DB_PASS 可省略，脚本会提示输入）
#
# 用法（日常更新代码）：
#   sudo deploy/install-app-host.sh
#
# 行为（每一步都幂等）：
#   1. 系统用户 erp（家目录 = APP_DIR）
#   2. Node $NODE_MAJOR + pnpm（不存在则装）
#   3. rsync 当前 checkout 到 APP_DIR（保留 .next / node_modules / 已有 .env*）
#   4. pnpm install --frozen-lockfile && pnpm build
#   5. 首次：生成 /etc/erp.env（随机 SESSION_SECRET / INITIAL_ADMIN_PASSWORD）；之后保留
#   6. 非首次：迁移前自动备份（deploy/backup-db.sh，校验通过才继续；失败中止部署）
#      首次：pnpm db:migrate && pnpm db:seed；之后只 pnpm db:migrate
#      备份目录 BACKUP_DIR（默认 /var/backups/erp）；脚本自动建印刷稿目录
#      /var/lib/erp/files 与备份目录、补齐 env 缺失的存储/NAS 备份设置（已有不覆盖）、
#      检查 NAS 挂载 /mnt/nas-erp 与凭据文件（只提示不写密码）、补 fstab 条目、
#      安装 erp-backup.timer 每日 03:17 自动备份（DB+印刷稿同时间戳同步 NAS）。
#      确需跳过备份：SKIP_PRE_MIGRATE_BACKUP=1（无回滚位，慎用）
#   7. 安装 / 刷新 /etc/systemd/system/erp.service，重启服务

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/erp}"
APP_USER="${APP_USER:-erp}"
ENV_FILE="${ENV_FILE:-/etc/erp.env}"
DB_HOST="${DB_HOST:-192.168.50.100}"
DB_PORT="${DB_PORT:-5433}"
# 默认 postgres：与仓库 .env.local 一致；生产建议单独建 erp_app（见 deploy/pg-setup.sql）并覆盖 DB_USER。
DB_USER="${DB_USER:-postgres}"
DB_NAME="${DB_NAME:-postgres}"
NODE_MAJOR="${NODE_MAJOR:-22}"
PNPM_VERSION="${PNPM_VERSION:-10.33.0}"
LAN_CIDR="${LAN_CIDR:-192.168.50.0/24}"
APP_PORT="${APP_PORT:-3000}"
# 安全默认：关闭公开注册。需要时显式 ALLOW_PUBLIC_REGISTER=1 install 一次即可。
ALLOW_PUBLIC_REGISTER_DEFAULT="${ALLOW_PUBLIC_REGISTER:-0}"

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

step() { printf '\n==> %s\n' "$*"; }
err()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || err "请用 sudo 运行"
[[ -f "$SRC_DIR/package.json" ]] || err "SRC_DIR=$SRC_DIR 不像项目根（缺 package.json）"

step "1) 系统用户 $APP_USER"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$APP_DIR" --shell /bin/bash "$APP_USER"
fi
mkdir -p "$APP_DIR"
chown "$APP_USER:$APP_USER" "$APP_DIR"

step "2) Node $NODE_MAJOR + pnpm $PNPM_VERSION"
need_node=1
if command -v node >/dev/null 2>&1 && node -v | grep -qE "^v${NODE_MAJOR}\."; then
  need_node=0
fi
if [[ $need_node -eq 1 ]]; then
  apt-get update
  apt-get install -y curl ca-certificates
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi
corepack enable
corepack prepare "pnpm@${PNPM_VERSION}" --activate

step "2b) UFW 放行 ${LAN_CIDR} -> tcp/${APP_PORT}（如已启用）"
if command -v ufw >/dev/null 2>&1 && [[ -r /etc/ufw/ufw.conf ]] && grep -q '^ENABLED=yes' /etc/ufw/ufw.conf; then
  ufw allow from "$LAN_CIDR" to any port "$APP_PORT" proto tcp || true
fi

step "3) 同步代码到 $APP_DIR"
command -v rsync >/dev/null 2>&1 || apt-get install -y rsync
rsync -a --delete \
  --exclude .git \
  --exclude node_modules \
  --exclude .next \
  --exclude .cache \
  --exclude .env.local \
  --exclude erp.env \
  "$SRC_DIR/" "$APP_DIR/"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# 版本注入：rsync 不带 .git，构建目录里没有 git 信息，
# 必须在源 checkout 先取当前 commit 与构建时间，传给 pnpm build，
# next.config.ts 会把它们注入产物，控制台主页据此显示部署版本。
BUILD_COMMIT=""
if command -v git >/dev/null 2>&1; then
  BUILD_COMMIT="$(git -C "$SRC_DIR" rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$BUILD_COMMIT" && -n "$(git -C "$SRC_DIR" status --porcelain 2>/dev/null)" ]]; then
    BUILD_COMMIT="${BUILD_COMMIT}+dirty"
  fi
fi
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "部署版本 commit: ${BUILD_COMMIT:-未知（无 git，仅显示 package 版本号）}  构建时间: $BUILD_TIME"

step "4) pnpm install + build + 拷贝 standalone 静态资源"
# Next.js output: 'standalone' 不会自动把 .next/static 与 public 放进
# .next/standalone/，但 server.js 启动时是按自身 __dirname 找静态资源。
# 不补这一步，所有 /_next/static/chunks/*.js 都会 404。Dockerfile 第 32-34
# 行做的是同一件事，这里只是把它复刻到 systemd 部署路径上。
sudo -iu "$APP_USER" -- bash -lc "cd '$APP_DIR' \
  && pnpm install --frozen-lockfile \
  && APP_BUILD_COMMIT='$BUILD_COMMIT' APP_BUILD_TIME='$BUILD_TIME' pnpm build \
  && rm -rf .next/standalone/.next/static .next/standalone/public \
  && cp -r .next/static .next/standalone/.next/static \
  && cp -r public        .next/standalone/public"

first_install=0
if [[ ! -f "$ENV_FILE" ]]; then
  first_install=1
  step "5) 生成 $ENV_FILE（首次）"
  if [[ -z "${DB_PASS:-}" ]]; then
    read -rsp "请输入 PG 业务账号 ${DB_USER}@${DB_HOST}:${DB_PORT} 的密码: " DB_PASS
    echo
  fi
  [[ -n "$DB_PASS" ]] || err "DB 密码不能为空（可设环境变量 DB_PASS）"
  SESSION_SECRET=$(openssl rand -hex 32)
  ADMIN_PASS=$(openssl rand -base64 18)

  install -m 600 -o "$APP_USER" -g "$APP_USER" /dev/null "$ENV_FILE"
  cat >"$ENV_FILE" <<EOF
NODE_ENV=production
DATABASE_URL=postgresql://${DB_USER}:${DB_PASS}@${DB_HOST}:${DB_PORT}/${DB_NAME}
SESSION_SECRET=${SESSION_SECRET}
INITIAL_ADMIN_PASSWORD=${ADMIN_PASS}
ALLOW_PUBLIC_REGISTER=${ALLOW_PUBLIC_REGISTER_DEFAULT}
LOG_LEVEL=info
EOF
  chmod 600 "$ENV_FILE"
  chown "$APP_USER:$APP_USER" "$ENV_FILE"

  cat <<EOF

  >>> 初始管理员账号 <<<
  用户名: fjt
  密码  : ${ADMIN_PASS}
  （此密码不会再显示，请立即记下；登录后可在 PG 里 UPDATE 自己的 password_hash 来修改。）

EOF
else
  step "5) $ENV_FILE 已存在，保留"
fi

step "5c) 印刷稿目录 / 备份目录 / NAS 备份设置（自动，幂等）"
FILE_STORE_DIR="${ERP_FILE_STORE_DIR:-/var/lib/erp/files}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp}"
NAS_MOUNT="${ERP_NAS_MOUNT:-/mnt/nas-erp}"
NAS_SHARE="${ERP_NAS_SHARE:-//192.168.50.100/erp}"
NAS_CRED="${ERP_NAS_CRED:-/etc/erp-nas.cred}"
mkdir -p "$FILE_STORE_DIR" "$BACKUP_DIR" "$NAS_MOUNT"
chown -R "$APP_USER:$APP_USER" "$(dirname "$FILE_STORE_DIR")" "$BACKUP_DIR"
# env 缺失才补，已有值不覆盖
ensure_env() { # $1=key $2=value
  if ! grep -qE "^$1=" "$ENV_FILE"; then
    printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
    echo "已补 $ENV_FILE: $1=$2"
  fi
}
ensure_env ERP_FILE_STORE_DIR "$FILE_STORE_DIR"
ensure_env ERP_FILE_MAX_MB 500
ensure_env ERP_NAS_FILE_DIR "$NAS_MOUNT/erp-files"
ensure_env ERP_NAS_FILE_MAX_MB 20480
mountpoint -q "$NAS_MOUNT" 2>/dev/null && mkdir -p "$NAS_MOUNT/erp-files" || true
ensure_env BACKUP_NAS_TARGET "$NAS_MOUNT"
ensure_env BACKUP_OFFSITE_REQUIRED 1
chmod 600 "$ENV_FILE"; chown "$APP_USER:$APP_USER" "$ENV_FILE"
# fstab 缺失才补（凭据只引用文件，密码由用户自己填，脚本不写密码）
if ! grep -qE "[[:space:]]${NAS_MOUNT}[[:space:]]" /etc/fstab 2>/dev/null; then
  printf '%s %s cifs credentials=%s,uid=%s,gid=%s,iocharset=utf8,_netdev,nofail 0 0\n' \
    "$NAS_SHARE" "$NAS_MOUNT" "$NAS_CRED" "$APP_USER" "$APP_USER" >> /etc/fstab
  echo "已补 /etc/fstab NAS 挂载条目: $NAS_SHARE -> $NAS_MOUNT"
fi
if [[ ! -f "$NAS_CRED" ]]; then
  echo "WARNING: NAS 凭据文件不存在: $NAS_CRED。请手工创建（username=/password= 两行，chmod 600），脚本不写密码" >&2
elif ! mountpoint -q "$NAS_MOUNT" 2>/dev/null; then
  echo "NAS 未挂载，尝试挂载 $NAS_MOUNT ..."
  mount "$NAS_MOUNT" 2>/dev/null || echo "WARNING: NAS 挂载失败，请检查 $NAS_CRED 与共享 $NAS_SHARE 后手工 mount $NAS_MOUNT" >&2
fi
mountpoint -q "$NAS_MOUNT" 2>/dev/null && echo "NAS 已挂载: $NAS_MOUNT" || echo "WARNING: NAS 当前未挂载，备份同步会失败显形（不写本地冒充）" >&2

if [[ $first_install -eq 0 ]]; then
  step "5b) 迁移前备份（只备数据库不打包文稿文件，失败则中止部署，不跑迁移）"
  if [[ "${SKIP_PRE_MIGRATE_BACKUP:-0}" == "1" ]]; then
    echo "WARNING: SKIP_PRE_MIGRATE_BACKUP=1，本次部署无迁移前备份、无回滚位" >&2
  else
    command -v pg_dump >/dev/null 2>&1 && command -v pg_restore >/dev/null 2>&1 \
      || apt-get install -y postgresql-client
    BACKUP_DIR="${BACKUP_DIR:-/var/backups/erp}"
    mkdir -p "$BACKUP_DIR"
    chown "$APP_USER:$APP_USER" "$BACKUP_DIR"
    # 以 APP_USER 运行：ENV_FILE 只有它可读，备份文件归属一致。
    # backup-db.sh 自行从 ENV_FILE 读 DATABASE_URL 与异地配置。
    if ! sudo -iu "$APP_USER" -- bash -lc \
      "BACKUP_LABEL=pre-migrate ERP_PRE_MIGRATE_FILES_BACKUP='${ERP_PRE_MIGRATE_FILES_BACKUP:-}' BACKUP_DIR='$BACKUP_DIR' ENV_FILE='$ENV_FILE' bash '$APP_DIR/deploy/backup-db.sh'"; then
      err "迁移前备份失败，部署中止：未跑迁移、未重启服务，旧版本继续运行。修好备份后重跑本脚本"
    fi
  fi
fi

step "6) 数据库迁移$( [[ $first_install -eq 1 ]] && echo " + 种子" )"
if [[ $first_install -eq 1 ]]; then
  # SEED_CONFIRM=1：首次安装显式确认生产 seed（之后手工 db:seed 需同样显式确认）
  sudo -iu "$APP_USER" -- bash -lc "cd '$APP_DIR' && set -a && source '$ENV_FILE' && set +a && pnpm db:migrate && SEED_CONFIRM=1 pnpm db:seed"
else
  sudo -iu "$APP_USER" -- bash -lc "cd '$APP_DIR' && set -a && source '$ENV_FILE' && set +a && pnpm db:migrate"
fi

step "7) systemd unit"
NODE_BIN="$(command -v node)"
sed "s|/usr/bin/node|${NODE_BIN}|g; s|/opt/erp|${APP_DIR}|g; s|^User=erp$|User=${APP_USER}|; s|^Group=erp$|Group=${APP_USER}|" \
  "$APP_DIR/deploy/erp.service" > /etc/systemd/system/erp.service
systemctl daemon-reload
systemctl enable erp >/dev/null
systemctl restart erp
sleep 2
systemctl --no-pager status erp || true

step "7b) 每日自动备份 systemd timer（03:17，DB+印刷稿同步 NAS）"
cat > /etc/systemd/system/erp-backup.service <<EOF
[Unit]
Description=ERP daily backup (database + print files to NAS)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=${APP_USER}
Group=${APP_USER}
Environment=ENV_FILE=${ENV_FILE}
ExecStart=/bin/bash ${APP_DIR}/deploy/backup-db.sh
EOF
cat > /etc/systemd/system/erp-backup.timer <<'EOF'
[Unit]
Description=ERP daily backup timer

[Timer]
OnCalendar=*-*-* 03:17:00
Persistent=true
Unit=erp-backup.service

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now erp-backup.timer >/dev/null
systemctl list-timers erp-backup.timer --no-pager || true

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
cat <<EOF

==> 完成。部署版本 commit: ${BUILD_COMMIT:-未知}（控制台主页标题旁应显示相同短 commit）
下一步：
  1. 同 LAN 内访问  http://${LAN_IP:-APP_HOST}:3000/login
  2. 防火墙放行（按需）：
       sudo ufw allow from 192.168.50.0/24 to any port 3000 proto tcp
  3. 验收：
       deploy/smoke-test.sh ${LAN_IP:-APP_HOST}:3000
  4. 实时日志：
       journalctl -u erp -f
EOF
