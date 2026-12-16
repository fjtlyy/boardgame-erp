import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  buildTaxRebateExcelXml,
  estimateRebateCents,
  exportCnyCents,
  isTransitionAllowed,
  matchHsRate,
  rebateUrgency,
  summarizeByMonth,
  validateRebateRecord,
  type RebateRecordInput,
} from '@/lib/tax-rebate'

const base = (over: Partial<RebateRecordInput> = {}): RebateRecordInput => ({
  status: 'pending',
  exportDate: '2026-11-01',
  declaredOn: null,
  reviewedOn: null,
  receivedOn: null,
  receivedAmountCents: null,
  agentFeeCents: 0,
  exportAmountCents: 1_000_000,
  rebateRate: 0.13,
  note: null,
  ...over,
})
const TODAY = '2026-12-16'

describe('应退估算口径', () => {
  it('估算 = min(可抵扣税额, 出口折人民币 × 退税率)', () => {
    // 出口 USD 10,000 × 7.2 = ¥72,000，×13% = ¥9,360
    expect(exportCnyCents(1_000_000, 7.2)).toBe(7_200_000)
    // 可抵扣 ¥8,000 < ¥9,360 → 取可抵扣
    expect(
      estimateRebateCents({ deductibleTaxCents: 800_000, exportCnyCents: 7_200_000, rebateRate: 0.13 }),
    ).toBe(800_000)
    // 可抵扣 ¥12,000 > ¥9,360 → 取退税率口径
    expect(
      estimateRebateCents({ deductibleTaxCents: 1_200_000, exportCnyCents: 7_200_000, rebateRate: 0.13 }),
    ).toBe(936_000)
  })

  it('缺专票/汇率/退税率时估算为空，不用 0 冒充；退税率明确为 0 时估算为 0', () => {
    expect(
      estimateRebateCents({ deductibleTaxCents: 0, exportCnyCents: 7_200_000, rebateRate: 0.13 }),
    ).toBeNull()
    expect(
      estimateRebateCents({ deductibleTaxCents: -50_000, exportCnyCents: 7_200_000, rebateRate: 0.13 }),
    ).toBeNull()
    expect(
      estimateRebateCents({ deductibleTaxCents: 800_000, exportCnyCents: null, rebateRate: 0.13 }),
    ).toBeNull()
    expect(
      estimateRebateCents({ deductibleTaxCents: 800_000, exportCnyCents: 7_200_000, rebateRate: null }),
    ).toBeNull()
    expect(
      estimateRebateCents({ deductibleTaxCents: 800_000, exportCnyCents: 7_200_000, rebateRate: 0 }),
    ).toBe(0)
    expect(exportCnyCents(1_000_000, null)).toBeNull()
    expect(exportCnyCents(null, 7.2)).toBeNull()
    expect(exportCnyCents(500_000, 1)).toBe(500_000)
  })

  it('HS 税率最长前缀匹配', () => {
    const rates = [
      { hsCode: '9504', rebateRate: 0.13 },
      { hsCode: '950490', rebateRate: 0.09 },
      { hsCode: '4901', rebateRate: 0.09 },
    ]
    expect(matchHsRate('9504901000', rates)?.rebateRate).toBe(0.09)
    expect(matchHsRate('9504300000', rates)?.rebateRate).toBe(0.13)
    expect(matchHsRate('123456', rates)).toBeNull()
    expect(matchHsRate(null, rates)).toBeNull()
  })
})

