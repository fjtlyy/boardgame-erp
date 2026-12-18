/**
 * 空库冒烟核对（CI db-smoke job 与本地隔离库共用）。
 *
 * 前置：已对空库跑完 pnpm db:migrate && pnpm db:seed。
 * 核对：迁移记录与文件数一致、关键表存在、字典/管理员已 seed、
 * 演示数据未写入（无 SEED_DEMO 时）、role CHECK 生效、users.active 列存在。
 * 任一不满足退出码 1。
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { Client } from 'pg'

const KEY_TABLES = [
  'users',
  'customers',
  'suppliers',
  'orders',
  'sub_contracts',
  'shipments',
  'dictionary',
  'schema_migrations',
  'products',
  'order_files',
]

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL missing')
  const client = new Client({ connectionString: url })
  await client.connect()
  const failures: string[] = []
  const check = (name: string, ok: boolean, detail = '') => {
    console.log(`${ok ? '✅' : '❌'} ${name}${detail ? `（${detail}）` : ''}`)
    if (!ok) failures.push(name)
  }
  try {
    const migrationFiles = readdirSync(join(process.cwd(), 'db/migrations'))
      .filter((f) => f.endsWith('.sql')).length
    const applied = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM erp.schema_migrations',
    )
    check(
      '迁移记录与文件数一致',
      Number(applied.rows[0].n) === migrationFiles,
      `applied=${applied.rows[0].n} files=${migrationFiles}`,
    )

    const tables = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema='erp' AND table_type='BASE TABLE'`,
    )
    const names = new Set(tables.rows.map((r) => r.table_name))
    check('erp 表数量 >= 40', names.size >= 40, `${names.size} 张`)
    for (const t of KEY_TABLES) check(`关键表 erp.${t}`, names.has(t))

    const dict = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM erp.dictionary',
    )
    check('字典 seed 已写入', Number(dict.rows[0].n) > 0, `${dict.rows[0].n} 条`)

    const admin = await client.query<{ role: string; active: boolean }>(
      `SELECT role, active FROM erp.users WHERE username='fjt'`,
    )
    check(
      '初始管理员存在且启用',
      admin.rows[0]?.role === 'admin' && admin.rows[0]?.active === true,
    )

    if (process.env.SEED_DEMO !== '1') {
      const demo = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM erp.customers WHERE code LIKE 'CUS-%'`,
      )
      check('演示数据未写入', Number(demo.rows[0].n) === 0)
    }

    // role CHECK：非法 role 应被拒绝（事务内试插后回滚）
    await client.query('BEGIN')
    let roleRejected = false
    try {
      await client.query(
        `INSERT INTO erp.users (username, password_hash, role)
         VALUES ('smoke_bad_role', 'x', 'superuser')`,
      )
    } catch {
      roleRejected = true
    }
    await client.query('ROLLBACK')
    check('users.role CHECK 拒绝非法值', roleRejected)
  } finally {
    await client.end()
  }
  if (failures.length) {
    console.error(`\n❌ 空库冒烟失败：${failures.join('、')}`)
    process.exit(1)
  }
  console.log('\n✅ 空库冒烟全部通过')
}

main().catch((e) => {
  console.error('❌', e instanceof Error ? e.message : e)
  process.exit(1)
})
