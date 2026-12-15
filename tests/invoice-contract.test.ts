import { describe, expect, it } from 'vitest'

import { normalizeContractJson, renderContractHtml } from '@/lib/invoice-contract'

const LINES = [
  { itemName: '桌游卡牌', unit: '盒', quantity: 2, unitPrice: 100 },
  { itemName: '骰子', unit: null, quantity: 3, unitPrice: 10.005 },
]

function normalize(client: Record<string, unknown> | null) {
  return normalizeContractJson({
    client,
    buyerName: '真实需方',
    supplierName: '真实供方',
    supplierCode: 'SUP001',
    signedAtFallback: '2026-12-15',
    lines: LINES,
    total: 230.02,
    confirmedAt: '2026-12-15T08:00:00.000Z',
    confirmedBy: 'admin-user',
    defaultClauses: false,
  })
}

describe('normalizeContractJson（客户端伪造字段不生效）', () => {
  it('忽略伪造的 totalAmount / 行金额 / 数量 / 单价，按发票行重算', () => {
    const out = normalize({
      totalAmount: 999999,
      lines: [
        { spec: '规格A', productName: '品名A', quantity: 999, unitPriceIncTax: 999, lineTotal: 999999 },
        { spec: '规格B', productName: '品名B', quantity: 999, unitPriceIncTax: 999, lineTotal: 999999 },
      ],
    })
    expect(out.totalAmount).toBe(230.02)
    const lines = out.lines as Array<Record<string, unknown>>
    expect(lines[0]).toMatchObject({ quantity: 2, unitPriceIncTax: 100, lineTotal: 200 })
    expect(lines[1].quantity).toBe(3)
    expect(lines[1].unitPriceIncTax).toBe(10.005)
    expect(lines[1].lineTotal).toBe(30.02) // round2(3 * 10.005)
    // 描述性字段保留客户端输入
    expect(lines[0].spec).toBe('规格A')
    expect(lines[0].productName).toBe('品名A')
    expect(lines[1].unit).toBe('件') // unit 为空时兜底
  })

  it('忽略伪造的供需方与标题，以服务端数据为准', () => {
    const out = normalize({
      title: '伪造标题',
      demandSide: { name: '伪造需方' },
      supplySide: { name: '伪造供方', code: 'FAKE' },
    })
    expect(out.title).toBe('出口产品供需合同')
    expect(out.demandSide).toEqual({ name: '真实需方' })
    expect(out.supplySide).toEqual({ name: '真实供方', code: 'SUP001' })
  })

  it('confirmedAt / confirmedBy 用服务端传入值，不用客户端伪造值', () => {
    const out = normalize({ confirmedAt: '2000-01-01T00:00:00.000Z', confirmedBy: 'attacker' })
    expect(out.confirmedAt).toBe('2026-12-15T08:00:00.000Z')
    expect(out.confirmedBy).toBe('admin-user')
  })

  it('客户端传 contractHtml 不会进入规范化结果', () => {
    const out = normalize({ contractHtml: '<script>alert(1)</script>' })
    expect(out).not.toHaveProperty('contractHtml')
    expect(JSON.stringify(out)).not.toContain('<script>')
  })

  it('无客户端合同（null）时用发票数据生成，签订时间用兜底值', () => {
    const out = normalize(null)
    expect(out.contractNo).toBe('')
    expect(out.signedAt).toBe('2026-12-15')
    const lines = out.lines as Array<Record<string, unknown>>
    expect(lines[0].spec).toBe('桌游卡牌')
    expect(out.totalAmount).toBe(230.02)
  })

  it('条款只保留字符串并截断超长内容', () => {
    const out = normalize({ clauses: ['正常条款', 123, null, 'x'.repeat(2000)] })
    const clauses = out.clauses as string[]
    expect(clauses).toHaveLength(2)
    expect(clauses[0]).toBe('正常条款')
    expect(clauses[1]).toHaveLength(1000)
  })
})

describe('renderContractHtml（特殊字符转义，防存储型 XSS）', () => {
  it('品名/规格/条款/供需方中的脚本与 HTML 被转义，不原样出现', () => {
    const contract = normalize({
      contractNo: '"><script>alert(1)</script>',
      lines: [
        { spec: '<script>alert(1)</script>', productName: '<img src=x onerror=alert(1)>' },
        { spec: 'a & b', productName: '"quoted"' },
      ],
      clauses: ['<script>alert(2)</script>'],
    })
    const html = renderContractHtml(contract)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('onerror=alert(1)>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('a &amp; b')
    expect(html).toContain('&quot;quoted&quot;')
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
  })

  it('总金额按规范化后的 totalAmount 渲染为两位小数', () => {
    const html = renderContractHtml(normalize({ totalAmount: 999999 }))
    expect(html).toContain('230.02')
    expect(html).not.toContain('999999')
  })
})
