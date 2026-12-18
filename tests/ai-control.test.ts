import { describe, expect, it } from 'vitest'

import {
  AI_ACTION_REGISTRY,
  aiActionPermissionDenial,
  aiCoverage,
  extractGameHint,
  findAiAction,
  isCoverageQuestion,
  isDielineGenerateIntent,
  isOrderModificationIntent,
  matchOrderComponent,
  parseDielineRequest,
  parseOrderModification,
  parsePageContext,
  parseTargetDate,
} from '@/lib/ai-control'
import { AiActionProposalSchema } from '@/lib/ai-actions'

// 2026-12-18 是周五
const TODAY = '2026-12-18'

describe('页面上下文解析', () => {
  it('订单详情带订单 id，列表带筛选标签', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000'
    const detail = parsePageContext(`/orders/${id}`)
    expect(detail.kind).toBe('order_detail')
    expect(detail.orderId).toBe(id)
    const list = parsePageContext('/orders', { deliveryOverdue: '1', keyword: '示例' })
    expect(list.kind).toBe('order_list')
    expect(list.filterLabels).toContain('出货逾期')
    expect(parsePageContext('/tools/box-3d').kind).toBe('dieline_tool')
    expect(parsePageContext('/incoming-invoices').kind).toBe('incoming_invoice')
    expect(parsePageContext('/').kind).toBe('dashboard')
    // 非 uuid 段不冒充订单 id
    expect(parsePageContext('/orders/new').kind).toBe('order_new')
    expect(parsePageContext('/orders/abc').orderId).toBeNull()
  })
})

describe('动作注册表与权限分级', () => {
  it('覆盖清单已接通/不经 AI 执行诚实标注', () => {
    const groups = aiCoverage()
    const order = groups.find((g) => g.module === '订单')!
    expect(order.connected.map((a) => a.id)).toContain('order.update')
    expect(order.connected.map((a) => a.id)).toContain('order.copy')
    const invoice = groups.find((g) => g.module === '发票')!
    expect(invoice.connected.map((a) => a.id)).toContain('invoice.confirm')
    expect(AI_ACTION_REGISTRY.every((a) => a.examples.length > 0)).toBe(true)
  })

  it('staff 不能绕过 admin 动作，写动作必须差异/管理员确认', () => {
    const payment = findAiAction('payment.record')!
    expect(aiActionPermissionDenial(payment, false)).toContain('仅管理员')
    expect(aiActionPermissionDenial(payment, true)).toBeNull()
    for (const a of AI_ACTION_REGISTRY) {
      if (!a.connected) {
        // 不经 AI 执行的动作必须写明原因
        expect(a.pendingReason).toBeTruthy()
        continue
      }
      if (a.kind === 'update' || a.kind === 'create' || a.kind === 'delete') {
        expect(a.confirmTier).not.toBe('direct')
      }
      if (a.permission === 'admin' && a.kind !== 'query' && a.kind !== 'export') {
        expect(a.confirmTier).toBe('admin_confirm')
      }
    }
    expect(isCoverageQuestion('你能做什么')).toBe(true)
  })
})

describe('相对日期解析（Asia/Shanghai 的 today）', () => {
  it('下周五/月底/明天/X月X日', () => {
    expect(parseTargetDate('把预计出货改到下周五', TODAY)).toBe('2026-12-25')
    expect(parseTargetDate('改到月底', TODAY)).toBe('2026-12-31')
    expect(parseTargetDate('改到下个月底', TODAY)).toBe('2027-01-31')
    expect(parseTargetDate('明天出货', TODAY)).toBe('2026-12-19')
    expect(parseTargetDate('改到1月5日', TODAY)).toBe('2027-01-05')
    expect(parseTargetDate('改到2026-12-30', TODAY)).toBe('2026-12-30')
    expect(parseTargetDate('改到2026-02-30', TODAY)).toBeNull()
    expect(parseTargetDate('随便哪天', TODAY)).toBeNull()
  })
})

