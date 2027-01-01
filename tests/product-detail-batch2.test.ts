import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateRawSync } from 'node:zlib'

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('@/server/auth', () => ({
  requireUser: async () => ({ id: 'u1', username: 'staff-a', role: 'staff' }),
}))

import {
  formatDeviationPct,
  isActualWeightStale,
  orderContractImageCandidates,
  productSpecFingerprint,
  validateActualUnitWeightG,
  weightDeviationPct,
} from '@/lib/product-inspection'
import {
  buildSubContractDocxBuffer,
  buildSubContractXlsxBuffer,
  type SubContractPrintModel,
} from '@/server/subcontract-export'

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('验货实测校验与偏差', () => {
  it('正数/合理范围：一套 712.34g 存 712.3，0/负数/整批总重级拒绝并说明', () => {
    expect(validateActualUnitWeightG(712.34)).toEqual({ ok: true, grams: 712.3 })
    expect(validateActualUnitWeightG(0).ok).toBe(false)
    expect(validateActualUnitWeightG(-5).ok).toBe(false)
    const huge = validateActualUnitWeightG(712_000)
    expect(huge.ok).toBe(false)
    if (!huge.ok) expect(huge.message).toContain('整箱或整批总重')
    expect(validateActualUnitWeightG(Number.NaN).ok).toBe(false)
  })

  it('偏差：实测 712 vs 预估 685 = +3.9%；无预估不猜', () => {
    expect(weightDeviationPct(712, 685)).toBe(3.9)
    expect(weightDeviationPct(650, 685)).toBe(-5.1)
    expect(weightDeviationPct(712, null)).toBeNull()
    expect(weightDeviationPct(712, 0)).toBeNull()
    expect(formatDeviationPct(3.9)).toBe('较预估 +3.9%')
    expect(formatDeviationPct(null)).toBe('无预估可比')
  })
})

describe('规格指纹与实测过期', () => {
  const base = [
    {
      id: 'box-1',
      type: 'box',
      alias: '天地盒',
      productGroup: 'g1',
      productName: '合成游戏',
      values: { quantity: 1, outerSizeMm: '297x210x70', boxType: '天地盒', sku: 'A1' },
    },
    {
      id: 'card-1',
      type: 'card',
      alias: '主牌组',
      productGroup: 'g1',
      productName: '合成游戏',
      values: { quantity: 110, sizeMm: '63x88', paperWeight: 300 },
    },
  ]

  it('跨订单同规格（id/组/套数/SKU/备注不同）指纹一致，不误报过期', () => {
    const later = [
      { ...base[1], id: 'card-9', productGroup: 'g9', values: { ...base[1].values, note: '改备注' } },
      { ...base[0], id: 'box-9', productGroup: 'g9', values: { ...base[0].values, sku: 'B2' } },
    ]
    expect(productSpecFingerprint(later)).toBe(productSpecFingerprint(base))
    expect(isActualWeightStale(productSpecFingerprint(base), productSpecFingerprint(later))).toBe(false)
  })

  it('盒外尺寸/牌数/克重变了指纹变，标可能过期；无指纹旧实称不误报', () => {
    const changed = [
      { ...base[0], values: { ...base[0].values, outerSizeMm: '300x210x70' } },
      base[1],
    ]
    expect(productSpecFingerprint(changed)).not.toBe(productSpecFingerprint(base))
    expect(isActualWeightStale(productSpecFingerprint(base), productSpecFingerprint(changed))).toBe(true)
    expect(isActualWeightStale(null, productSpecFingerprint(changed))).toBe(false)
  })
})

describe('合同选图优先级', () => {
  it('本订单指定 > 商品库指定 > 自动；印刷稿候选一律剔除', () => {
    const ordered = orderContractImageCandidates([
      { fileId: 'auto-newest', category: 'sample_photo', designated: null },
      { fileId: 'print', category: 'artwork', designated: null },
      { fileId: 'product-desig', category: 'sample_photo', designated: 'product' as const },
      { fileId: 'order-desig', category: 'sample_photo', designated: 'order' as const },
      { fileId: 'auto-box', category: 'sample_photo', designated: null },
    ])
    expect(ordered.map((c) => c.fileId)).toEqual([
      'order-desig',
      'product-desig',
      'auto-newest',
      'auto-box',
    ])
  })
})

function crc32(buf: Buffer): number {
  let table = (crc32 as { t?: number[] }).t
  if (!table) {
    table = []
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
    ;(crc32 as { t?: number[] }).t = table
  }
  let crc = 0xffffffff
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y++) {
    const off = y * (1 + width * 3)
    raw[off] = 0
    for (let x = 0; x < width; x++) {
      raw[off + 1 + x * 3] = rgb[0]
      raw[off + 2 + x * 3] = rgb[1]
      raw[off + 3 + x * 3] = rgb[2]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8)
    const compSize = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const dataStart = offset + 30 + nameLen + extraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    entries.set(name, method === 8 ? inflateRawSync(comp) : Buffer.from(comp))
    offset = dataStart + compSize
  }
  return entries
}

