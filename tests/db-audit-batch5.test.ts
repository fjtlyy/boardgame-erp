import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { dbConstraintMessage } from '@/lib/db-error-messages'
import {
  manualExchangeRateSnapshot,
  pickExchangeRateAsOf,
} from '@/lib/exchange-rate-snapshot'
import { quoteComponentsToOrderInput } from '@/lib/quote-convert'

// 合成数据（客户/产品/汇率均为虚构）
const migration = readFileSync(
  join(process.cwd(), 'db/migrations/0051_structural_consistency.sql'),
  'utf8',
)
const quoteServer = readFileSync(
  join(process.cwd(), 'src/server/quote-profit.ts'),
  'utf8',
)
const ordersServer = readFileSync(join(process.cwd(), 'src/server/orders.ts'), 'utf8')
const arApServer = readFileSync(join(process.cwd(), 'src/server/ar-ap.ts'), 'utf8')
const subcontractsServer = readFileSync(
  join(process.cwd(), 'src/server/subcontracts.ts'),
  'utf8',
)
const incomingServer = readFileSync(
  join(process.cwd(), 'src/server/incoming-invoices.ts'),
  'utf8',
)
const shipmentsServer = readFileSync(
  join(process.cwd(), 'src/server/shipments.ts'),
  'utf8',
)
const qualityScript = readFileSync(
  join(process.cwd(), 'scripts/check-product-data-quality.ts'),
  'utf8',
)

describe('汇率按业务日期取快照', () => {
  const rows = [
    { currency: 'USD', rateToCny: 7.1, rateDate: '2026-11-02', note: '维护' },
    { currency: 'USD', rateToCny: 7.2, rateDate: '2026-12-01', note: '自动同步' },
    { currency: 'USD', rateToCny: 7.3, rateDate: '2026-12-18', note: null },
    { currency: 'EUR', rateToCny: 7.8, rateDate: '2026-12-01', note: null },
  ]

  it('补录历史付款取业务日期前最近汇率，不冻结最新', () => {
    const snap = pickExchangeRateAsOf(rows, 'USD', '2026-11-15')
    expect(snap?.rateToCny).toBe(7.1)
    expect(snap?.exchangeRateDate).toBe('2026-11-02')
    expect(snap?.exchangeRateSource).toBe('maintained')
  })

  it('业务日期前无汇率返回 null，不静默拿未来汇率', () => {
    expect(pickExchangeRateAsOf(rows, 'USD', '2026-10-01')).toBeNull()
    expect(pickExchangeRateAsOf(rows, 'GBP', '2026-12-18')).toBeNull()
  })

  it('CNY 固定 1 且日期为业务日期；手动填写标 manual', () => {
    expect(pickExchangeRateAsOf(rows, 'CNY', '2026-11-15')).toEqual({
      rateToCny: 1,
      exchangeRateDate: '2026-11-15',
      exchangeRateSource: 'cny',
      note: null,
    })
    expect(manualExchangeRateSnapshot(7.05, '2026-11-15')).toEqual({
      rateToCny: 7.05,
      exchangeRateDate: '2026-11-15',
      exchangeRateSource: 'manual',
      note: null,
    })
  })

  it('收付款/退税/报价写入路径带快照日期与来源', () => {
    expect(arApServer).toContain('getExchangeRateAsOf(input.currency, input.paidOn)')
    expect(arApServer).toContain('exchange_rate_date=$14')
    expect(quoteServer).toContain('rate_to_cny, exchange_rate_date, exchange_rate_source')
  })
})

describe('报价转单走正常建单', () => {
  it('模板形 components 映射为建单输入并注入游戏名/套数', () => {
    const { components, placeholder } = quoteComponentsToOrderInput(
      [
        { accessoryCode: 'box', alias: '外盒', values: { quantity: 1 } },
        { accessoryCode: 'custom', alias: '规则书', values: { kindLabel: '规则书', quantity: 1 } },
      ],
      '合成游戏',
      1000,
    )
    expect(placeholder).toBe(false)
    expect(components).toHaveLength(2)
    expect(components[0]).toMatchObject({
      type: 'box',
      productName: '合成游戏',
      productSets: 1000,
      productGroup: 'quote-game',
    })
    expect(components[1].type).toBe('custom')
  })

  it('报价无配件时合成占位配件，不再转出空 BOM', () => {
    const { components, placeholder } = quoteComponentsToOrderInput([], '合成游戏', 500)
    expect(placeholder).toBe(true)
    expect(components).toHaveLength(1)
    expect(components[0].values).toMatchObject({ kindLabel: '待补规格', quantity: 1 })
    expect(components[0].productSets).toBe(500)
  })

  it('转单调用建单核心、占位跳过学习、过期报价拒绝', () => {
    expect(quoteServer).toContain('insertOrderInTx(')
    expect(quoteServer).toContain('skipLearning: placeholder')
    expect(quoteServer).toContain("quote.status === 'expired'")
    expect(quoteServer).not.toContain('INSERT INTO erp.orders')
    expect(ordersServer).toContain('insertOrderInTx(client, user.id, parsed.data, { ...internalOpts,')
  })
})