describe('订单修改解析', () => {
  it('出货日/套数/标题/备注/部件规格', () => {
    expect(isOrderModificationIntent('把预计出货改到下周五')).toBe(true)
    expect(parseOrderModification('把预计出货改到下周五', TODAY)).toEqual({
      expectedShipDate: '2026-12-25',
    })
    expect(parseOrderModification('套数改成 3500', TODAY)).toEqual({ totalSets: 3500 })
    expect(parseOrderModification('标题改成星港拓荒者二版', TODAY)?.title).toBe('星港拓荒者二版')
    expect(parseOrderModification('卡牌改成 63×88', TODAY)?.componentSpec).toEqual({
      componentType: 'card',
      sizeMm: '63 x 88',
    })
    expect(parseOrderModification('盒子尺寸改成 66×91×22.5', TODAY)?.componentSpec).toEqual({
      componentType: 'box',
      sizeMm: '66x91x22.5',
    })
    expect(parseOrderModification('今天天气怎么样', TODAY)).toBeNull()
    // 状态推进不误判为订单字段修改
    expect(isOrderModificationIntent('把第一单推进到生产中')).toBe(false)
  })
})

describe('刀线生成解析', () => {
  it('63×88 默认卡牌，默认值标注', () => {
    expect(isDielineGenerateIntent('生成一个 63×88 的刀线')).toBe(true)
    const r = parseDielineRequest('生成一个 63×88 的刀线')
    expect(r?.kind).toBe('card')
    if (r?.kind === 'card') {
      expect(r.params).toEqual({ widthMm: 63, heightMm: 88, radiusMm: 3, bleedMm: 3, safeMm: 3 })
      expect(r.defaultsUsed.join('')).toContain('圆角默认 R3')
    }
    const r2 = parseDielineRequest('生成 57×87 卡牌刀线，圆角 R2，出血 2mm')
    if (r2?.kind === 'card') {
      expect(r2.params.radiusMm).toBe(2)
      expect(r2.params.bleedMm).toBe(2)
    } else throw new Error('应为卡牌')
  })

  it('三维盒型与类型不明追问', () => {
    const box = parseDielineRequest('生成 66×91×22.5 反插卡牌盒刀线')
    expect(box?.kind).toBe('tuck_end')
    if (box?.kind === 'tuck_end') {
      expect(box.params.tuckStyle).toBe('reverse')
      expect(box.params.lengthMm).toBe(66)
    }
    const straight = parseDielineRequest('生成 66×91×22.5 顺插盒刀线')
    if (straight?.kind === 'tuck_end') expect(straight.params.tuckStyle).toBe('straight')
    expect(parseDielineRequest('生成 66×91×22.5 的刀线')?.kind).toBe('clarify')
    expect(parseDielineRequest('生成一个刀线')?.kind).toBe('clarify')
    expect(parseDielineRequest('63x88有刀模吗')).toBeNull()
  })
})

describe('保存刀线到部件匹配（按游戏/部件分离，不猜）', () => {
  const items = [
    { id: 'c1', type: 'card', alias: '主牌', productName: '游戏A' },
    { id: 'b1', type: 'box', alias: '盒子', productName: '游戏A' },
    { id: 'c2', type: 'card', alias: '主牌', productName: '游戏B' },
  ]
  it('唯一匹配 / 游戏名消歧 / 多部件拒绝', () => {
    expect(matchOrderComponent(items, 'tuck_end')).toEqual({ ok: true, item: items[1] })
    const ambiguous = matchOrderComponent(items, 'card')
    expect(ambiguous.ok).toBe(false)
    const named = matchOrderComponent(items, 'card', '游戏B')
    expect(named.ok && named.item.id).toBe('c2')
    expect(matchOrderComponent([], 'card').ok).toBe(false)
    expect(extractGameHint('给游戏A盒子生成刀线')).toBe('游戏A')
  })
})

describe('新确认卡提案 schema', () => {
  it('update_order / save_dieline_to_order 合法与非法参数', () => {
    const ok = AiActionProposalSchema.safeParse({
      type: 'update_order',
      title: '修改订单',
      summary: '改出货日',
      diff: [{ label: '预计出货', before: '2026-12-25', after: '2026-12-26' }],
      adminOnly: false,
      missing: [],
      payload: {
        orderId: '123e4567-e89b-12d3-a456-426614174000',
        orderCode: 'BG-1',
        orderTitle: '示例',
        originalText: '把预计出货改到下周五',
        changes: { expectedShipDate: '2026-12-26' },
        expectedBefore: {
          expectedShipDate: '2026-12-25',
          totalSets: 3000,
          title: '示例',
          notes: null,
          poNumber: null,
          status: 'in_production',
        },
      },
    })
    expect(ok.success).toBe(true)
    const bad = AiActionProposalSchema.safeParse({
      type: 'update_order',
      title: 'x',
      summary: 'x',
      diff: [],
      adminOnly: false,
      missing: [],
      payload: { orderId: 'not-uuid' },
    })
    expect(bad.success).toBe(false)
  })
})
