/**
 * DB 审计第 2 批：运维护栏回归测试。
 * - seed 护栏（演示数据安全默认、生产确认、管理员不重置）
 * - 迁移计划护栏（缺失/乱序/checksum）
 * - 备份脚本行为（假 pg_dump/pg_restore/rsync 注入 PATH）
 * - 恢复演练拒绝同库
 */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { describeDbTarget, planMigrations } from '@/lib/migration-plan'
import { isSeedConfirmed } from '@/lib/seed-policy'

const ROOT = process.cwd()

describe('seed 护栏', () => {
  it('生产 seed 需 SEED_CONFIRM=1，非生产不需要', () => {
    expect(isSeedConfirmed(undefined, 'production')).toBe(false)
    expect(isSeedConfirmed('0', 'production')).toBe(false)
    expect(isSeedConfirmed('1', 'production')).toBe(true)
    expect(isSeedConfirmed(undefined, 'development')).toBe(true)
    expect(isSeedConfirmed(undefined, undefined)).toBe(true)
  })

  it('管理员 seed 仅首次创建，不再 DO UPDATE 重置密码', () => {
    const sql = readFileSync(join(ROOT, 'db/seeds/0002_admin_user.sql'), 'utf8')
    expect(sql).toContain('ON CONFLICT (username) DO NOTHING')
    expect(sql).not.toContain('DO UPDATE')
  })

  it('迁移运行器含 advisory lock 与目标库打印', () => {
    const src = readFileSync(join(ROOT, 'scripts/migrate.ts'), 'utf8')
    expect(src).toContain('pg_try_advisory_lock')
    expect(src).toContain('pg_advisory_unlock')
    expect(src).toContain('describeDbTarget')
    expect(src).toContain('SEED_CONFIRM')
  })

  it('0048 迁移含 active 列与 role CHECK 且幂等', () => {
    const sql = readFileSync(
      join(ROOT, 'db/migrations/0048_users_active_role_check.sql'),
      'utf8',
    )
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS active')
    expect(sql).toContain("CHECK (role IN ('admin', 'staff'))")
    expect(sql).toContain('pg_constraint')
  })
})

describe('迁移计划护栏', () => {
  const files = [
    { version: '0001_a', checksum: 'aaa' },
    { version: '0002_b', checksum: 'bbb' },
    { version: '0003_c', checksum: 'ccc' },
  ]

  it('正常 pending', () => {
    const plan = planMigrations(files, new Map([['0001_a', 'aaa']]))
    expect(plan.pending).toEqual(['0002_b', '0003_c'])
    expect(plan.errors).toEqual([])
  })

  it('已应用文件缺失报错，显式放行降为警告', () => {
    const applied = new Map([
      ['0001_a', 'aaa'],
      ['0000_gone', 'xxx'],
    ])
    const plan = planMigrations(files, applied)
    expect(plan.errors.join()).toContain('0000_gone')
    const allowed = planMigrations(files, applied, { allowMissing: true })
    expect(allowed.errors).toEqual([])
    expect(allowed.warnings.join()).toContain('0000_gone')
  })

  it('乱序插入报错，显式放行才补跑', () => {
    const applied = new Map([
      ['0001_a', 'aaa'],
      ['0003_c', 'ccc'],
    ])
    const plan = planMigrations(files, applied)
    expect(plan.errors.join()).toContain('乱序')
    expect(plan.pending).toEqual([])
    const allowed = planMigrations(files, applied, { allowOutOfOrder: true })
    expect(allowed.pending).toEqual(['0002_b'])
  })

  it('checksum 不一致报错', () => {
    const plan = planMigrations(files, new Map([['0001_a', 'zzz']]))
    expect(plan.errors.join()).toContain('checksum mismatch')
  })

  it('目标库描述不含密码', () => {
    const desc = describeDbTarget('postgres://user:s3cret@dbhost:5433/erpdb')
    expect(desc).toBe('dbhost:5433/erpdb')
    expect(desc).not.toContain('s3cret')
  })
})

// ── 备份脚本：假工具注入 ────────────────────────────────────────────────────