describe('DB 约束错误中文映射', () => {
  it('复合 FK 与 CHECK 约束名映射中文提示', () => {
    expect(
      dbConstraintMessage({ code: '23503', constraint: 'fk_shi_shipment_order' }),
    ).toContain('发货明细与订单归属不一致')
    expect(
      dbConstraintMessage({
        code: '23514',
        constraint: 'incoming_invoices_total_equals_parts',
      }),
    ).toContain('价税合计')
  })

  it('触发器中文消息可外露，未知 DB 错误仍脱敏', () => {
    expect(
      dbConstraintMessage({
        code: '23514',
        message: '配件累计分配量 120 超过 BOM 总量 100，请减少分配数量',
      }),
    ).toContain('超过 BOM 总量')
    expect(
      dbConstraintMessage({ code: '23514', constraint: 'some_other_check', message: 'x' }),
    ).toBeNull()
    expect(dbConstraintMessage(new Error('业务错误'))).toBeNull()
    expect(dbConstraintMessage(null)).toBeNull()
  })
})

describe('迁移 0051 结构一致性', () => {
  it('复合 FK 覆盖冗余 order_id 表且 NOT VALID 落地', () => {
    for (const name of [
      'fk_sci_sub_contract_order',
      'fk_shi_shipment_order',
      'fk_cd_shipment_order',
      'fk_ii_shipment_order',
      'fk_trr_declaration_order',
      'fk_trr_declaration_shipment',
      'fk_trr_shipment_order',
      'fk_of_source_file_order',
    ]) {
      expect(migration).toContain(name)
    }
    expect(migration).toContain('NOT VALID')
    expect(migration).toContain('VALIDATE CONSTRAINT')
    expect(migration).toContain('ON DELETE SET NULL (shipment_id)')
  })

  it('触发器补盲区：排除取消、锁订单行、恢复复核、BOM 改小、终态、核销单位、报关附件', () => {
    expect(migration).toContain("sc.status <> 'cancelled'")
    expect(migration).toContain("s.status <> 'cancelled'")
    expect(migration).toContain('FOR UPDATE')
    expect(migration).toContain('recheck_sub_contract_restore')
    expect(migration).toContain('recheck_shipment_restore')
    expect(migration).toContain('check_order_bom_shrink')
    expect(migration).toContain('check_order_terminal_status')
    expect(migration).toContain('check_payment_allocation_party')
    expect(migration).toContain('check_customs_attachment_order')
  })

  it('汇率快照列与 CNY 存量回填，非 CNY 不伪造', () => {
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS exchange_rate_date')
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS exchange_rate_source')
    expect(migration).toContain("exchange_rate_source = 'cny'")
    expect(migration).not.toContain("exchange_rate_source = 'maintained'")
  })

  it('累计口径排除取消：视图/发货重算/订单编辑', () => {
    expect(migration).toContain('CREATE OR REPLACE VIEW erp.v_component_allocation')
    expect(shipmentsServer).toContain("sh.status <> 'cancelled'")
    expect(ordersServer).toContain("sc.status <> 'cancelled'")
  })

  it('子合同/进项发票变更复核已有核销与退税关联', () => {
    expect(subcontractsServer).toContain('已有付款核销，不能更换供应商')
    expect(subcontractsServer).toContain('金额不能低于已核销付款')
    expect(incomingServer).toContain('价税合计不能低于已核销付款')
    expect(incomingServer).toContain('已关联退税抵扣，不能改种类或状态')
    expect(incomingServer).toContain('已有付款核销或退税关联，不能删除')
  })

  it('数据质量脚本含结构一致性清单与未验证约束', () => {
    expect(qualityScript).toContain('结构一致性（0051')
    expect(qualityScript).toContain('未验证约束（NOT VALID）')
    expect(qualityScript).toContain('汇率快照来源未知')
  })
})
