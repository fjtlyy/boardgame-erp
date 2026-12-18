/**
 * Idempotent migration runner.
 *
 *   pnpm tsx scripts/migrate.ts            # apply pending migrations
 *   pnpm tsx scripts/migrate.ts --seed     # apply migrations + seed data
 *                                          # 演示 seed 仅显式 SEED_DEMO=1 才跑（与 NODE_ENV 无关）；
 *                                          # 生产 seed 需显式 SEED_CONFIRM=1；
 *                                          # 管理员 seed 仅首次创建，重跑不重置密码
 *   pnpm tsx scripts/migrate.ts --status   # only print status (no writes)
 *   pnpm tsx scripts/migrate.ts --reset    # DROP SCHEMA erp CASCADE (危险!)
 *
 * 设计：
 *   1) 每个 migration 文件名形如 NNNN_xxx.sql，按字典序执行
 *   2) erp.schema_migrations 表记录 version + checksum；checksum 不一致直接抛错
 *   3) 每个 migration 文件单独事务提交（PostgreSQL 枚举 ADD VALUE 后需提交方可在后续迁移中使用）
 *   4) 全程持有 advisory lock，防两个部署并发跑迁移；失败停在当前迁移，后续不执行
 *   5) 已应用文件缺失 / 乱序插入默认报错（MIGRATE_ALLOW_MISSING /
 *      MIGRATE_ALLOW_OUT_OF_ORDER=1 显式放行，见 src/lib/migration-plan.ts）
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { config as loadEnv } from 'dotenv'
import bcrypt from 'bcryptjs'
import { Client } from 'pg'

import { describeDbTarget, planMigrations } from '../src/lib/migration-plan'
import { isDemoSeedAllowed, isDemoSeedFile, isSeedConfirmed } from '../src/lib/seed-policy'

loadEnv({ path: '.env.local' })
loadEnv()

const ARGS = new Set(process.argv.slice(2))
const DO_SEED = ARGS.has('--seed')
const DO_STATUS = ARGS.has('--status')
const DO_RESET = ARGS.has('--reset')

if (DO_RESET && process.env.NODE_ENV === 'production') {
  console.error('Refusing --reset when NODE_ENV=production')
  process.exit(1)
}

const MIGRATIONS_DIR = join(process.cwd(), 'db/migrations')
const SEEDS_DIR = join(process.cwd(), 'db/seeds')

function listSql(dir: string) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({
      version: f.replace(/\.sql$/, ''),
      file: f,
      path: join(dir, f),
    }))
}

function checksum(text: string) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

// 迁移 advisory lock 键（固定常量，所有部署共用同一把锁）
const MIGRATE_LOCK_KEY = 727272
const MIGRATE_LOCK_WAIT_SEC = Number(process.env.MIGRATE_LOCK_WAIT_SEC ?? 120)

async function acquireMigrateLock(client: Client) {
  const deadline = Date.now() + MIGRATE_LOCK_WAIT_SEC * 1000
  for (;;) {
    const r = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [MIGRATE_LOCK_KEY],
    )
    if (r.rows[0].locked) return
    if (Date.now() >= deadline) {
      throw new Error(
        `等待迁移锁超时（${MIGRATE_LOCK_WAIT_SEC}s）：可能有另一个部署正在跑迁移。` +
          '确认无并发部署后重试，或调大 MIGRATE_LOCK_WAIT_SEC',
      )
    }
    console.log('⏳ 迁移锁被占用（另一个部署在跑？），等待中…')
    await new Promise((res) => setTimeout(res, 2000))
  }
}

async function renderSeedSql(sql: string) {
  // Very small templating to keep secrets out of git.
  // Supported:
  //   {{ENV:VAR_NAME}}    -> replaced with raw env value
  //   {{BCRYPT:VAR_NAME}} -> replaced with bcrypt hash of env value
  const envRegex = /\{\{ENV:([A-Z0-9_]+)\}\}/g
  const bcryptRegex = /\{\{BCRYPT:([A-Z0-9_]+)\}\}/g

  sql = sql.replace(envRegex, (_m, name: string) => {
    const v = process.env[name]
    if (!v) throw new Error(`Seed template missing env var: ${name}`)
    return v
  })

  const matches = [...sql.matchAll(bcryptRegex)]
  if (matches.length === 0) return sql

  const hashed: Record<string, string> = {}
  for (const match of matches) {
    const name = match[1]
    if (hashed[name]) continue
    const v = process.env[name]
    if (!v) throw new Error(`Seed template missing env var: ${name}`)
    hashed[name] = await bcrypt.hash(v, 10)
  }

  sql = sql.replace(bcryptRegex, (_m, name: string) => hashed[name]!)
  return sql
}

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL missing in .env.local')

  if (DO_SEED && !isSeedConfirmed()) {
    console.error(
      'Refusing --seed in production without SEED_CONFIRM=1。' +
        `目标库 ${describeDbTarget(url)}；确认无误后 SEED_CONFIRM=1 pnpm db:seed`,
    )
    process.exit(1)
  }
  console.log(
    `目标库：${describeDbTarget(url)}（NODE_ENV=${process.env.NODE_ENV ?? '未设置'}）`,
  )

  const client = new Client({ connectionString: url })
  await client.connect()

  let lockHeld = false
  try {
    if (!DO_STATUS) {
      await acquireMigrateLock(client)
      lockHeld = true
    }
    if (DO_RESET) {
      console.log('⚠️  --reset: DROP SCHEMA erp CASCADE')
      await client.query('DROP SCHEMA IF EXISTS erp CASCADE')
      console.log('   schema dropped\n')
    }

    // 0001 must run first to create erp.schema_migrations
    const migrations = listSql(MIGRATIONS_DIR)
    const allSeeds = DO_SEED ? listSql(SEEDS_DIR) : []
    const demoAllowed = isDemoSeedAllowed()
    const seeds = allSeeds.filter((s) => demoAllowed || !isDemoSeedFile(s.file))
    const skippedSeeds = allSeeds.filter((s) => !demoAllowed && isDemoSeedFile(s.file))
    if (skippedSeeds.length) {
      console.log(
        `⏭  跳过演示 seed（${skippedSeeds.map((s) => s.file).join(', ')}）：` +
          '演示数据仅显式 SEED_DEMO=1 才写入（与 NODE_ENV 无关）',
      )
    }

    // 看看 schema_migrations 表存不存在
    const tableExists = (
      await client.query<{ exists: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM information_schema.tables
           WHERE table_schema='erp' AND table_name='schema_migrations'
         ) as exists`,
      )
    ).rows[0].exists

    let applied: Map<string, string> = new Map()
    if (tableExists) {
      const r = await client.query<{ version: string; checksum: string }>(
        'SELECT version, checksum FROM erp.schema_migrations',
      )
      applied = new Map(r.rows.map((row) => [row.version, row.checksum]))
    }

    if (DO_STATUS) {
      console.log('Migrations:')
      for (const m of migrations) {
        const sql = readFileSync(m.path, 'utf8')
        const cs = checksum(sql)
        const prev = applied.get(m.version)
        const tag = !prev ? '⏳ pending' : prev === cs ? '✅ applied' : '⚠️  CHECKSUM MISMATCH'
        console.log(`  ${m.version}  ${tag}`)
      }
      return
    }

    // 找出 pending（含缺失/乱序/checksum 护栏）
    const fileContents = new Map(
      migrations.map((m) => {
        const sql = readFileSync(m.path, 'utf8')
        return [m.version, { sql, cs: checksum(sql) }] as const
      }),
    )
    const plan = planMigrations(
      migrations.map((m) => ({
        version: m.version,
        checksum: fileContents.get(m.version)!.cs,
      })),
      applied,
      {
        allowMissing: process.env.MIGRATE_ALLOW_MISSING === '1',
        allowOutOfOrder: process.env.MIGRATE_ALLOW_OUT_OF_ORDER === '1',
      },
    )
    for (const w of plan.warnings) console.log(`⚠️  ${w}`)
    if (plan.errors.length) {
      throw new Error(plan.errors.join('\n'))
    }
    const pending = plan.pending.map((version) => ({
      version,
      sql: fileContents.get(version)!.sql,
      cs: fileContents.get(version)!.cs,
    }))

    if (pending.length === 0) {
      console.log('✅ no pending migrations')
    } else {
      console.log(`▶ applying ${pending.length} migration(s) (one transaction per file)`)
      for (const m of pending) {
        process.stdout.write(`  · ${m.version} ... `)
        await client.query('BEGIN')
        try {
          await client.query(m.sql)
          await client.query(
            'INSERT INTO erp.schema_migrations (version, checksum) VALUES ($1, $2)',
            [m.version, m.cs],
          )
          await client.query('COMMIT')
          console.log('ok')
        } catch (e) {
          await client.query('ROLLBACK')
          console.log('FAILED')
          const msg = e instanceof Error ? e.message : String(e)
          throw new Error(
            `迁移 ${m.version} 失败，已回滚该迁移，后续迁移未执行。` +
              `修复后重跑 pnpm db:migrate 即可（已应用的不重复跑）。原因：${msg}`,
          )
        }
      }
      console.log('✅ migrations committed')
    }

    if (DO_SEED && seeds.length) {
      console.log(`\n▶ applying ${seeds.length} seed(s)`)
      await client.query('BEGIN')
      try {
        for (const s of seeds) {
          // 管理员已存在时不要求 INITIAL_ADMIN_PASSWORD（重跑 seed 不重置密码）
          if (
            s.file.includes('admin_user') &&
            !process.env.INITIAL_ADMIN_PASSWORD
          ) {
            const exists = await client.query<{ exists: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM erp.users WHERE username='fjt') AS exists`,
            )
            if (exists.rows[0].exists) {
              console.log(`  · ${s.version} ... 跳过（管理员已存在，不重置密码）`)
              continue
            }
            throw new Error(
              'INITIAL_ADMIN_PASSWORD 未设置且管理员不存在：首次 seed 必须提供初始管理员密码',
            )
          }
          process.stdout.write(`  · ${s.version} ... `)
          const raw = readFileSync(s.path, 'utf8')
          const sql = await renderSeedSql(raw)
          await client.query(sql)
          console.log('ok')
        }
        await client.query('COMMIT')
        console.log('✅ seeds committed')
      } catch (e) {
        await client.query('ROLLBACK')
        throw e
      }
    }

    // 摘要
    const sum = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema='erp' AND table_type='BASE TABLE'
       ORDER BY table_name`,
    )
    console.log(`\nerp.* tables (${sum.rows.length}):`)
    for (const r of sum.rows) console.log(`  · ${r.table_name}`)
  } finally {
    if (lockHeld) {
      await client
        .query('SELECT pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY])
        .catch(() => undefined)
    }
    await client.end()
  }
}

main().catch((e) => {
  console.error('\n❌', e.message)
  if (e.detail) console.error('  detail:', e.detail)
  if (e.hint) console.error('  hint:', e.hint)
  process.exit(1)
})
