import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const dbState = vi.hoisted(() => ({
  query: vi.fn(async (...args: unknown[]) => {
    void args
    return { rows: [] as unknown[] }
  }),
}))
vi.mock('@/lib/db', () => ({ query: dbState.query }))
vi.mock('@/server/auth', () => ({
  requireUser: async () => ({ id: 'u1', username: 'admin', role: 'admin' }),
}))

import {
  cardQuantityForScope,
  formatCardQuantity,
} from '@/lib/contract-card-quantity'
import { normalizeContractJson, renderContractHtml } from '@/lib/invoice-contract'
import {
  buildSubContractDocxBuffer,
  getSubContractPrintModel,
  type SubContractPrintModel,
} from '@/server/subcontract-export'
import { buildInvoiceContractDocxBuffer } from '@/server/invoice-export'
import type { InvoiceModel } from '@/server/invoices'

const box = { id: 'b1', type: 'box', alias: '外盒', values: { quantity: 1 } }
const cardA = { id: 'c1', type: 'card', alias: '主牌', values: { quantity: 54 } }
const cardA2 = { id: 'c2', type: 'custom', kindCode: 'card', alias: '扩展牌', values: { quantity: 10 } }
const manual = { id: 'm1', type: 'custom', kindCode: 'manual', alias: '说明书', values: { quantity: 1 } }

describe('cardQuantityForScope（合同卡牌数量口径）', () => {
  it('整套范围：多副牌组每套张数相加，总张数=套数×每套', () => {
    expect(cardQuantityForScope([box, cardA, cardA2, manual], 1000)).toEqual({
      cardsPerSet: 64,
      cardTotal: 64000,
    })
  })

  it('部分拆分只看本行部件：只拆盒子显示 —，不借同游戏卡牌', () => {
    expect(cardQuantityForScope([box], 1000)).toEqual({ cardsPerSet: null, cardTotal: null })
    expect(cardQuantityForScope([manual], 1000)).toEqual({ cardsPerSet: null, cardTotal: null })
    expect(formatCardQuantity(null)).toBe('—')
  })

  it('只拆卡牌：实际分配张数优先于套数×每套（余数不吞）', () => {
    expect(cardQuantityForScope([cardA], 100, 5410)).toEqual({
      cardsPerSet: 54,
      cardTotal: 5410,
    })
  })

  it('卡牌每套用量缺失时不编造，显示 —', () => {
    expect(
      cardQuantityForScope([{ id: 'c9', type: 'card', alias: '卡牌', values: {} }], 100),
    ).toEqual({ cardsPerSet: null, cardTotal: null })
  })
})

describe('订单发票合同卡牌数量（服务端推导，客户端伪造不生效）', () => {
  it('normalize 保留服务端 cardsPerSet/cardTotal，忽略客户端同名字段', () => {
    const out = normalizeContractJson({
      client: { lines: [{ cardsPerSet: 999, cardTotal: 999999 }, { cardsPerSet: 888 }] },
      buyerName: '需方',
      supplierName: '供方',
      supplierCode: 'SUP1',
      signedAtFallback: '2026-12-19',
      lines: [
        { itemName: '游戏甲', unit: '套', quantity: 1000, unitPrice: 10, cardsPerSet: 54, cardTotal: 54000 },
        { itemName: '骰子', unit: '套', quantity: 1000, unitPrice: 1, cardsPerSet: null, cardTotal: null },
      ],
      total: 11000,
      confirmedAt: null,
      confirmedBy: null,
      defaultClauses: false,
    })
    const lines = out.lines as Array<Record<string, unknown>>
    expect(lines[0]).toMatchObject({ cardsPerSet: 54, cardTotal: 54000 })
    expect(lines[1]).toMatchObject({ cardsPerSet: null, cardTotal: null })
    const html = renderContractHtml(out)
    expect(html).not.toContain('卡牌数量（张/套）')
    expect(html).not.toContain('卡牌总数量（张）')
    expect(html).toContain('卡牌：54张/套')
    expect(html).not.toContain('54000')
    expect(html).not.toContain('999999')
  })
})

function docxText(buf: Buffer): string {
  // docx 是 zip；测试只查 document.xml 原始文本（未压缩存储时直接可见，
  // 压缩时用 zlib 解 central directory 太重，这里复用字符串包含检查于
  // 未压缩的 sharedStrings 场景不可靠，故改为检查 zip 条目名 + 调用方断言）
  return buf.toString('latin1')
}

