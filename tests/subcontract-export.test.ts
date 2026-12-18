import { readFileSync } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: state.query }))
vi.mock('@/server/auth', () => ({
  requireUser: async () => ({ id: 'u1', username: 'admin', role: 'admin' }),
}))

import {
  isBoxAccessoryComponent,
  subcontractAccessorySpecPlainText,
} from '@/lib/accessory-spec-summary'
import { EXPORT_SUPPLY_CONTRACT_BRAND } from '@/lib/export-supply-contract-boilerplate'
import {
  buildSubContractDocxBuffer,
  getSubContractPrintModel,
  type SubContractPrintModel,
} from '@/server/subcontract-export'

describe('子合同精简规格与盒子判定', () => {
  it('盒子配件只输出外尺寸（不输出内尺寸）、纸张克重、印刷要求、表面处理', () => {
    const spec = subcontractAccessorySpecPlainText('box', {
      alias: '外彩盒',
      quantity: 1,
      boxType: '天地盖',
      outerSizeMm: '300x300x80',
      innerSizeMm: '295x295x78',
      outerPaper: '157g铜版纸',
      innerCardboard: '1200g灰板',
      finish: '哑膜+局部UV',
      hasInsert: true,
      insertType: 'eva',
      insertNote: '内衬分格',
      remark: '注意色差',
      extensions: [
        { id: '1', name: '印刷要求', valueType: 'text', value: '四色+专金' },
        { id: '2', name: '装箱方式', valueType: 'text', value: '每箱20套' },
      ],
    })
    expect(spec).toContain('外尺寸：300x300x80')
    expect(spec).not.toContain('295x295x78')
    expect(spec).not.toContain('内尺寸')
    expect(spec).toContain('纸张克重：157g铜版纸 / 1200g灰板')
    expect(spec).toContain('印刷要求：四色+专金')
    expect(spec).toContain('表面处理：哑膜+局部UV')
    expect(spec).not.toContain('天地盖')
    expect(spec).not.toContain('eva')
    expect(spec).not.toContain('注意色差')
    expect(spec).not.toContain('每箱20套')
  })

  it('卡牌配件只输出尺寸、纸张克重、印刷要求、表面处理，忽略圆角/独立包装/备注', () => {
    const spec = subcontractAccessorySpecPlainText('card', {
      alias: '主牌组',
      quantity: 54,
      shape: 'rect',
      sizeMm: '63 x 88',
      paperType: '300g黑芯纸',
      paperWeight: 300,
      thicknessMm: 0.32,
      colorMode: '4c-4c',
      finish: '哑膜',
      roundedCorner: true,
      cornerRadiusMm: 3.5,
      independentPack: true,
      packType: 'shrink',
      remark: '防粘连',
    })
    expect(spec).toBe(
      '尺寸：63 x 88；纸张克重：300g黑芯纸；印刷要求：4c+4c (双面彩印)；表面处理：哑膜',
    )
  })

  it('自定义配件从 extensions 提取 1 个尺寸、纸张克重、印刷要求、表面处理', () => {
    const spec = subcontractAccessorySpecPlainText('custom', {
      kindLabel: '说明书',
      quantity: 1,
      extensions: [
        { id: '1', name: '成品尺寸', valueType: 'text', value: '210x285mm' },
        { id: '2', name: '内尺寸', valueType: 'text', value: '不应出现' },
        { id: '3', name: '纸张克重', valueType: 'text', value: '128g铜版纸' },
        { id: '4', name: '印色', valueType: 'text', value: '双面四色' },
        { id: '5', name: '表面工艺', valueType: 'text', value: '过哑油' },
        { id: '6', name: '装订方式', valueType: 'text', value: '骑马钉' },
      ],
    })
    expect(spec).toBe(
      '外尺寸：210x285mm；纸张克重：128g铜版纸；印刷要求：双面四色；表面处理：过哑油',
    )
  })

  it('isBoxAccessoryComponent 识别标准盒子和自定义 kindCode=box', () => {
    expect(isBoxAccessoryComponent({ type: 'box' })).toBe(true)
    expect(isBoxAccessoryComponent({ type: 'custom', kindCode: 'box' })).toBe(true)
    expect(isBoxAccessoryComponent({ type: 'card' })).toBe(false)
    expect(isBoxAccessoryComponent({ type: 'custom', kindCode: 'manual' })).toBe(false)
  })
})

