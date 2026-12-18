import { describe, expect, it } from 'vitest'

import {
  aiActionPermissionDenial,
  aiCoverage,
  findAiAction,
  isCopyOrderIntent,
  isInvoiceCommandIntent,
  isQuoteConvertIntent,
  isShipmentBatchIntent,
  isSubcontractIntent,
  isTaxRebateUpdateIntent,
  parseInvoiceCommand,
  parseQuoteHint,
  parseShipmentUpdateCommand,
  parseSubcontractCommand,
  parseTaxRebateCommand,
  pickCandidate,
} from '@/lib/ai-control'
import { AiActionProposalSchema } from '@/lib/ai-actions'

// 2026-12-18 是周五
const TODAY = '2026-12-18'
const UUID = '123e4567-e89b-12d3-a456-426614174000'
const UUID2 = '223e4567-e89b-12d3-a456-426614174000'

describe('第二批覆盖清单', () => {
  it('拆单/发货/发票/复制/退税/报价已接通，第三批亦已接通', () => {
    const groups = aiCoverage()
    const connectedIds = groups.flatMap((g) => g.connected.map((a) => a.id))
    const pendingIds = groups.flatMap((g) => g.pending.map((a) => a.id))
    for (const id of [
      'subcontract.create',
      'subcontract.update',
      'shipment.update',
      'shipment.delete',
      'shipment.query',
      'invoice.explain',
      'invoice.confirm',
      'invoice.update_match',
      'order.copy',
      'tax_rebate.update',
      'quote.convert',
    ]) {
      expect(connectedIds).toContain(id)
    }
    for (const id of ['customer.update', 'dictionary.update', 'paper_order.create', 'file.query', 'customs.generate']) {
      expect(connectedIds).toContain(id)
      expect(pendingIds).not.toContain(id)
    }
    expect(pendingIds).not.toContain('subcontract.update')
  })

  it('管理员动作 staff 被拒：删发货/发票/退税/报价', () => {
    for (const id of ['shipment.delete', 'invoice.confirm', 'invoice.update_match', 'tax_rebate.update', 'quote.convert']) {
      const action = findAiAction(id)!
      expect(action.permission).toBe('admin')
      expect(action.confirmTier).toBe('admin_confirm')
      expect(aiActionPermissionDenial(action, false)).toContain('仅管理员')
      expect(aiActionPermissionDenial(action, true)).toBeNull()
    }
    // 拆单/发货修改 staff 可用但必须差异确认
    for (const id of ['subcontract.create', 'subcontract.update', 'shipment.update', 'order.copy']) {
      const action = findAiAction(id)!
      expect(action.permission).toBe('staff')
      expect(action.confirmTier).toBe('diff_confirm')
    }
  })
})

describe('候选消歧', () => {
  it('唯一命中、部分命中、多候选追问、无候选', () => {
    const items = [{ name: '示例纸品厂' }, { name: '示例油墨厂' }, { name: '远方印刷' }]
    expect(pickCandidate(items, '远方印刷', (i) => i.name)).toEqual({ ok: true, item: items[2] })
    expect(pickCandidate(items, '纸品', (i) => i.name)).toEqual({ ok: true, item: items[0] })
    const amb = pickCandidate(items, '示例', (i) => i.name)
    expect(amb.ok).toBe(false)
    if (!amb.ok) {
      expect(amb.reason).toBe('ambiguous')
      expect(amb.candidates).toHaveLength(2)
    }
    const none = pickCandidate([], null, (i: { name: string }) => i.name)
    expect(none.ok).toBe(false)
    // 无提示多候选不猜
    expect(pickCandidate(items, null, (i) => i.name).ok).toBe(false)
    expect(pickCandidate([items[0]], null, (i) => i.name).ok).toBe(true)
  })
})

describe('拆单解析', () => {
  it('新建：部件/供应商/数量', () => {
    expect(isSubcontractIntent('把卡牌拆给示例纸品厂 3000 套')).toBe(true)
    const cmd = parseSubcontractCommand('把卡牌拆给示例纸品厂 3000 套', TODAY)
    expect(cmd.mode).toBe('create')
    expect(cmd.componentType).toBe('card')
    expect(cmd.supplierHint).toBe('示例纸品厂')
    expect(cmd.quantity).toBe(3000)
  })

  it('调整：数量与相对交付日期', () => {
    const cmd = parseSubcontractCommand('把卡牌拆单数量改成 2500，预计交付改到下周五', TODAY)
    expect(cmd.mode).toBe('update')
    expect(cmd.quantity).toBe(2500)
    expect(cmd.expectedDelivery).toBe('2026-12-25')
  })

  it('换供应商', () => {
    const cmd = parseSubcontractCommand('把盒子拆单改给远方印刷', TODAY)
    expect(cmd.mode).toBe('update')
    expect(cmd.componentType).toBe('box')
    expect(cmd.supplierHint).toBe('远方印刷')
  })
})

