/**
 * 通用审计保留清理（迁移 0049）：默认只读 dry-run，只统计不删除。
 *
 *   pnpm exec tsx scripts/cleanup-entity-audit.ts              # dry-run：统计将删条数
 *   pnpm exec tsx scripts/cleanup-entity-audit.ts --days 730   # dry-run 指定保留天数
 *   pnpm exec tsx scripts/cleanup-entity-audit.ts --apply --days 730
 *                                                              # 真删（必须显式 --apply 且给 --days）
 *
 * 建议保留 730 天（2 年）。不自动删、不挂定时任务：由管理员人工确认后执行，
 * 执行前先备份（见 docs/backup-restore.md）。--days 下限 90，防误删近期审计。
 */
import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

const DEFAULT_DAYS = 730
const MIN_DAYS = 90

function parseArgs(argv: string[]): { apply: boolean; days: number; daysExplicit: boolean } {
  let apply = false
  let days = DEFAULT_DAYS
  let daysExplicit = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') apply = true
    else if (argv[i] === '--days') {
      days = Number(argv[i + 1])
      daysExplicit = true
      i++
    } else {
      throw new Error(`未知参数 ${argv[i]}（只支持 --apply / --days N）`)
    }
  }
  if (!Number.isInteger(days) || days < MIN_DAYS) {
    throw new Error(`--days 须为不小于 ${MIN_DAYS} 的整数（防误删近期审计），收到 ${days}`)
  }
  if (apply && !daysExplicit) {
    throw new Error('--apply 真删必须显式给 --days N（建议 730），不接受默认天数直接删')
  }
  return { apply, days, daysExplicit }
}

async function main() {
  const { apply, days } = parseArgs(process.argv.slice(2))
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing in .env.local')
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    const reg = await client.query<{ regclass: string | null }>(
      `SELECT to_regclass('erp.entity_audit') AS regclass`,
    )
    if (!reg.rows[0]?.regclass) {
      console.log('erp.entity_audit 表不存在（迁移 0049 未跑），无可清理。')
      return
    }
    const stats = await client.query<{ total: string; old: string; oldest: string | null }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE created_at < now() - ($1::int * interval '1 day'))::text AS old,
              MIN(created_at)::text AS oldest
       FROM erp.entity_audit`,
      [days],
    )
    const { total, old, oldest } = stats.rows[0]
    console.log(
      `审计总计 ${total} 条，最早 ${oldest ?? '—'}；保留 ${days} 天口径下超期 ${old} 条。`,
    )
    if (!apply) {
      console.log('dry-run：未删除任何记录。真删请显式加 --apply --days N（执行前先备份）。')
      return
    }
    const del = await client.query(
      `DELETE FROM erp.entity_audit
       WHERE created_at < now() - ($1::int * interval '1 day')`,
      [days],
    )
    console.log(`已删除 ${del.rowCount ?? 0} 条超期审计记录（保留最近 ${days} 天）。`)
  } finally {
    await client.end()
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
