import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(
  join(process.cwd(), 'db/migrations/0059_card_back_backfill_same.sql'),
  'utf8',
)

describe('迁移 0059 存量卡牌统一背面回填', () => {
  it('覆盖订单/商品库/模板/报价/投影/最近值，全部填 same', () => {
    for (const table of [
      'erp.orders',
      'erp.products',
      'erp.product_templates',
      'erp.quotes',
      'erp.order_components',
      'erp.accessory_last_values',
    ]) {
      expect(sql).toContain(`UPDATE ${table}`)
    }
    expect(sql).toContain('\'"same"\'::jsonb')
    // 不把任何存量改成 different
    expect(sql).not.toContain('\'"different"\'::jsonb')
  })

  it('只填缺失/非法，已选 different 保留，非卡牌不填', () => {
    expect(sql).toContain("NOT IN ('same', 'different')")
    expect(sql).toContain("item ->> 'type' = 'card'")
    expect(sql).toContain("comp ->> 'accessoryCode' = 'card'")
    expect(sql).toContain("oc.kind_code = 'card' OR oc.type = 'card'")
    // 计数口径：different 保留数在部署日志可见
    expect(sql).toContain('different 保留')
  })

  it('订纸活跃工单只标过期不改数量金额，legacy 不处理', () => {
    expect(sql).toContain('UPDATE erp.paper_orders')
    expect(sql).toContain("po.status IN ('draft', 'confirmed', 'ordered')")
    expect(sql).toContain('is_stale = true')
    expect(sql).not.toMatch(/UPDATE erp\.paper_orders[\s\S]*?SET[^;]*total_sheets/)
  })

  it('幂等：重跑靠缺失条件与过期原因去重', () => {
    expect(sql).toContain("NOT LIKE '%存量卡牌已统一填同一背面%'")
    expect(sql).toContain('jsonb_array_length')
  })
})