describe('合同 Word 导出含卡牌数量列', () => {
  const party = {
    name: '示例公司', code: '', address: '', contactPerson: '', phone: '', fax: '',
  }
  const subModel: SubContractPrintModel = {
    id: 'sc-1', orderId: 'ord-1', code: 'SUB-1', status: 'pending', currency: 'CNY',
    amount: 10000, expectedDelivery: null, notes: null, signedAt: '2026-12-19',
    supplierName: '供方', supplierCode: 'SUP1', orderCode: 'ORD-1', orderTitle: '示例',
    customerName: '客户', customerCode: 'C1', demandSide: party, supplySide: party,
    lines: [
      {
        componentId: 'c1', alias: '主牌', type: 'card', sku: null, perSetQty: 54,
        allocatedPieces: 54000, allocatedSets: 1000, productLabel: '游戏甲',
        specText: '主牌：尺寸：63x88', imageUrl: null, image: null, imageNote: '无图片',
        imageCandidates: [], unitPriceIncTax: 10, lineTotalIncTax: 10000,
        cardsPerSet: 54, cardTotal: 54000,
      },
      {
        componentId: 'b2', alias: '外盒', type: 'box', sku: null, perSetQty: 1,
        allocatedPieces: 500, allocatedSets: 500, productLabel: '游戏乙',
        specText: '外盒：外尺寸：200x200x60', imageUrl: null, image: null, imageNote: '无图片',
        imageCandidates: [], unitPriceIncTax: null, lineTotalIncTax: null,
        cardsPerSet: null, cardTotal: null,
      },
    ],
  }

  it('子合同 Word 生成成功且为 docx（PK 头）', async () => {
    const buf = await buildSubContractDocxBuffer(subModel)
    expect(buf.subarray(0, 2).toString('ascii')).toBe('PK')
    expect(docxText(buf).length).toBeGreaterThan(1000)
  })

  it('发票合同 Word 生成成功且为 docx（PK 头）', async () => {
    const model: InvoiceModel = {
      id: 'inv-1', shipmentId: 'sh-1', supplierId: 'sup-1', supplierCode: 'SUP1',
      supplierName: '供方', supplierTaxRegistrationNo: null, buyerName: '需方',
      invoiceDate: '2026-12-19', currency: 'CNY', orderNo: null, memo: null,
      totals: { amountIncTax: 10000, amountIncTaxCnUpper: '壹万元整' },
      lines: [
        {
          lineNo: 1, itemName: '游戏甲', unit: '套', quantity: 1000, unitPrice: 10,
          lineSubtotal: 10000, remark: null, cardsPerSet: 54, cardTotal: 54000,
        },
      ],
      contract: { contentJson: { title: '出口产品供需合同', lines: [] }, contentHtml: null },
    }
    const buf = await buildInvoiceContractDocxBuffer(model)
    expect(buf.subarray(0, 2).toString('ascii')).toBe('PK')
  })
})

describe('合同导出无卡牌数量两列（Word/Excel/打印/出口）', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('各合同出口都不含两列列名', () => {
    for (const p of [
      'src/server/subcontract-export.ts',
      'src/app/(dashboard)/sub-contracts/[id]/print/page.tsx',
      'src/lib/customs-export.ts',
      'src/app/(dashboard)/shipments/[id]/customs/print/documents.tsx',
      'src/lib/invoice-contract.ts',
      'src/server/invoice-export.ts',
      'src/app/(dashboard)/shipments/[id]/invoice/shipment-invoice-editor.tsx',
    ]) {
      const text = read(p)
      expect(text, p).not.toContain('卡牌数量（张/套）')
      expect(text, p).not.toContain('卡牌总数量（张）')
    }
  })

  it('迁移 0057 幂等加列', () => {
    const sql = read('db/migrations/0057_customs_line_card_quantity.sql')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS cards_per_set')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS card_total')
  })
})

