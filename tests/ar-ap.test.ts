import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  agingBucket,
  buildArApExcelXml,
  buildStatement,
  buildStatementExcelXml,
  dueDate,
  invoiceDifferences,
  overdueDays,
  summarizeByParty,
  validateAllocations,
  type AllocationTargetInfo,
  type OpenItem,
} from '@/lib/ar-ap'

const target = (
  kind: AllocationTargetInfo['kind'],
  id: string,
  totalCents: number,
  allocatedByOthersCents = 0,
  currency = 'USD',
): [string, AllocationTargetInfo] => [
  `${kind}:${id}`,
  { kind, id, label: `${kind} ${id}`, currency, totalCents, allocatedByOthersCents },
]

describe('到期日与账龄', () => {
  it('到期日 = 基准日 + 账期，缺基准日为未知', () => {
    expect(dueDate('2026-12-01', 30)).toBe('2026-12-31')
    expect(dueDate('2026-12-01', 0)).toBe('2026-12-01')
    expect(dueDate(null, 30)).toBeNull()
    expect(dueDate('2026-99-99', 30)).toBeNull()
  })

  it('账龄分桶边界', () => {
    const today = '2026-12-16'
    expect(agingBucket('2026-12-20', today)).toBe('not_due')
    expect(agingBucket('2026-12-16', today)).toBe('not_due')
    expect(agingBucket('2026-12-15', today)).toBe('d0_30')
    expect(agingBucket('2026-11-16', today)).toBe('d0_30')
    expect(agingBucket('2026-11-15', today)).toBe('d31_60')
    expect(agingBucket('2026-10-17', today)).toBe('d31_60')
    expect(agingBucket('2026-10-16', today)).toBe('d61_90')
    expect(agingBucket('2026-09-17', today)).toBe('d61_90')
    expect(agingBucket('2026-09-16', today)).toBe('d90_plus')
    expect(agingBucket(null, today)).toBe('unknown')
    expect(overdueDays('2026-12-01', today)).toBe(15)
    expect(overdueDays(null, today)).toBeNull()
  })
})

describe('核销校验', () => {
  it('一笔款拆分核销多个订单通过', () => {
    const errors = validateAllocations({
      paymentAmountCents: 100000,
      paymentCurrency: 'USD',
      allocations: [
        { targetKind: 'order', targetId: 'o1', amountCents: 60000 },
        { targetKind: 'order', targetId: 'o2', amountCents: 40000 },
      ],
      targets: new Map([target('order', 'o1', 60000), target('order', 'o2', 50000)]),
    })
    expect(errors).toEqual([])
  })

  it('核销合计超过付款总额拒绝', () => {
    const errors = validateAllocations({
      paymentAmountCents: 50000,
      paymentCurrency: 'USD',
      allocations: [
        { targetKind: 'order', targetId: 'o1', amountCents: 30000 },
        { targetKind: 'order', targetId: 'o2', amountCents: 30000 },
      ],
      targets: new Map([target('order', 'o1', 90000), target('order', 'o2', 90000)]),
    })
    expect(errors.some((e) => e.includes('超过收付款总额'))).toBe(true)
  })

  it('单据累计核销超额拒绝（含其他付款已核销）', () => {
    const errors = validateAllocations({
      paymentAmountCents: 100000,
      paymentCurrency: 'USD',
      allocations: [{ targetKind: 'sub_contract', targetId: 's1', amountCents: 30000 }],
      targets: new Map([target('sub_contract', 's1', 100000, 80000)]),
    })
    expect(errors.some((e) => e.includes('核销超额'))).toBe(true)
  })

  it('币种不一致、重复核销、目标不存在都拒绝', () => {
    const errors = validateAllocations({
      paymentAmountCents: 100000,
      paymentCurrency: 'CNY',
      allocations: [
        { targetKind: 'order', targetId: 'o1', amountCents: 10000 },
        { targetKind: 'order', targetId: 'o1', amountCents: 10000 },
        { targetKind: 'order', targetId: 'missing', amountCents: 10000 },
      ],
      targets: new Map([target('order', 'o1', 90000, 0, 'USD')]),
    })
    expect(errors.some((e) => e.includes('币种不一致'))).toBe(true)
    expect(errors.some((e) => e.includes('重复核销'))).toBe(true)
    expect(errors.some((e) => e.includes('不存在'))).toBe(true)
  })

  it('未核销（定金挂账）允许，核销为空通过', () => {
    expect(
      validateAllocations({
        paymentAmountCents: 50000,
        paymentCurrency: 'USD',
        allocations: [],
        targets: new Map(),
      }),
    ).toEqual([])
  })
})

const item = (partial: Partial<OpenItem>): OpenItem => ({
  kind: 'order',
  id: 'x',
  code: 'ORD-X',
  title: '合成游戏',
  partyId: 'c1',
  partyName: '合成客户',
  currency: 'USD',
  totalCents: 100000,
  allocatedCents: 0,
  balanceCents: 100000,
  baseDate: '2026-11-01',
  dueDate: '2026-12-01',
  overdueDays: 15,
  bucket: 'd0_30',
  status: 'shipped',
  basis: '订单总金额全额',
  warnings: [],
  ...partial,
})