describe('getSubContractPrintModel 图片仅放盒子图', () => {
  const baseHead = {
    order_id: 'ord-1',
    sc_id: 'sc-1',
    sc_code: 'SUB-1',
    sc_status: 'pending',
    sc_currency: 'CNY',
    sc_amount: '10000',
    sc_expected_delivery: '2026-12-30',
    sc_notes: null,
    sc_created_at: '2026-12-19T00:00:00Z',
    sup_name: '供应商甲',
    sup_code: 'SUP-1',
    sup_contact: '张三',
    sup_phone: '13800000000',
    sup_address: {},
    order_code: 'ORD-1',
    order_title: '测试桌游',
    cust_name: '客户甲',
    cust_code: 'C-1',
    cust_contact: null,
    cust_phone: null,
    cust_billing: {},
  }

  beforeEach(() => {
    state.query.mockReset()
  })

  it('整套游戏合并时：仅卡牌有图而盒子无图，imageUrl 为 null；盒子有图时只取盒子图', async () => {
    const bom = {
      items: [
        {
          id: 'box-1',
          type: 'box',
          alias: '外盒',
          productGroup: 'g1',
          productName: '大世界',
          productSets: 1000,
          values: { outerSizeMm: '300x300x80', outerPaper: '157g铜版纸', finish: '哑膜' },
        },
        {
          id: 'card-1',
          type: 'card',
          alias: '主牌',
          productGroup: 'g1',
          productName: '大世界',
          productSets: 1000,
          values: {
            sizeMm: '63x88',
            paperType: '300g黑芯纸',
            colorMode: '4c-4c',
            extensions: [{ id: 'img1', name: '牌面图', valueType: 'image', value: 'https://img/card.png' }],
          },
        },
      ],
    }

    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.sub_contracts sc')) {
        return { rows: [{ ...baseHead, components: bom }] }
      }
      if (sql.includes('FROM erp.sub_contract_items')) {
        return {
          rows: [
            { component_id: 'box-1', allocated_quantity: 1000, unit_price_inc_tax: null },
            { component_id: 'card-1', allocated_quantity: 54000, unit_price_inc_tax: null },
          ],
        }
      }
      if (sql.includes('FROM erp.order_files')) {
        return { rows: [] }
      }
      return { rows: [] }
    })

    const noBoxImgModel = await getSubContractPrintModel('sc-1')
    expect(noBoxImgModel).not.toBeNull()
    expect(noBoxImgModel!.lines).toHaveLength(1)
    expect(noBoxImgModel!.lines[0].imageUrl).toBeNull()
    expect(noBoxImgModel!.lines[0].specText).toContain('外盒：外尺寸：300x300x80')
    expect(noBoxImgModel!.lines[0].specText).toContain('主牌：尺寸：63x88')

    // 若盒子在订单文件里有图片，则取盒子图
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.sub_contracts sc')) {
        return { rows: [{ ...baseHead, components: bom }] }
      }
      if (sql.includes('FROM erp.sub_contract_items')) {
        return {
          rows: [
            { component_id: 'box-1', allocated_quantity: 1000, unit_price_inc_tax: null },
            { component_id: 'card-1', allocated_quantity: 54000, unit_price_inc_tax: null },
          ],
        }
      }
      if (sql.includes('FROM erp.order_files')) {
        return { rows: [{ id: 'file-box-1', component_id: 'box-1' }] }
      }
      return { rows: [] }
    })

    const withBoxFileModel = await getSubContractPrintModel('sc-1')
    expect(withBoxFileModel!.lines[0].imageUrl).toBe('/api/order-files/file-box-1/download')
  })

  it('单独拆卡牌子合同时（即使卡牌带图）imageUrl 也为 null', async () => {
    const bom = {
      items: [
        {
          id: 'box-1',
          type: 'box',
          alias: '外盒',
          productGroup: 'g1',
          productName: '大世界',
          productSets: 1000,
          values: {
            outerSizeMm: '300x300x80',
            extensions: [{ id: 'img0', name: '盒图', valueType: 'image', value: 'https://img/box.png' }],
          },
        },
        {
          id: 'card-1',
          type: 'card',
          alias: '主牌',
          productGroup: 'g1',
          productName: '大世界',
          productSets: 1000,
          values: {
            sizeMm: '63x88',
            extensions: [{ id: 'img1', name: '牌面图', valueType: 'image', value: 'https://img/card.png' }],
          },
        },
      ],
    }

    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.sub_contracts sc')) {
        return { rows: [{ ...baseHead, components: bom }] }
      }
      if (sql.includes('FROM erp.sub_contract_items')) {
        return {
          rows: [{ component_id: 'card-1', allocated_quantity: 54000, unit_price_inc_tax: null }],
        }
      }
      if (sql.includes('FROM erp.order_files')) {
        return { rows: [{ id: 'file-box-1', component_id: 'box-1' }] }
      }
      return { rows: [] }
    })

    const cardOnlyModel = await getSubContractPrintModel('sc-1')
    expect(cardOnlyModel!.lines).toHaveLength(1)
    expect(cardOnlyModel!.lines[0].imageUrl).toBeNull()
  })
})

function readZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  // 查找 End of Central Directory (0x06054b50)
  let eocdOffset = -1
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP: EOCD not found')

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10)
  let cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)

  for (let idx = 0; idx < totalEntries; idx++) {
    if (zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Invalid ZIP: central directory signature mismatch')
    }
    const compressionMethod = zipBuf.readUInt16LE(cdOffset + 10)
    const compressedSize = zipBuf.readUInt32LE(cdOffset + 20)
    const fileNameLength = zipBuf.readUInt16LE(cdOffset + 28)
    const extraLength = zipBuf.readUInt16LE(cdOffset + 30)
    const commentLength = zipBuf.readUInt16LE(cdOffset + 32)
    const localHeaderOffset = zipBuf.readUInt32LE(cdOffset + 42)
    const name = zipBuf.toString('utf8', cdOffset + 46, cdOffset + 46 + fileNameLength)

    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const raw = zipBuf.subarray(dataStart, dataStart + compressedSize)

    const content = compressionMethod === 8 ? inflateRawSync(raw) : Buffer.from(raw)
    entries.set(name, content)
    cdOffset += 46 + fileNameLength + extraLength + commentLength
  }

  return entries
}

describe('子合同页眉页脚与 DOCX 导出', () => {
  const sampleModel: SubContractPrintModel = {
    id: 'sc-1',
    orderId: 'ord-1',
    code: 'SUB-2026-009',
    status: 'pending',
    currency: 'CNY',
    amount: 12000,
    expectedDelivery: '2026-12-30',
    notes: '含税出厂价',
    signedAt: '2026年12月19日',
    supplierName: '宁波印务有限公司',
    supplierCode: 'SUP-01',
    orderCode: 'ORD-2026-001',
    orderTitle: '奇幻桌游',
    customerName: '海外客户A',
    customerCode: 'CUST-01',
    demandSide: {
      name: EXPORT_SUPPLY_CONTRACT_BRAND.nameCn,
      code: '',
      address: '',
      contactPerson: '毛女士',
      phone: '',
      fax: '',
    },
    supplySide: {
      name: '宁波印务有限公司',
      code: 'SUP-01',
      address: '宁波市北仑区',
      contactPerson: '李经理',
      phone: '13900000000',
      fax: '',
    },
    lines: [
      {
        componentId: 'box-1',
        alias: '天地盖外盒',
        type: 'box',
        sku: null,
        perSetQty: 1,
        allocatedPieces: 1000,
        allocatedSets: 1000,
        productLabel: '天地盖外盒',
        specText: '外尺寸：300x300x80；纸张克重：157g铜版纸；印刷要求：四色；表面处理：哑膜',
        imageUrl: null,
        unitPriceIncTax: 12,
        lineTotalIncTax: 12000,
      },
    ],
  }

  it('public/haochi-logo.png 存在且为合法 PNG', () => {
    const logoPath = path.join(process.cwd(), 'public', EXPORT_SUPPLY_CONTRACT_BRAND.logoFileName)
    const buf = readFileSync(logoPath)
    expect(buf.length).toBeGreaterThan(1000)
    expect(buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)
  })

  it('buildSubContractDocxBuffer 导出包含公司页眉、页脚、Logo 与动态页码', async () => {
    const docxBuf = await buildSubContractDocxBuffer(sampleModel)
    expect(docxBuf.subarray(0, 2).toString('ascii')).toBe('PK')

    const entries = readZipEntries(docxBuf)
    const headerXml = entries.get('word/header1.xml')?.toString('utf8') ?? ''
    const footerXml = entries.get('word/footer1.xml')?.toString('utf8') ?? ''

    expect(headerXml).toContain(EXPORT_SUPPLY_CONTRACT_BRAND.nameCn)
    expect(headerXml).toContain(EXPORT_SUPPLY_CONTRACT_BRAND.nameEn.replaceAll('&', '&amp;'))
    expect(headerXml).toContain('SUB-2026-009')
    expect(headerXml).toContain('ORD-2026-001')

    expect(footerXml).toContain(EXPORT_SUPPLY_CONTRACT_BRAND.web)
    expect(footerXml).toContain(EXPORT_SUPPLY_CONTRACT_BRAND.email)
    expect(footerXml).toContain(EXPORT_SUPPLY_CONTRACT_BRAND.phone)
    expect(footerXml).toContain('PAGE')
    expect(footerXml).toContain('NUMPAGES')

    const mediaFiles = Array.from(entries.keys()).filter((k) => k.startsWith('word/media/'))
    expect(mediaFiles.length).toBeGreaterThan(0)
    expect(mediaFiles.some((k) => k.endsWith('.png'))).toBe(true)
  })
})