describe('发货批次解析', () => {
  it('改运单号/批次号', () => {
    expect(isShipmentBatchIntent('把第一批发货运单号改成 SF123456')).toBe(true)
    const cmd = parseShipmentUpdateCommand('把第一批发货运单号改成 SF123456', TODAY)
    expect(cmd.mode).toBe('update')
    expect(cmd.batchNo).toBe(1)
    expect(cmd.trackingNo).toBe('SF123456')
  })

  it('改日期、删除、查进度', () => {
    expect(parseShipmentUpdateCommand('上一批发货日期改到明天', TODAY).shipDate).toBe('2026-12-19')
    expect(parseShipmentUpdateCommand('删除第二批发货', TODAY)).toMatchObject({
      mode: 'delete',
      batchNo: 2,
    })
    expect(parseShipmentUpdateCommand('这个订单发了几批了', TODAY).mode).toBe('query')
    expect(parseShipmentUpdateCommand('把第一批数量改成 500 套', TODAY).sets).toBe(500)
  })

  it('登记发货不误判为批次修改', () => {
    expect(isShipmentBatchIntent('给第一单发 500 套，海运')).toBe(false)
  })

  it('统计问法不误判为写动作（发票计数/退税待申报走原查询）', () => {
    expect(isInvoiceCommandIntent('进项发票待确认有几张')).toBe(false)
    expect(isTaxRebateUpdateIntent('退税待申报还有多少')).toBe(false)
    expect(isTaxRebateUpdateIntent('这单退税已申报')).toBe(true)
  })
})

describe('发票解析', () => {
  it('确认、归类、改匹配、逐张说明', () => {
    expect(isInvoiceCommandIntent('确认纸张那张发票')).toBe(true)
    expect(parseInvoiceCommand('确认纸张那张发票')).toMatchObject({
      mode: 'confirm',
      hint: '纸张',
    })
    expect(parseInvoiceCommand('无抬头那张发票记到运费物流')).toMatchObject({
      mode: 'update_match',
      hint: '无抬头',
      expenseCategory: '运费物流',
    })
    expect(parseInvoiceCommand('无抬头那张记到运费')).toMatchObject({
      expenseCategory: '运费物流',
    })
    expect(parseInvoiceCommand('把纸张发票改匹配到 BG-2026-001')).toMatchObject({
      mode: 'update_match',
      targetOrderCode: 'BG-2026-001',
    })
    expect(parseInvoiceCommand('待确认发票都是什么').mode).toBe('explain')
  })
})

describe('复制订单 / 退税 / 报价解析', () => {
  it('复制意图', () => {
    expect(isCopyOrderIntent('复制这个订单再做一单')).toBe(true)
    expect(isCopyOrderIntent('查一下这个订单')).toBe(false)
  })

  it('退税申报与到账金额（万换算）', () => {
    expect(isTaxRebateUpdateIntent('这单退税已申报')).toBe(true)
    expect(parseTaxRebateCommand('这单退税已申报', TODAY).status).toBe('declared')
    const received = parseTaxRebateCommand('退税到账 1.2万', TODAY)
    expect(received.status).toBe('received')
    expect(received.receivedAmountCents).toBe(1_200_000)
    expect(parseTaxRebateCommand('退税到账 12000', TODAY).receivedAmountCents).toBe(1_200_000)
  })

  it('报价转单与指代', () => {
    expect(isQuoteConvertIntent('把最新报价转成订单')).toBe(true)
    expect(parseQuoteHint('把星港拓荒者报价转成订单')).toBe('星港拓荒者')
  })
})

describe('第二批提案 schema', () => {
  const base = { title: 't', summary: 's', diff: [], missing: [] }

  it('拆单/发货/发票/复制/退税/报价提案合法，adminOnly 口径正确', () => {
    const sub = AiActionProposalSchema.parse({
      ...base,
      type: 'create_subcontract',
      adminOnly: false,
      payload: {
        orderId: UUID,
        orderCode: 'BG-1',
        subContractId: null,
        subContractCode: null,
        supplierId: UUID2,
        supplierName: '示例纸品厂',
        amount: null,
        currency: 'USD',
        expectedDelivery: null,
        notes: null,
        items: [
          { componentId: 'c1', label: '卡牌', allocatedQuantity: 3000, unitPriceIncTax: null, notes: null },
        ],
        originalText: '把卡牌拆给示例纸品厂 3000 套',
        expectedBefore: null,
      },
    })
    expect(sub.type).toBe('create_subcontract')

    const del = AiActionProposalSchema.parse({
      ...base,
      type: 'delete_shipment',
      adminOnly: true,
      payload: {
        orderId: UUID,
        orderCode: 'BG-1',
        shipmentId: UUID2,
        shipmentCode: 'SHIP-BG-1-01',
        batchNo: 1,
        originalText: '删除第一批发货',
        expectedBefore: { status: 'planned', itemCount: 1, totalQuantity: 100 },
      },
    })
    expect(del.adminOnly).toBe(true)

    // 发票确认不允许 staff 口径（adminOnly 必须为 true）
    expect(() =>
      AiActionProposalSchema.parse({
        ...base,
        type: 'confirm_invoice',
        adminOnly: false,
        payload: null,
      }),
    ).toThrow()

    const copy = AiActionProposalSchema.parse({
      ...base,
      type: 'copy_order',
      adminOnly: false,
      payload: {
        sourceOrderId: UUID,
        sourceOrderCode: 'BG-1',
        sourceTitle: '示例游戏',
        customerName: '示例客户',
        originalText: '复制这个订单',
      },
    })
    expect(copy.type).toBe('copy_order')
  })

  it('超分配等 missing 时 payload 为 null 不可执行', () => {
    const blocked = AiActionProposalSchema.parse({
      ...base,
      type: 'update_subcontract',
      adminOnly: false,
      missing: ['累计分配超过 BOM 总量'],
      payload: null,
    })
    expect(blocked.payload).toBeNull()
    expect(blocked.missing).toHaveLength(1)
  })
})