describe('状态流转校验', () => {
  it('逐级流转允许，跳级拒绝，已到账为终态', () => {
    expect(isTransitionAllowed('pending', 'declared')).toBe(true)
    expect(isTransitionAllowed('declared', 'reviewed')).toBe(true)
    expect(isTransitionAllowed('reviewed', 'received')).toBe(true)
    expect(isTransitionAllowed('declared', 'pending')).toBe(true)
    expect(isTransitionAllowed('pending', 'reviewed')).toBe(false)
    expect(isTransitionAllowed('pending', 'received')).toBe(false)
    expect(isTransitionAllowed('declared', 'received')).toBe(false)
    expect(isTransitionAllowed('pending', 'exception')).toBe(true)
    expect(isTransitionAllowed('reviewed', 'exception')).toBe(true)
    expect(isTransitionAllowed('received', 'exception')).toBe(false)
    expect(isTransitionAllowed('received', 'reviewed')).toBe(true)
    expect(isTransitionAllowed('exception', 'declared')).toBe(true)
    expect(isTransitionAllowed('exception', 'received')).toBe(false)
  })

  it('新建只能待申报/异常起步', () => {
    expect(validateRebateRecord(base(), null, TODAY)).toEqual([])
    const errs = validateRebateRecord(
      base({ status: 'received', declaredOn: '2026-11-10', reviewedOn: '2026-11-20', receivedOn: '2026-12-01', receivedAmountCents: 900_000 }),
      null,
      TODAY,
    )
    expect(errs.some((e) => e.includes('新建'))).toBe(true)
  })

  it('各状态日期/金额勾稽：乱填与缺填都拒绝', () => {
    // 待申报乱填申报日期
    expect(
      validateRebateRecord(base({ declaredOn: '2026-11-10' }), 'pending', TODAY).length,
    ).toBeGreaterThan(0)
    // 已申报缺申报日期
    expect(
      validateRebateRecord(base({ status: 'declared' }), 'pending', TODAY).some((e) =>
        e.includes('申报日期'),
      ),
    ).toBe(true)
    // 已申报乱填到账金额
    expect(
      validateRebateRecord(
        base({ status: 'declared', declaredOn: '2026-11-10', receivedAmountCents: 100 }),
        'pending',
        TODAY,
      ).length,
    ).toBeGreaterThan(0)
    // 已到账缺金额/日期
    const receivedErrs = validateRebateRecord(
      base({ status: 'received', declaredOn: '2026-11-10', reviewedOn: '2026-11-20' }),
      'reviewed',
      TODAY,
    )
    expect(receivedErrs.some((e) => e.includes('到账日期'))).toBe(true)
    expect(receivedErrs.some((e) => e.includes('到账金额'))).toBe(true)
    // 完整到账通过
    expect(
      validateRebateRecord(
        base({
          status: 'received', declaredOn: '2026-11-10', reviewedOn: '2026-11-20',
          receivedOn: '2026-12-01', receivedAmountCents: 900_000, agentFeeCents: 10_000,
        }),
        'reviewed',
        TODAY,
      ),
    ).toEqual([])
  })

  it('异常须备注；日期顺序与未来日期校验', () => {
    expect(
      validateRebateRecord(base({ status: 'exception' }), 'declared', TODAY).some((e) =>
        e.includes('备注'),
      ),
    ).toBe(true)
    expect(
      validateRebateRecord(
        base({ status: 'exception', note: '单证信息不符，待代理确认', declaredOn: '2026-11-10' }),
        'declared',
        TODAY,
      ),
    ).toEqual([])
    // 申报早于出口
    expect(
      validateRebateRecord(
        base({ status: 'declared', declaredOn: '2026-10-01' }),
        'pending',
        TODAY,
      ).some((e) => e.includes('不能早于')),
    ).toBe(true)
    // 申报日期在未来
    expect(
      validateRebateRecord(
        base({ status: 'declared', declaredOn: '2027-01-01' }),
        'pending',
        TODAY,
      ).some((e) => e.includes('不能晚于今天')),
    ).toBe(true)
    // 跳级保存拒绝
    expect(
      validateRebateRecord(
        base({ status: 'reviewed', declaredOn: '2026-11-10', reviewedOn: '2026-11-20' }),
        'pending',
        TODAY,
      ).some((e) => e.includes('逐级')),
    ).toBe(true)
  })
})

describe('待申报逾期分级', () => {
  const urg = (exportDate: string | null, status: 'pending' | 'declared' = 'pending') =>
    rebateUrgency({ status, exportDate, today: TODAY, warnDays: 30, overdueDays: 90 })

  it('阈值边界：30 天内不提醒，31–90 标黄，91+ 标红', () => {
    expect(urg('2026-11-16').level).toBe('none') // 30 天
    expect(urg('2026-11-15').level).toBe('warn') // 31 天
    expect(urg('2026-09-17').level).toBe('warn') // 90 天
    expect(urg('2026-09-16').level).toBe('overdue') // 91 天
    expect(urg('2026-09-16').days).toBe(91)
  })

  it('非待申报/缺出口日期不提醒', () => {
    expect(urg('2026-01-01', 'declared').level).toBe('none')
    expect(urg(null).level).toBe('none')
    expect(urg(null).days).toBeNull()
  })
})

