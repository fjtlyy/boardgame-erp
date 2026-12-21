# 备份与恢复

ERP 数据（含订单文件附件 bytea）都在 PostgreSQL 里，备份即整库 `pg_dump`。
备份文件体积随附件量增长，留意磁盘空间。

## 三层备份

| 层 | 触发 | 文件 | 保留 |
|---|---|---|---|
| 每日备份 | cron 02:00（`install-pg-backup.sh` 安装） | `erp-YYYYMMDD-HHMMSS.dump` | 14 天、至少 3 份 |
| 迁移前备份 | 部署脚本跑迁移前自动（只备数据库，不打包文稿文件） | `erp-pre-migrate-YYYYMMDD-HHMMSS.dump` | 14 天、至少 3 份 |
| 异地同步 | 上面两者之后（需配置目标） | 同上 + `.sha256` | 由异地目标决定 |

备份目录默认 `/var/backups/erp`。每次备份都做非空 + `pg_restore --list`
可读校验并写 `.sha256` 校验和；校验不过视为备份失败，不留半成品文件。
迁移前备份失败时部署直接中止：不跑迁移、不重启服务，旧版本继续运行。
迁移前备份默认**只备份数据库并校验，不打包文稿文件目录**（文稿可达数 GB，
全量 tar.gz 压缩几乎不缩小、每次部署太慢）；文稿文件靠每日 NAS 备份
（03:17，DB+文件）兜底，部署日志会明示并报最近一次每日备份时间。迁移本身
不改文件，回滚时数据库可恢复到迁移前，文件保持现状不回滚。如需迁移前也
全量打包文件，部署时设 `ERP_PRE_MIGRATE_FILES_BACKUP=1`（或写进
`/etc/erp.env`）。每日备份不受此开关影响，始终 DB+文件一起备。

## 异地备份配置

未配置异地目标时备份只在本机，脚本会在日志里明确告警（不假装已异地）。
二选一配置（写进 `/etc/erp.env` 供部署迁移前备份用；每日备份写进
`/etc/erp-backup.env`，或安装时传给 `install-pg-backup.sh`）：

```bash
# 方式一 rsync 到另一台机器（需先配好 SSH 免密，目标目录预先建好）
BACKUP_RSYNC_TARGET=user@backup-host:/srv/erp-backups/

# 方式二 rclone 到对象存储/网盘（需先 rclone config 配好 remote）
BACKUP_RCLONE_TARGET=remote:erp-backups/
```

异地同步失败时：每日备份视为失败（日志报错，便于发现）；部署迁移前备份
只告警不阻断部署（本地备份已校验通过，是回滚位；网络抖动不应卡住部署）。
如需部署也强制异地成功，设 `BACKUP_OFFSITE_REQUIRED=1`。

## 恢复演练（建议每月一次）

恢复到临时空库核对，绝不直接覆盖生产：

```bash
# 1) 建临时空库（PG 主机上）
createdb -h <PG_HOST> -p <PG_PORT> -U <管理员> erp_restore_drill

# 2) 演练（脚本会校验备份可读+校验和、拒绝与生产同库、拒绝非空目标）
CONFIRM_RESTORE_DRILL=1 \
RESTORE_DATABASE_URL='postgres://用户:密码@<PG_HOST>:<PG_PORT>/erp_restore_drill' \
  deploy/restore-drill.sh /var/backups/erp/erp-YYYYMMDD-HHMMSS.dump

# 3) 核对输出的表数/迁移数/订单数与生产大致一致后删临时库
dropdb -h <PG_HOST> -p <PG_PORT> -U <管理员> erp_restore_drill
```

## 真出事时恢复生产

1. 停服务：`sudo systemctl stop erp`
2. 先对现状再做一次备份（哪怕已损坏，留作取证）：
   `BACKUP_LABEL=pre-restore deploy/backup-db.sh`
3. 选定要恢复的备份，先按上面演练流程恢复到临时库验证可用。
4. 确认后恢复生产库（会覆盖现状，务必二次确认库名）：
   `pg_restore --dbname="$DATABASE_URL" --clean --if-exists --no-owner <备份文件>`
5. 跑迁移补齐版本差：`pnpm db:migrate`（备份之后的新迁移会补跑；
   若备份是迁移前备份且新代码已部署，这一步把结构带回新版）
6. 启服务并验收：`sudo systemctl start erp`，登录核对订单/金额，
   控制台版本 commit 与预期一致。

注意：恢复到迁移前备份 = 回到部署前的数据状态，部署后产生的新数据会丢。
所以迁移前备份是回滚位，不是无损回滚；优先考虑修复向前。

## 相关环境变量

见 `deploy/backup-db.sh` 头部注释（`BACKUP_DIR` / `RETAIN_DAYS` /
`BACKUP_KEEP_MIN` / `BACKUP_RSYNC_TARGET` / `BACKUP_RCLONE_TARGET` /
`BACKUP_OFFSITE_REQUIRED`）。部署跳过迁移前备份：`SKIP_PRE_MIGRATE_BACKUP=1`
（无回滚位，慎用）。

## 印刷稿文件目录 + NAS 自动备份（0063 起）

- 文件只存 ERP 服务器磁盘 `ERP_FILE_STORE_DIR`（如 `/var/lib/erp/files`），单文件上限 `ERP_FILE_MAX_MB`（默认 500）。
- NAS 只做备份目标：共享挂载到 ERP 服务器后，env 设 `BACKUP_NAS_TARGET=/mnt/nas-erp/erp-backup`
  （本地挂载目录；也支持 rsync 语法 `user@nas:/volume1/erp-backup/`，凭据走 SSH 密钥）。
  脚本预检挂载：NAS 未挂载直接失败，不把备份写进本地空目录冒充同步成功。
  `BACKUP_OFFSITE_REQUIRED=1` 让 NAS 同步失败显形。NAS 保留：日备 7 天全留
  （`BACKUP_NAS_RETAIN_DAYS`），之后每周留最新 1 份、保留 4 周（`BACKUP_NAS_KEEP_WEEKS`），更旧自动清理。
- 配置只写 `/etc/erp.env` 一处：脚本白名单读取 `ERP_FILE_STORE_DIR` / `BACKUP_DIR`
  （默认 `/var/backups/erp`）/ `BACKUP_NAS_TARGET` / 保留与告警设置，cron 不用重复传。
- 每日计划（ERP 服务器，服务用户 erp）：`sudo crontab -u erp -e` 加一行
  `17 3 * * * ENV_FILE=/etc/erp.env /bin/bash ~/ERP/deploy/backup-db.sh >>/var/log/erp-backup.log 2>&1`
  （脚本路径按主机 checkout 改；日志文件需预先建好并给 erp 写权限）。
  部署迁移前备份自动复用同一脚本（默认只备数据库，见上）。同一时间戳配对恢复适用于每日备份。
- 同一时间戳的 `.dump` 与 `-files.tar.gz` 配对恢复；各自 `.sha256` 校验。状态写 `backup-status.json`（最近成功/失败），
  失败可经 `BACKUP_ALERT_WEBHOOK` 告警。pg_dump 客户端低于服务器主版本时脚本明确报错中止。
- 恢复演练：`deploy/restore-drill.sh` 只对空的演练库执行；文件包解到临时目录核对哈希后再切换，禁止直接覆盖生产。
