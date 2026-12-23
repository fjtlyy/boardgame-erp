# 桌游 ERP（boardgame-erp）

© 2026 宁波皓驰进出口贸易有限公司（Ningbo HaoChi Import & Export Trading Co., Ltd.）· [www.haochitrading.com](https://www.haochitrading.com/)

当前版本：**v1.3.0**（2026-12-18 报价与利润新增中国银行现汇买入价一键同步与每日自动同步，功能清单见 [CHANGELOG.md](CHANGELOG.md)）。

Next.js 16 + PostgreSQL：订单、BOM、拆单、分批发货。

## 本地开发

1. 复制环境变量：`cp .env.example .env.local`，填写 `DATABASE_URL`、`SESSION_SECRET`（≥32 字符）、`INITIAL_ADMIN_PASSWORD`（用于 `db:seed` 创建管理员 `fjt`）。
2. 安装依赖：`pnpm install`
3. 数据库：`pnpm db:migrate` → `pnpm db:seed`（字典初始值 + 初始管理员；演示数据仅显式 `SEED_DEMO=1` 才写入，见下）
4. 启动：`pnpm dev`

- 单元测试（Vitest，无 DB）：`pnpm test`
- 健康检查：`GET /api/health`（200 = 进程 + DB 正常）

## 生产部署（局域网 / 内网）

### 环境变量（必填）

| 变量 | 说明 |
|------|------|
| `DATABASE_URL` | PostgreSQL 连接串；**公网前**请加 `?sslmode=require` |
| `SESSION_SECRET` | `openssl rand -hex 32`，≥32 字符 |
| `INITIAL_ADMIN_PASSWORD` | 仅在执行 `pnpm db:seed` 时需要，写入用户 `fjt` / `admin` |

可选：

- 发票图片 AI 提取（可选）：进项发票页与 AI 助手可上传 JPG/PNG/WebP 发票图片（≤10MB），复用 LLM 配置（见下）经视觉模型提取（模型须支持图片输入，文本/视觉模型不同时设 `LLM_VISION_MODEL`）；图片含税号金额会发送给模型服务，仅管理员确认隐私提示后调用，提取结果逐字段标注、进待确认核对、绝不自动确认，原图作附件保存。未配置视觉模型时图片提取明确报错，电子发票 PDF 解析不受影响；不做本地 OCR。
- `ALLOW_PUBLIC_REGISTER=1` — 开放 `/register` 自助注册（默认关闭；仅在确需新账号自助注册时临时开启）
- `ENABLE_HSTS=1` — 已上 HTTPS 时开启 HSTS（见 `next.config.ts`）
- `LOG_LEVEL` — 默认生产 `info`
- 语音助手 + PWA（可选）：控制台 AI 助手可语音输入，双方案可在「语音设置」里切换对比——方案A 浏览器语音（Web Speech API，免费即时，需 HTTPS/localhost，Chrome/Edge/安卓 Chrome 较好）与方案B 录音模型转写（录音上传服务端走 OpenAI 兼容 `/audio/transcriptions`，需另设 `LLM_AUDIO_MODEL` 语音转写模型，未配置明示不可用；录音发送给模型服务、服务端不落库）。转写先填输入框可编辑，写操作默认仍需点按确认，语音说“确认/取消”默认关、可在设置开启。站点带 PWA manifest/service worker（只缓存静态资源，不缓存 API 业务数据），HTTPS 下手机可安装到桌面；局域网 HTTP 访问时麦克风与安装不可用，需配 HTTPS（反向代理加证书）后手机测试。
- 智能录入大模型（可选，不配则一句话录入走本地规则解析）：`LLM_API_BASE_URL`（OpenAI 兼容接口，如云厂商 `https://api.example.com/v1` 或本地 Ollama `http://localhost:11434/v1`）、`LLM_MODEL`、`LLM_API_KEY`（本地 Ollama 可不填）；`LLM_SEND_AMOUNTS=1` 时才把金额发给模型（默认遮蔽，金额由本地规则提取）。客户名/邮箱/电话发给模型前自动脱敏

**不要把** `.env.local` 或 `erp.env` 打进 Docker 镜像；在宿主机用 `EnvironmentFile` 或 `docker --env-file` 注入。

### 数据库迁移与种子

```bash
pnpm db:migrate
pnpm db:seed   # 首次需要 INITIAL_ADMIN_PASSWORD 创建管理员 fjt；重跑不重置密码
```

字典初始值（`db/seeds/0000_dictionary.sql`：纸型/工艺等通用默认值）与管理员种子在所有环境都写入；管理员种子仅首次创建，重跑 `db:seed` **不重置密码**。演示 seed（`db/seeds/0001_demo.sql`：假客户/假供应商）**仅显式 `SEED_DEMO=1` 才写入**，与 `NODE_ENV` 无关（未设环境变量也不写，防手工误跑进正式库）；本地想要演示数据用 `SEED_DEMO=1 pnpm db:seed`。生产环境手工 seed 还需显式确认：`SEED_CONFIRM=1 pnpm db:seed`（部署脚本首次安装会自动带上）。seed 启动会打印目标库（host:port/dbname），先核对再让它跑。

**禁止**在生产环境执行带 `--reset` 的迁移（`NODE_ENV=production` 时脚本会拒绝 `DROP SCHEMA`）。

### 方式 A：systemd + standalone

**首次部署 / 后续更新都用同一个脚本**（幂等）：

1. PG_HOST 上准备业务账号（一次性）：

   ```bash
   sudo -u postgres psql \
     -v erp_password="'CHANGE_ME_STRONG'" \
     -v db=postgres \
     -f deploy/pg-setup.sql
   # 然后把 deploy/pg-hba.example.snippet 追加到 pg_hba.conf 并 reload PG
   ```

2. APP_HOST 上拉到这份代码后跑：

   ```bash
   sudo DB_HOST=192.168.50.100 DB_PORT=5433 \
        DB_USER=erp_app DB_NAME=postgres \
        deploy/install-app-host.sh
   ```

   脚本会：建系统用户 `erp` → 装 Node 22 / pnpm → rsync 到 `/opt/erp` → `pnpm install && pnpm build` → 首次生成 `/etc/erp.env`（mode 600，自动随机 `SESSION_SECRET` 与 `INITIAL_ADMIN_PASSWORD`，并把管理员密码打印一次）→ `db:migrate`（首次还会 `db:seed`）→ 安装 / 重启 `erp.service`。

3. 同 LAN 内验收：

   ```bash
   deploy/smoke-test.sh APP_HOST:3000
   ```

   通过则 `/api/health`、未登录 302/401、安全响应头都正常。

   核对部署版本：脚本构建时把当前 git commit 与构建时间注入产物，登录后控制台标题旁显示 `v<版本> · <短 commit> · <构建日期>`，悬停看完整 commit；与仓库 `git log --oneline -1` 对照一致即已更新到最新。无 git 的构建仅显示版本号，本地 `pnpm dev` 显示 `dev`。

如需手动操作（脚本拒绝执行某一步时），可参考 [`deploy/erp.service`](deploy/erp.service) 自己装 systemd unit、自己写 `/etc/erp.env`。进程监听 `PORT`（默认 3000），`HOSTNAME=0.0.0.0`。

### 方式 B：Docker

```bash
# 准备 erp.env（同 systemd，含 DATABASE_URL / SESSION_SECRET，勿提交）
# 构建时不需要真实密钥：Dockerfile 里有占位 SESSION_SECRET 仅供 build 阶段校验
docker build -t boardgame-erp .
# 真实密钥只在运行时通过 --env-file 注入
docker run --env-file erp.env -p 3000:3000 boardgame-erp
```

> ⚠️ **不要**用 `--build-arg SESSION_SECRET=...` 传真实密钥：build-arg 会留在镜像历史元数据里，
> 拿到镜像的人可用 `docker history` 读出密钥并伪造任意用户（含管理员）会话。
> 如果曾经按旧指令构建并分发过镜像，请立即轮换 `SESSION_SECRET`（换新随机串并重启，
> 所有已登录会话失效）并重新构建镜像。

或使用根目录 [`docker-compose.yml`](docker-compose.yml)（先对库执行迁移/种子）。

### 备份示例

在 PG_HOST 上一行装好每日备份 + cron：

```bash
sudo DB_USER=erp_app DB_NAME=postgres deploy/install-pg-backup.sh
```

脚本会把备份脚本装到 `/usr/local/bin/`，写 `/etc/erp-backup.env`（mode 600）和 `/etc/cron.d/erp-backup`（每天 02:00），输出到 `/var/backups/erp-pg/`，保留 14 天且至少 3 份。部署脚本跑迁移前也会自动备份（失败中止部署）。异地同步、恢复演练、真恢复步骤见 [`docs/backup-restore.md`](docs/backup-restore.md)——未配异地目标时备份只在本机，日志会明确告警。

---

## 公网前清单（P2）

以下建议在对外开放前完成：

1. **RBAC / 多租户**：`erp.users.role` 已存在；按需为业务表加 `tenant_id`，在 Server Action 内按角色/租户过滤。可使用 [`requireAdmin`](src/server/auth.ts) 保护管理类接口。
2. **注册与限流**：自助注册默认关闭（`ALLOW_PUBLIC_REGISTER=1` 才开放）；登录已内置失败锁定（5 次失败锁 15 分钟）；跨账号喷洒仍建议在 nginx 或网关对登录、导出等接口做 `limit_req`，`/api/*` 视情况加 CSRF 或仅允许同源。
3. **HTTPS + HSTS**：nginx / Caddy + Let’s Encrypt，设置 `ENABLE_HSTS=1`。
4. **审计**：新增 `erp.audit_log` 表，记录关键写操作。
5. **CI**：已提供 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)（lint、typecheck、`pnpm test`、build，另有空库迁移+seed 冒烟 job）。数据库集成测试仍用 `pnpm test:*` 在预发布环境执行。

## 技术栈

- Next.js 16（App Router）、React 19、Tailwind 4、Zod、PostgreSQL（`pg`）、会话 cookie（`jose` + bcrypt）。

## 版权

Copyright © 2026 宁波皓驰进出口贸易有限公司（Ningbo HaoChi Import & Export Trading Co., Ltd.）。保留所有权利，未经书面许可不得复制、修改、分发或商用，详见 [LICENSE](LICENSE)。