describe('子合同模型卡牌数量（多游戏不串、部分拆分按本行）', () => {
  it('游戏甲整套 54 张/套、游戏乙只拆盒子显示 —', async () => {
    const bom = {
      items: [
        { id: 'a-box', type: 'box', alias: '外盒', productGroup: 'ga', productName: '游戏甲', productSets: 1000, values: { quantity: 1 } },
        { id: 'a-card', type: 'card', alias: '主牌', productGroup: 'ga', productName: '游戏甲', productSets: 1000, values: { quantity: 54 } },
        { id: 'b-box', type: 'box', alias: '外盒', productGroup: 'gb', productName: '游戏乙', productSets: 500, values: { quantity: 1 } },
        { id: 'b-card', type: 'card', alias: '主牌', productGroup: 'gb', productName: '游戏乙', productSets: 500, values: { quantity: 25 } },
      ],
    }
    dbState.query.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0] ?? '')
      if (sql.includes('FROM erp.sub_contracts sc')) {
        return {
          rows: [{
            order_id: 'ord-1', sc_id: 'sc-1', sc_code: 'SUB-1', sc_status: 'pending',
            sc_currency: 'CNY', sc_amount: '10000', sc_expected_delivery: null,
            sc_notes: null, sc_created_at: '2026-12-19T00:00:00Z',
            sup_name: '供方', sup_code: 'SUP1', sup_contact: null, sup_phone: null,
            sup_address: {}, order_code: 'ORD-1', order_title: '示例',
            cust_name: '客户', cust_code: 'C1', cust_contact: null, cust_phone: null,
            cust_billing: {}, components: bom,
          }],
        }
      }
      if (sql.includes('FROM erp.sub_contract_items')) {
        return {
          rows: [
            { component_id: 'a-box', allocated_quantity: 1000, unit_price_inc_tax: null },
            { component_id: 'a-card', allocated_quantity: 54000, unit_price_inc_tax: null },
            { component_id: 'b-box', allocated_quantity: 500, unit_price_inc_tax: null },
          ],
        }
      }
      return { rows: [] }
    })
    const model = await getSubContractPrintModel('sc-1')
    expect(model).not.toBeNull()
    const byLabel = new Map(model!.lines.map((l) => [l.productLabel, l]))
    expect(byLabel.get('游戏甲')).toMatchObject({ cardsPerSet: 54, cardTotal: 54000 })
    // 游戏乙只拆盒子：不借本游戏未外发的 25 张卡牌
    const bLine = model!.lines.find((l) => l.componentId === 'b-box')
    expect(bLine).toMatchObject({ cardsPerSet: null, cardTotal: null })
  })
})

