import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * 防复发：代码写入审计表的 action 字面量必须都在数据库 CHECK 清单内。
 * 2026-12-21 生产事故：link_shared/unlink_shared 不在
 * order_file_audit_action_check 内，「设置关联」保存整事务被拒。
 * 新增审计动作时同步改迁移，本测试会先拦下。
 */

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

/** 取 SQL 中某个 CHECK (col IN (...)) 的值集合（取文件内最后一次出现） */
function checkValues(sql: string, column: string): Set<string> {
  const re = new RegExp(`${column} IN \\(([^)]*)\\)`, 'g')
  let last: string | null = null
  for (const m of sql.matchAll(re)) last = m[1]
  if (!last) throw new Error(`未找到 ${column} IN (...)`)
  return new Set([...last.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))
}

function expectSubset(actual: Iterable<string>, allowed: Set<string>, label: string) {
  const missing = [...new Set(actual)].filter((v) => !allowed.has(v))
  expect(missing, `${label} 有 CHECK 清单外的值`).toEqual([])
}

describe('审计 action 与数据库 CHECK 一致', () => {
  it('order_file_audit：代码全部 action（含 link_shared/unlink_shared）在 0068 清单内', () => {
    const allowed = checkValues(
      read('db/migrations/0068_order_file_annotations.sql'),
      'action',
    )
    expect(allowed.has('link_shared')).toBe(true)
    expect(allowed.has('unlink_shared')).toBe(true)
    const src = read('src/server/order-files.ts')
    // audit(client, ..., 'action', ...) 调用与类型联合里的字面量
    const used = [
      ...src.matchAll(/audit\(\s*client,[\s\S]{0,120}?,\s*'([a-z_]+)',/g),
      ...src.matchAll(/audit\(client,[^)]*?,\s*'([a-z_]+)',/g),
    ].map((m) => m[1])
    expect(used).toContain('link_shared')
    expect(used).toContain('unlink_shared')
    expectSubset(used, allowed, 'order_file_audit')
    // 类型联合与 CHECK 全集双向一致
    const union = src.match(/type OrderFileAuditAction =([\s\S]*?)\n\n/)
    expect(union).not.toBeNull()
    const unionValues = new Set(
      [...union![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
    )
    expect(unionValues).toEqual(allowed)
  })

  it('entity_audit：AuditAction / AuditEntityType 在最终约束内', () => {
    const lib = read('src/lib/entity-audit.ts')
    const actions = [...lib.matchAll(/export type AuditAction =([\s\S]*?)\n\n/g)][0][1]
    const entities = [...lib.matchAll(/export type AuditEntityType =([\s\S]*?)\n\n/g)][0][1]
    const actionAllowed = checkValues(read('db/migrations/0049_entity_audit.sql'), 'action')
    const entityAllowed = checkValues(
      read('db/migrations/0075_order_component_print_exemption.sql'),
      'entity_type',
    )
    expectSubset(
      [...actions.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
      actionAllowed,
      'entity_audit.action',
    )
    expectSubset(
      [...entities.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
      entityAllowed,
      'entity_audit.entity_type',
    )
  })

  it('ai_action_logs：actionType 联合在 0056 清单内', () => {
    const allowed = checkValues(
      read('db/migrations/0075_order_component_print_exemption.sql'),
      'action_type',
    )
    const src = read('src/server/mobile-actions.ts')
    const union = src.match(/actionType: ([\s\S]*?)\n/)![1]
    expectSubset(
      [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
      allowed,
      'ai_action_logs.action_type',
    )
  })

  it('其余审计表：进项发票/收付款/退税/刀线字面量在各自 CHECK 内', () => {
    const cases: Array<[string, string, string[]]> = [
      [
        'db/migrations/0030_incoming_invoice_errorproof.sql',
        'src/server/incoming-invoices.ts',
        ['create', 'update', 'delete', 'restore', 'confirm'],
      ],
      [
        'db/migrations/0031_ar_ap_payments.sql',
        'src/server/ar-ap.ts',
        ['create', 'update', 'delete', 'restore'],
      ],
      [
        'db/migrations/0033_tax_rebate_tracking.sql',
        'src/server/tax-rebate.ts',
        ['create', 'update', 'delete', 'restore'],
      ],
      [
        'db/migrations/0041_dieline_projects.sql',
        'src/server/dieline-projects.ts',
        ['create', 'update', 'delete'],
      ],
    ]
    for (const [migration, , used] of cases) {
      expectSubset(used, checkValues(read(migration), 'action'), migration)
    }
  })
})