function fakeBin(dir: string, name: string, body: string) {
  const p = join(dir, name)
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(p, 0o755)
}

function runBackup(env: Record<string, string>, binDir: string) {
  return spawnSync('bash', [join(ROOT, 'deploy/backup-db.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      DATABASE_URL: 'postgres://u:p@localhost:5432/erp',
      ...env,
    },
  })
}

describe('backup-db.sh', () => {
  function setup(dumpBody: string, restoreBody = 'exit 0') {
    const base = mkdtempSync(join(tmpdir(), 'erp-backup-test-'))
    const bin = join(base, 'bin')
    const backups = join(base, 'backups')
    mkdirSync(bin)
    mkdirSync(backups)
    fakeBin(bin, 'pg_dump', dumpBody)
    fakeBin(bin, 'pg_restore', restoreBody)
    return { base, bin, backups }
  }

  const okDump = `
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "-f" ]]; then echo "fake-dump-content" > "$2"; fi
  shift
done
exit 0`

  it('成功：生成带标签备份 + sha256，未配异地明确告警', () => {
    const { bin, backups } = setup(okDump)
    const r = runBackup({ BACKUP_DIR: backups, BACKUP_LABEL: 'pre-migrate' }, bin)
    expect(r.status).toBe(0)
    const files = readdirSync(backups)
    expect(files.some((f) => /^erp-pre-migrate-.*\.dump$/.test(f))).toBe(true)
    expect(files.some((f) => f.endsWith('.dump.sha256'))).toBe(true)
    expect(r.stderr).toContain('未配置异地备份')
  })

  it('迁移前备份默认只备数据：不打包文稿文件并明示，每日备份仍打包', () => {
    const { base, bin, backups } = setup(okDump)
    const store = join(base, 'files')
    mkdirSync(store)
    writeFileSync(join(store, 'artwork.ai'), 'fake-artwork')
    const pre = runBackup(
      { BACKUP_DIR: backups, BACKUP_LABEL: 'pre-migrate', ERP_FILE_STORE_DIR: store },
      bin,
    )
    expect(pre.status).toBe(0)
    expect(pre.stdout).toContain('文稿文件未做部署前打包')
    expect(readdirSync(backups).some((f) => f.endsWith('-files.tar.gz'))).toBe(false)
    const daily = runBackup({ BACKUP_DIR: backups, ERP_FILE_STORE_DIR: store }, bin)
    expect(daily.status).toBe(0)
    expect(readdirSync(backups).some((f) => f.endsWith('-files.tar.gz'))).toBe(true)
  })

  it('ERP_PRE_MIGRATE_FILES_BACKUP=1 恢复迁移前全量打包文件', () => {
    const { base, bin, backups } = setup(okDump)
    const store = join(base, 'files')
    mkdirSync(store)
    writeFileSync(join(store, 'artwork.ai'), 'fake-artwork')
    const r = runBackup(
      {
        BACKUP_DIR: backups,
        BACKUP_LABEL: 'pre-migrate',
        ERP_FILE_STORE_DIR: store,
        ERP_PRE_MIGRATE_FILES_BACKUP: '1',
      },
      bin,
    )
    expect(r.status).toBe(0)
    expect(readdirSync(backups).some((f) => f.endsWith('-files.tar.gz'))).toBe(true)
  })

  it('pg_dump 失败：退出非 0 且不留半成品 .dump（部署据此中止）', () => {
    const { bin, backups } = setup('echo boom >&2; exit 1')
    const r = runBackup({ BACKUP_DIR: backups }, bin)
    expect(r.status).not.toBe(0)
    expect(readdirSync(backups).filter((f) => f.endsWith('.dump'))).toEqual([])
    expect(readdirSync(backups)).toEqual([])
  })

  it('备份不可读（pg_restore --list 失败）：视为失败不落盘', () => {
    const { bin, backups } = setup(okDump, 'exit 1')
    const r = runBackup({ BACKUP_DIR: backups }, bin)
    expect(r.status).not.toBe(0)
    expect(readdirSync(backups)).toEqual([])
  })

  it('保留策略：过期清理但至少保留最新 KEEP_MIN 份', () => {
    const { bin, backups } = setup(okDump)
    const old = new Date(Date.now() - 30 * 24 * 3600 * 1000)
    for (const name of ['erp-20200101-000001.dump', 'erp-20200102-000001.dump', 'erp-20200103-000001.dump']) {
      const p = join(backups, name)
      writeFileSync(p, 'old')
      utimesSync(p, old, old)
    }
    const r = runBackup(
      { BACKUP_DIR: backups, RETAIN_DAYS: '14', BACKUP_KEEP_MIN: '2' },
      bin,
    )
    expect(r.status).toBe(0)
    const dumps = readdirSync(backups).filter((f) => f.endsWith('.dump'))
    // 新备份 + 最新 1 份旧的 = 2 份（KEEP_MIN=2 含新备份）
    expect(dumps.length).toBe(2)
    expect(dumps.some((f) => f.includes('20200103'))).toBe(true)
  })

  it('异地 rsync 成功调用；失败默认告警不阻断，REQUIRED=1 则失败', () => {
    const { base, bin, backups } = setup(okDump)
    const log = join(base, 'rsync.log')
    fakeBin(bin, 'rsync', `echo "$@" >> ${log}; exit 0`)
    const ok = runBackup(
      { BACKUP_DIR: backups, BACKUP_RSYNC_TARGET: 'user@host:/srv/backups/' },
      bin,
    )
    expect(ok.status).toBe(0)
    expect(readFileSync(log, 'utf8')).toContain('user@host:/srv/backups/')

    fakeBin(bin, 'rsync', 'exit 1')
    const warnOnly = runBackup(
      { BACKUP_DIR: backups, BACKUP_RSYNC_TARGET: 'user@host:/srv/backups/' },
      bin,
    )
    expect(warnOnly.status).toBe(0)
    expect(warnOnly.stderr).toContain('同步失败')

    const required = runBackup(
      {
        BACKUP_DIR: backups,
        BACKUP_RSYNC_TARGET: 'user@host:/srv/backups/',
        BACKUP_OFFSITE_REQUIRED: '1',
      },
      bin,
    )
    expect(required.status).not.toBe(0)
  })

  it('env 文件白名单读取：文件目录打包 + NAS 本地同步 + 状态文件', () => {
    const { base, bin, backups } = setup(okDump)
    const store = join(base, 'files')
    const nas = join(base, 'nas')
    mkdirSync(store); mkdirSync(nas)
    writeFileSync(join(store, 'artwork.pdf'), 'print-file')
    const envFile = join(base, 'erp.env')
    writeFileSync(envFile, [
      'DATABASE_URL=postgres://u:p@localhost:5432/erp',
      `ERP_FILE_STORE_DIR=${store}`,
      `BACKUP_NAS_TARGET=${nas}`,
      'BACKUP_OFFSITE_REQUIRED=1',
      'BACKUP_NAS_MOUNT_CHECK=0',
    ].join('\n'))
    const r = runBackup({ BACKUP_DIR: backups, ENV_FILE: envFile, DATABASE_URL: '' }, bin)
    expect(r.status).toBe(0)
    const nasFiles = readdirSync(nas)
    expect(nasFiles.some((f) => f.endsWith('.dump'))).toBe(true)
    expect(nasFiles.some((f) => f.endsWith('-files.tar.gz'))).toBe(true)
    expect(nasFiles.some((f) => f.endsWith('.sha256'))).toBe(true)
    expect(readFileSync(join(backups, 'backup-status.json'), 'utf8')).toContain('"ok"')
  })

  it('NAS 未挂载直接失败，不写本地冒充', () => {
    const { base, bin, backups } = setup(okDump)
    const nas = join(base, 'not-mounted')
    mkdirSync(nas)
    const r = runBackup(
      { BACKUP_DIR: backups, BACKUP_NAS_TARGET: nas, BACKUP_OFFSITE_REQUIRED: '1' },
      bin,
    )
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('NAS 未挂载')
    expect(readdirSync(nas)).toEqual([])
  })

  it('NAS 保留清理：7 天日备全留，之后每周 1 份，超 35 天删除', () => {
    const { base, bin, backups } = setup(okDump)
    const nas = join(base, 'nas')
    mkdirSync(nas)
    const stamp = (daysAgo: number) => {
      const d = new Date(Date.now() - daysAgo * 24 * 3600 * 1000)
      const pad = (n: number) => String(n).padStart(2, '0')
      return `erp-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-031700.dump`
    }
    // 10 天前同周两份（只留新）、40 天前一份（删）、3 天前一份（留）
    for (const days of [3, 10, 11, 40]) writeFileSync(join(nas, stamp(days)), 'old')
    const r = runBackup(
      { BACKUP_DIR: backups, BACKUP_NAS_TARGET: nas, BACKUP_NAS_MOUNT_CHECK: '0' },
      bin,
    )
    expect(r.status).toBe(0)
    const dumps = readdirSync(nas).filter((f) => f.endsWith('.dump'))
    expect(dumps).toContain(stamp(3))
    expect(dumps).toContain(stamp(10))
    expect(dumps).not.toContain(stamp(40))
    // 新备份 + 3天 + 周备1份 = 3（10/11 同周合并；跨周边界时至多 4）
    expect(dumps.length).toBeLessThanOrEqual(4)
  })
})