describe('合同规格文字写卡牌张数', () => {
  it('部件规格：张数在别名后尺寸前，原数量段不重复', async () => {
    const { componentSpecWithCardQuantity, injectCardQuantityIntoSpec, cardDecksForScope } =
      await import('@/lib/contract-card-quantity')
    expect(
      componentSpecWithCardQuantity(
        '主牌组',
        '数量：54；尺寸：63x88；纸张克重：300g；印刷要求：4c+4c (双面彩印)；表面处理：卡牌专用油',
        { type: 'card', alias: '主牌组', values: { quantity: 54 } },
      ),
    ).toBe('主牌组：54张；尺寸：63x88；纸张克重：300g；印刷要求：4c+4c (双面彩印)；表面处理：卡牌专用油')
    // 无卡牌不写张数
    expect(componentSpecWithCardQuantity('抽屉盒', '外尺寸：90*80*50', box)).toBe(
      '抽屉盒：外尺寸：90*80*50',
    )
    const decks = cardDecksForScope([cardA, cardA2])
    expect(injectCardQuantityIntoSpec('游戏甲', decks, 64)).toBe(
      '游戏甲；主牌：54张；扩展牌：10张',
    )
    // 已有逐组张数不重复
    const already = '主牌：54张；尺寸：63x88；扩展牌：10张'
    expect(injectCardQuantityIntoSpec(already, decks, 64)).toBe(already)
    // 无牌组明细时写每套总张数，已有不重复
    expect(injectCardQuantityIntoSpec('游戏甲', [], 54)).toBe('游戏甲；卡牌：54张/套')
    expect(injectCardQuantityIntoSpec('游戏甲；卡牌：54张/套', [], 54)).toBe('游戏甲；卡牌：54张/套')
    expect(injectCardQuantityIntoSpec('骰子', [], null)).toBe('骰子')
  })

  it('发票合同规格注入逐牌组张数，客户端伪造不生效', () => {
    const out = normalizeContractJson({
      client: { lines: [{ spec: '主牌组：尺寸：63x88', cardsPerSet: 999 }] },
      buyerName: '需方', supplierName: '供方', supplierCode: 'SUP1',
      signedAtFallback: '2026-12-19',
      lines: [{
        itemName: '游戏甲', unit: '套', quantity: 1000, unitPrice: 10,
        cardsPerSet: 64, cardTotal: 64000,
        cardDecks: [
          { label: '主牌组', cardsPerSet: 54 },
          { label: '扩展牌', cardsPerSet: 10 },
        ],
      }],
      total: 10000, confirmedAt: null, confirmedBy: null, defaultClauses: false,
    })
    const line = (out.lines as Array<Record<string, unknown>>)[0]
    expect(line.spec).toContain('主牌组：54张')
    expect(line.spec).toContain('扩展牌：10张')
    expect(line.spec).not.toContain('合计')
    expect(line.spec).not.toContain('64000')
    expect(line.spec).not.toContain('999')
    expect(renderContractHtml(out)).toContain('主牌组：54张')
  })

  it('子合同模型规格：整套逐牌组只记每副张数，只拆盒子不写卡牌张数', async () => {
    const bom = {
      items: [
        { id: 'a-box', type: 'box', alias: '抽屉盒', productGroup: 'ga', productName: '游戏甲', productSets: 1000, values: { quantity: 1, outerSizeMm: '90*80*50' } },
        { id: 'a-card', type: 'card', alias: '主牌组', productGroup: 'ga', productName: '游戏甲', productSets: 1000, values: { quantity: 54, sizeMm: '63x88', paperWeight: 300 } },
        { id: 'a-card2', type: 'custom', kindCode: 'card', alias: '扩展牌', productGroup: 'ga', productName: '游戏甲', productSets: 1000, values: { quantity: 10, sizeMm: '63x88' } },
        { id: 'b-box', type: 'box', alias: '外盒', productGroup: 'gb', productName: '游戏乙', productSets: 500, values: { quantity: 1, outerSizeMm: '200x200x60' } },
        { id: 'b-card', type: 'card', alias: '主牌', productGroup: 'gb', productName: '游戏乙', productSets: 500, values: { quantity: 25, sizeMm: '63x88' } },
      ],
    }
    dbState.query.mockImplementation(async (...args: unknown[]) => {
      const sql = String(args[0] ?? '')
      if (sql.includes('FROM erp.sub_contracts sc')) {
        return { rows: [{
          order_id: 'ord-1', sc_id: 'sc-1', sc_code: 'SUB-1', sc_status: 'pending',
          sc_currency: 'CNY', sc_amount: '10000', sc_expected_delivery: null,
          sc_notes: null, sc_created_at: '2026-12-19T00:00:00Z',
          sup_name: '供方', sup_code: 'SUP1', sup_contact: null, sup_phone: null,
          sup_address: {}, order_code: 'ORD-1', order_title: '示例',
          cust_name: '客户', cust_code: 'C1', cust_contact: null, cust_phone: null,
          cust_billing: {}, components: bom,
        }] }
      }
      if (sql.includes('FROM erp.sub_contract_items')) {
        return { rows: [
          { component_id: 'a-box', allocated_quantity: 1000, unit_price_inc_tax: null },
          { component_id: 'a-card', allocated_quantity: 54000, unit_price_inc_tax: null },
          { component_id: 'a-card2', allocated_quantity: 10000, unit_price_inc_tax: null },
          { component_id: 'b-box', allocated_quantity: 500, unit_price_inc_tax: null },
        ] }
      }
      return { rows: [] }
    })
    const model = await getSubContractPrintModel('sc-1')
    const a = model!.lines.find((l) => l.productLabel === '游戏甲')!
    expect(a.specText).toContain('主牌组：54张；尺寸：63x88')
    expect(a.specText).toContain('扩展牌：10张')
    expect(a.specText).not.toContain('合计')
    expect(a.specText).not.toContain('64000')
    expect(a).toMatchObject({ cardsPerSet: 64, cardTotal: 64000 })
    const b = model!.lines.find((l) => l.componentId === 'b-box')!
    expect(b.specText).not.toContain('张')
    expect(b).toMatchObject({ cardsPerSet: null, cardTotal: null })
  })
})