describe('应收应付汇总口径', () => {
  it('按往来单位+币种汇总，账龄只算未结余额，逾期单独累计', () => {
    const rows = summarizeByParty([
      item({ id: 'o1', totalCents: 100000, allocatedCents: 40000, balanceCents: 60000 }),
      item({
        id: 'o2', totalCents: 50000, allocatedCents: 50000, balanceCents: 0,
        bucket: 'd90_plus', overdueDays: 100,
      }),
      item({
        id: 'o3', currency: 'EUR', totalCents: 20000, allocatedCents: 0,
        balanceCents: 20000, bucket: 'not_due', overdueDays: -5,
      }),
    ])
    const usd = rows.find((r) => r.currency === 'USD')
    expect(usd?.totalCents).toBe(150000)
    expect(usd?.allocatedCents).toBe(90000)
    expect(usd?.balanceCents).toBe(60000)
    expect(usd?.overdueCents).toBe(60000)
    expect(usd?.aging.d0_30).toBe(60000)
    expect(usd?.aging.d90_plus).toBe(0) // 已结清不进账龄
    expect(usd?.openCount).toBe(1)
    const eur = rows.find((r) => r.currency === 'EUR')
    expect(eur?.overdueCents).toBe(0)
    expect(eur?.aging.not_due).toBe(20000)
  })

  it('发票对账差异：已开票未付与已付未开票分开提示，不重复计', () => {
    const d1 = invoiceDifferences({
      invoicedCents: 100000, paidToInvoicesCents: 30000, paidToSubContractsCents: 100000,
    })
    expect(d1.invoicedUnpaidCents).toBe(70000)
    expect(d1.paidUninvoicedCents).toBe(0)
    const d2 = invoiceDifferences({
      invoicedCents: 40000, paidToInvoicesCents: 0, paidToSubContractsCents: 100000,
    })
    expect(d2.invoicedUnpaidCents).toBe(40000)
    expect(d2.paidUninvoicedCents).toBe(60000)
    expect(d2.warnings).toHaveLength(2)
  })
})

describe('对账单', () => {
  it('期初+期间单据-期间收付款=期末，累计余额逐行正确', () => {
    const st = buildStatement({
      partyName: '合成客户',
      direction: 'receivable',
      currency: 'USD',
      from: '2026-12-01',
      to: '2026-12-31',
      documents: [
        { date: '2026-11-15', label: '订单 ORD-1', amountCents: 100000 },
        { date: '2026-12-05', label: '订单 ORD-2', amountCents: 50000 },
        { date: '2027-01-05', label: '订单 ORD-3', amountCents: 99900 },
      ],
      payments: [
        { date: '2026-11-20', label: '收款 TT', amountCents: 40000 },
        { date: '2026-12-10', label: '收款 TT', amountCents: 30000 },
      ],
      differences: ['有 100.00 未核销'],
    })
    expect(st.openingCents).toBe(60000)
    expect(st.documentTotalCents).toBe(50000)
    expect(st.paymentTotalCents).toBe(30000)
    expect(st.closingCents).toBe(80000)
    expect(st.lines.map((l) => l.runningBalanceCents)).toEqual([110000, 80000])
    expect(st.differences).toHaveLength(1)
  })

  it('Excel 导出含四表与对账单期末', () => {
    const xml = buildArApExcelXml({
      receivableItems: [item({})],
      payableItems: [item({ kind: 'sub_contract', partyName: '合成供应商' })],
      receivableBasisNote: '订单总金额全额口径',
    })
    for (const name of ['应收明细', '应收汇总', '应付明细', '应付汇总']) {
      expect(xml).toContain(name)
    }
    const stXml = buildStatementExcelXml(
      buildStatement({
        partyName: '合成客户', direction: 'receivable', currency: 'USD',
        from: '2026-12-01', to: '2026-12-31',
        documents: [{ date: '2026-12-05', label: '订单 ORD-2', amountCents: 50000 }],
        payments: [],
      }),
    )
    expect(stXml).toContain('期末余额')
    expect(stXml).toContain('500')
  })
})

describe('权限隔离（静态核查）', () => {
  const root = join(__dirname, '..')
  const read = (p: string) => readFileSync(join(root, p), 'utf8')

  it('应收应付 API 与页面全部仅管理员，导航 adminOnly', () => {
    for (const p of [
      'src/app/api/finance/payments/route.ts',
      'src/app/api/finance/payments/[id]/route.ts',
      'src/app/api/finance/terms/route.ts',
      'src/app/api/finance/export/route.ts',
      'src/app/api/finance/statement-export/route.ts',
      'src/app/(dashboard)/finance/page.tsx',
      'src/app/(dashboard)/finance/statement/page.tsx',
    ]) {
      expect(read(p), p).toContain('getAdminUser')
    }
    const sidebar = read('src/components/layout/app-sidebar.tsx')
    expect(sidebar).toContain("href: '/finance'")
    expect(sidebar).toMatch(/\/finance'[^}]*adminOnly: true/)
  })

  it('迁移 0031 约束：方向与往来单位绑定、核销单目标、金额为正', () => {
    const sql = read('db/migrations/0031_ar_ap_payments.sql')
    expect(sql).toContain('payments_party_check')
    expect(sql).toContain('payment_allocations_target_check')
    expect(sql).toContain('amount_cents     bigint NOT NULL CHECK (amount_cents > 0)')
    expect(sql).toContain('payment_terms_days')
  })
})
