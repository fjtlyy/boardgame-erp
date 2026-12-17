import { describe, expect, it } from 'vitest'

import {
  AiActionProposalSchema,
  computeShipmentItemsForSets,
  formatMoneyCents,
  parseOrderReference,
  parsePaymentParams,
  parseQuoteEstimateParams,
  parseShipmentParams,
  parseSseChunk,
  parseTargetOrderStatus,
  type LastOrderRef,
} from '@/lib/ai-actions'

const LAST_ORDERS: LastOrderRef[] = [
  { id: '11111111-1111-4111-8111-111111111111', code: 'BG-2026-001', title: '星际卡牌', customerName: 'ABC Games' },
  { id: '22222222-2222-4222-8222-222222222222', code: 'BG-2026-002', title: '暗黑地牢', customerName: 'XYZ Studio' },
]

describe('订单引用与指代消解', () => {
  it('优先识别显式订单号，其次解析中文/数字序号与「这单」', () => {
    expect(parseOrderReference('查 BG-2026-009 详情', LAST_ORDERS)).toEqual({
      kind: 'code',
      code: 'BG-2026-009',
    })
    expect(parseOrderReference('把第二单推进到生产中', LAST_ORDERS)).toMatchObject({
      kind: 'id',
      orderId: LAST_ORDERS[1].id,
      code: 'BG-2026-002',
    })
    expect(parseOrderReference('第1单发货情况', LAST_ORDERS)).toMatchObject({
      kind: 'id',
      orderId: LAST_ORDERS[0].id,
    })
    expect(parseOrderReference('把这单标记为已入库', LAST_ORDERS)).toMatchObject({
      kind: 'id',
      orderId: LAST_ORDERS[0].id,
    })
    expect(parseOrderReference('查一下未发货订单', [])).toBeNull()
  })

  it('目标状态口语映射', () => {
    expect(parseTargetOrderStatus('把这单改成生产中')).toBe('in_production')
    expect(parseTargetOrderStatus('推进到质检通过')).toBe('qc_passed_awaiting_stock_in')
    expect(parseTargetOrderStatus('标记为已入库')).toBe('stocked_awaiting_shipment')
    expect(parseTargetOrderStatus('随便说说')).toBeNull()
  })
})

describe('分批发货与配件折算', () => {
  it('提取套数、承运商、运单号与日期', () => {
    const p = parseShipmentParams('给 BG-2026-001 发 500 套，走海运，运单号 COSCO12345', '2026-12-17')
    expect(p).toEqual({
      sets: 500,
      carrier: '海运',
      trackingNo: 'COSCO12345',
      shipDate: '2026-12-17',
    })
  })

  it('按 BOM 比例折算本次发 N 套配件数量并受未发余量封顶', () => {
    const allocs = [
      { componentId: 'c1', alias: '卡牌', bomQuantity: 1000, unshippedQuantity: 600 },
      { componentId: 'c2', alias: '盒子', bomQuantity: 1000, unshippedQuantity: 1000 },
    ]
    const items = computeShipmentItemsForSets(allocs, 1000, 500)
    expect(items).toEqual([
      { componentId: 'c1', alias: '卡牌', quantity: 500 },
      { componentId: 'c2', alias: '盒子', quantity: 500 },
    ])
    const capped = computeShipmentItemsForSets(allocs, 1000, 800)
    expect(capped[0].quantity).toBe(600)
    expect(capped[1].quantity).toBe(800)
  })
})

describe('收付款与快速估价解析', () => {
  it('解析收款币种、万元金额、昨天与付款方式', () => {
    const p = parsePaymentParams('昨天收到 ABC Games 美金 5,000 美元 电汇', '2026-12-17')
    expect(p.direction).toBe('in')
    expect(p.currency).toBe('USD')
    expect(p.amountCents).toBe(500_000)
    expect(p.paidOn).toBe('2026-12-16')
    expect(p.method).toBe('电汇(T/T)')
    expect(p.partyHint).toContain('ABC Games')

    const wan = parsePaymentParams('付给华兴印刷 1.5 万人民币 微信', '2026-12-17')
    expect(wan.direction).toBe('out')
    expect(wan.currency).toBe('CNY')
    expect(wan.amountCents).toBe(1_500_000)
    expect(wan.method).toBe('微信')
  })

  it('解析快速估价参数并格式化金额', () => {
    const q = parseQuoteEstimateParams('暗黑地牢 2000 套美金估价，毛利 35%')
    expect(q.gameName).toBe('暗黑地牢')
    expect(q.sets).toBe(2000)
    expect(q.quoteCurrency).toBe('USD')
    expect(q.targetMargin).toBe(0.35)
    expect(formatMoneyCents(12345, 'usd')).toBe('USD 123.45')
  })
})

describe('ActionProposal Schema 与 SSE 帧解析', () => {
  it('校验 advance_order_status 提案结构', () => {
    const ok = AiActionProposalSchema.safeParse({
      type: 'advance_order_status',
      title: '推进订单状态 · BG-2026-001',
      summary: '推进至生产中',
      diff: [{ label: '订单状态', before: '已确认', after: '生产中' }],
      adminOnly: false,
      missing: [],
      payload: {
        orderId: LAST_ORDERS[0].id,
        orderCode: 'BG-2026-001',
        orderTitle: '星际卡牌',
        fromStatus: 'confirmed',
        nextStatus: 'in_production',
      },
    })
    expect(ok.success).toBe(true)
  })

  it('parseSseChunk 正确处理分片跨帧与多事件', () => {
    const first = parseSseChunk('event: stage\ndata: {"label":"正在理解"}\n\nevent: do')
    expect(first.events).toEqual([{ event: 'stage', data: '{"label":"正在理解"}' }])
    const second = parseSseChunk(`${first.rest}ne\ndata: {"ok":true}\n\n`)
    expect(second.events).toEqual([{ event: 'done', data: '{"ok":true}' }])
    expect(second.rest).toBe('')
  })
})