describe('月份汇总', () => {
  it('应退/已申报/已到账/未退口径', () => {
    const months = summarizeByMonth([
      { status: 'pending', exportDate: '2026-11-05', estimatedRebateCents: 100_000, receivedAmountCents: null, agentFeeCents: 1_000 },
      { status: 'declared', exportDate: '2026-11-20', estimatedRebateCents: 200_000, receivedAmountCents: null, agentFeeCents: 2_000 },
      { status: 'received', exportDate: '2026-11-25', estimatedRebateCents: 300_000, receivedAmountCents: 290_000, agentFeeCents: 3_000 },
      { status: 'pending', exportDate: '2026-12-01', estimatedRebateCents: null, receivedAmountCents: null, agentFeeCents: 0 },
      { status: 'exception', exportDate: null, estimatedRebateCents: 50_000, receivedAmountCents: null, agentFeeCents: 0 },
    ])
    expect(months.map((m) => m.month)).toEqual(['2026-12', '2026-11', '未知月份'])
    const nov = months.find((m) => m.month === '2026-11')!
    expect(nov.estimatedCents).toBe(600_000)
    expect(nov.declaredCents).toBe(500_000) // declared + received 的估算
    expect(nov.receivedCents).toBe(290_000)
    expect(nov.outstandingCents).toBe(310_000)
    expect(nov.agentFeeCents).toBe(6_000)
    expect(nov.pendingCount).toBe(1)
    const dec = months.find((m) => m.month === '2026-12')!
    expect(dec.estimatedCount).toBe(0)
    expect(dec.estimatedCents).toBe(0)
  })
})

describe('Excel 导出', () => {
  it('明细+月份汇总两表，含公式口径与以税务机关核定为准', () => {
    const xml = buildTaxRebateExcelXml({
      filterNote: '全部状态，共 1 条',
      rows: [
        {
          customsNo: 'SYNTH-CUSTOMS-001', contractNo: 'SYNTH-CONTRACT-1',
          orderCode: 'ORD-SYNTH-1', orderTitle: 'Synthetic Game', customerName: 'Synthetic Customer',
          shipmentCode: 'SHP-SYNTH-1', exportDate: '2026-11-01', currency: 'USD',
          exportAmountCents: 1_000_000, rateToCny: 7.2, exportCnyCents: 7_200_000,
          hsCode: '9504901000', rebateRate: 0.13, rebateRateSource: 'HS 维护表（9504）',
          deductibleTaxCents: 800_000, estimatedRebateCents: 800_000, status: 'declared',
          declaredOn: '2026-11-10', reviewedOn: null, receivedOn: null,
          receivedAmountCents: null, agentFeeCents: 5_000,
          invoiceNumbers: ['SYNTH-INV-001'], urgency: 'none', daysSinceExport: 45, note: null,
        },
      ],
    })
    expect(xml).toContain('退税明细')
    expect(xml).toContain('月份汇总')
    expect(xml).toContain('以税务机关核定为准')
    expect(xml).toContain('min(关联专票可抵扣税额合计')
    expect(xml).toContain('SYNTH-CUSTOMS-001')
    expect(xml).toContain('已申报')
    expect(xml).toContain('2026-11')
  })
})

describe('权限与迁移（源码断言）', () => {
  const root = join(__dirname, '..')
  const read = (p: string) => readFileSync(join(root, p), 'utf8')

  it('退税 API/页面/导航/首页提醒全部仅管理员', () => {
    for (const p of [
      'src/app/api/tax-rebates/route.ts',
      'src/app/api/tax-rebates/[id]/route.ts',
      'src/app/api/tax-rebates/settings/route.ts',
      'src/app/api/tax-rebates/export/route.ts',
      'src/app/(dashboard)/tax-rebates/page.tsx',
    ]) {
      expect(read(p), p).toContain('getAdminUser')
    }
    const sidebar = read('src/components/layout/app-sidebar.tsx')
    expect(sidebar).toContain("href: '/tax-rebates'")
    expect(sidebar).toMatch(/tax-rebates[^\n]*adminOnly: true/)
    const home = read('src/app/(dashboard)/page.tsx')
    expect(home).toContain('loadTaxRebateAlerts')
    expect(home).toMatch(/if \(data\.isAdmin\) \{\s*try \{\s*taxRebateAlerts/)
    const customs = read('src/app/(dashboard)/shipments/[id]/customs/page.tsx')
    expect(customs).toMatch(/user\?\.role === 'admin'[\s\S]*退税跟踪/)
  })

  it('迁移 0033 含设置/HS 税率/记录/专票关联/审计与状态勾稽约束', () => {
    const migration = read('db/migrations/0033_tax_rebate_tracking.sql')
    for (const token of [
      'tax_rebate_settings',
      'tax_rebate_rates',
      'tax_rebate_records',
      'tax_rebate_invoice_links',
      'tax_rebate_audit',
      'tax_rebate_status_fields_check',
      'uq_tax_rebate_records_declaration',
      'uq_tax_rebate_records_customs_no',
      'numeric(6, 4)',
      'payment_id',
    ]) {
      expect(migration, token).toContain(token)
    }
    const server = read('src/server/tax-rebate.ts')
    // 专票防重复抵扣与服务端重算
    expect(server).toContain('防重复抵扣')
    expect(server).toContain('estimateRebateCents')
    expect(server).toContain("invoice_kind !== 'special'")
  })
})
