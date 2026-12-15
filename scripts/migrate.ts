/**
 * Idempotent migration runner.
 *
 *   pnpm tsx scripts/migrate.ts            # apply pending migrations
 *   pnpm tsx scripts/migrate.ts --seed     # apply migrations + seed data
 *                                          # 演示 seed 默认仅非生产环境跑；
 *                                          # 生产需显式 SEED_DEMO=1（见 src/lib/seed-policy.ts）
 *   pnpm tsx scripts/migrate.ts --status   # only print status (no writes)
 *   pnpm tsx scripts/migrate.ts --reset    # DROP SCHEMA erp CASCADE (危险!)
 *
 * 设计：
 *   1) 每个 migration 文件名形如 NNNN_xxx.sql，按字典序执行
 *   2) erp.schema_migrations 表记录 version + checksum；checksum 不一致直接抛错
 *   3) 每个 migration 文件单独事务提交（PostgreSQL 枚举 ADD VALUE 后需提交方可在后续迁移中使用）
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { config as loadEnv } from 'dotenv'
import bcrypt from 'bcryptjs'
import { Client } from 'pg'

import { isDemoSeedAllowed, isDemoSeedFile } from '../src/lib/seed-policy'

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

  const client = new Client({ connectionString: url })
  await client.connect()

  try {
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
          '生产环境默认不写入演示数据，确需写入请显式 SEED_DEMO=1',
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

    // 找出 pending
    const pending: { version: string; sql: string; cs: string }[] = []
    for (const m of migrations) {
      const sql = readFileSync(m.path, 'utf8')
      const cs = checksum(sql)
      const prev = applied.get(m.version)
      if (!prev) {
        pending.push({ version: m.version, sql, cs })
      } else if (prev !== cs) {
        throw new Error(
          `Migration ${m.version} checksum mismatch (db=${prev}, file=${cs}). ` +
            'Migrations are immutable once applied; create a new file instead.',
        )
      }
    }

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
          throw e
        }
      }
      console.log('✅ migrations committed')
    }

    if (DO_SEED && seeds.length) {
      console.log(`\n▶ applying ${seeds.length} seed(s)`)
      await client.query('BEGIN')
      try {
        for (const s of seeds) {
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
    await client.end()
  }
}

main().catch((e) => {
  console.error('\n❌', e.message)
  if (e.detail) console.error('  detail:', e.detail)
  if (e.hint) console.error('  hint:', e.hint)
  process.exit(1)
})