const designatedModel: SubContractPrintModel = {
  id: 'sc-desig',
  orderId: 'ord-1',
  code: 'SUB-SYNTH-001',
  status: 'pending',
  currency: 'CNY',
  amount: 6200,
  expectedDelivery: '2027-01-20',
  notes: null,
  signedAt: '2027-01-02',
  supplierName: '合成印务',
  supplierCode: 'SUP-SYNTH',
  orderCode: 'ORD-SYNTH-001',
  orderTitle: '合成桌游',
  customerName: '合成客户',
  customerCode: 'CUST-SYNTH',
  demandSide: { name: '需方', code: '', address: '', contactPerson: '', phone: '', fax: '' },
  supplySide: { name: '合成印务', code: 'SUP-SYNTH', address: '', contactPerson: '', phone: '', fax: '' },
  lines: [
    {
      componentId: 'box-1',
      alias: '天地盒',
      type: 'box',
      sku: null,
      perSetQty: 1,
      allocatedPieces: 1000,
      allocatedSets: 1000,
      productLabel: '合成游戏',
      specText: '天地盒：外尺寸 297x210x70',
      imageUrl: '/api/order-files/file-desig/download',
      image: {
        data: makePng(120, 90, [180, 60, 60]),
        type: 'png',
        widthPx: 120,
        heightPx: 90,
        alt: '合成游戏 指定样品照片（本订单指定）',
        sourceLabel: '指定样品照片（本订单指定）：actual.jpg',
      },
      imageNote: null,
      imageSource: 'order',
      imageCandidates: [],
      unitPriceIncTax: 6.2,
      lineTotalIncTax: 6200,
      cardsPerSet: null,
      cardTotal: null,
    },
  ],
}

describe('合同导出指定照标注（Word/Excel 同源）', () => {
  it('Word：嵌入指定照且图注标注「指定样品照片（本订单指定）」', async () => {
    const buf = await buildSubContractDocxBuffer(designatedModel)
    const entries = readZipEntries(buf)
    const docXml = entries.get('word/document.xml')?.toString('utf8') ?? ''
    expect(docXml).toContain('指定样品照片（本订单指定）')
    const media = [...entries.keys()].filter(
      (k) => k.startsWith('word/media/') && k !== 'word/media/',
    )
    expect(media.length).toBeGreaterThanOrEqual(1)
  })

  it('Excel：嵌入指定照且单元格/alt 标注指定来源', () => {
    const buf = buildSubContractXlsxBuffer(designatedModel)
    const entries = readZipEntries(buf)
    const all = [...entries.values()].map((b) => b.toString('utf8')).join('\n')
    expect(all).toContain('指定样品照片（本订单指定）')
    const media = [...entries.keys()].filter((k) => k.startsWith('xl/media/'))
    expect(media).toHaveLength(1)
  })
})

describe('批2 迁移与接线（防复发扫描）', () => {
  it('迁移 0077：验货/历史/指定表 + 商品库来源与样品照指针，幂等、无 held 邮箱批', () => {
    const sql = read('db/migrations/0077_order_product_inspection.sql')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.order_product_inspections')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.order_product_inspection_history')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.order_product_photo_designations')
    expect(sql).toContain('actual_weight_source_order_id')
    expect(sql).toContain('actual_weight_spec_fingerprint')
    expect(sql).toContain('sample_photo_file_id')
    expect(sql).toContain('GENERATED ALWAYS AS')
    expect(sql).not.toContain('mail_invoice')
    expect(sql).not.toContain('0034')
  })

  it('服务端：双存写穿、合并/取消拒绝提示保留单、印刷稿拒绝指定、审计', () => {
    const server = read('src/server/order-product-detail.ts')
    expect(server).toContain('saveOrderProductInspection')
    expect(server).toContain('order_product_inspection_history')
    expect(server).toContain('actual_weight_source_order_id = EXCLUDED.actual_weight_source_order_id')
    expect(server).toContain('请到保留单操作')
    expect(server).toContain('印刷稿件不能指定为样品照片')
    expect(server).toContain("category: 'sample_photo'")
    expect(server).toContain('验货实际照片')
    expect(server).not.toContain('requireAdmin')
  })

  it('订单详情：每商品验货录入入口、实测优先、规格过期标注', () => {
    const page = read('src/app/(dashboard)/orders/[id]/page.tsx')
    expect(page).toContain('InspectionEditor')
    expect(page).toContain('本单验货实测')
    expect(page).toContain('规格已变，实测可能过期')
    const editor = read('src/app/(dashboard)/orders/[id]/InspectionEditor.tsx')
    expect(editor).toContain('验货录入')
    expect(editor).toContain('指定为样品照片')
    expect(editor).toContain('取消指定（回退自动选图）')
    expect(editor).toContain('报关不自动引用')
  })

  it('合同选图：指定优先查询校验同客户/sample_photo，自动规则保留', () => {
    const exp = read('src/server/subcontract-export.ts')
    expect(exp).toContain('order_product_photo_designations')
    expect(exp).toContain("f.category = 'sample_photo'")
    expect(exp).toContain('fo.customer_id = p.customer_id')
    expect(exp).toContain("category IN ('sample_photo','other')")
    expect(exp).not.toContain("category IN ('artwork'")
  })
})