describe('restore-drill.sh 护栏', () => {
  it('目标与生产同库时拒绝', () => {
    const base = mkdtempSync(join(tmpdir(), 'erp-drill-test-'))
    const dump = join(base, 'erp-test.dump')
    writeFileSync(dump, 'fake')
    const url = 'postgres://u:p@localhost:5432/erp'
    const r = spawnSync('bash', [join(ROOT, 'deploy/restore-drill.sh'), dump], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CONFIRM_RESTORE_DRILL: '1',
        RESTORE_DATABASE_URL: url,
        DATABASE_URL: url,
      },
    })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('拒绝')
  })

  it('未显式确认时拒绝', () => {
    const base = mkdtempSync(join(tmpdir(), 'erp-drill-test-'))
    const dump = join(base, 'erp-test.dump')
    writeFileSync(dump, 'fake')
    const r = spawnSync('bash', [join(ROOT, 'deploy/restore-drill.sh'), dump], {
      encoding: 'utf8',
      env: {
        ...process.env,
        RESTORE_DATABASE_URL: 'postgres://u:p@localhost:5432/drill',
      },
    })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('CONFIRM_RESTORE_DRILL')
  })
})

describe('部署与 CI 配置', () => {
  it('部署脚本迁移前备份且失败中止', () => {
    const src = readFileSync(join(ROOT, 'deploy/install-app-host.sh'), 'utf8')
    expect(src).toContain('BACKUP_LABEL=pre-migrate')
    expect(src).toContain('迁移前备份失败，部署中止')
    expect(src.indexOf('backup-db.sh')).toBeLessThan(src.indexOf('pnpm db:migrate'))
    // 部署自动设置：目录/env 补齐/NAS 检查/fstab/每日 timer，幂等不覆盖
    expect(src).toContain('/var/lib/erp/files')
    expect(src).toContain('ensure_env BACKUP_NAS_TARGET')
    expect(src).toContain('erp-backup.timer')
    expect(src).toContain('OnCalendar=*-*-* 03:17:00')
    expect(src).toContain('脚本不写密码')
  })

  it('CI 含空库冒烟 job', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toContain('db-smoke:')
    expect(ci).toContain('postgres:16')
    expect(ci).toContain('db-smoke-check.ts')
  })

  it('shell 脚本语法正确', () => {
    for (const f of [
      'deploy/backup-db.sh',
      'deploy/restore-drill.sh',
      'deploy/install-app-host.sh',
      'deploy/install-pg-backup.sh',
      'deploy/pg-backup.example.sh',
    ]) {
      expect(existsSync(join(ROOT, f))).toBe(true)
      execFileSync('bash', ['-n', join(ROOT, f)])
    }
  })
})
