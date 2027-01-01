import { readFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync, inflateRawSync } from 'node:zlib'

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
  buildSubContractXlsxBuffer,
  buildSubContractsPackXlsxBuffer,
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
      cardBackMode: 'same',
      finish: '哑膜',
      roundedCorner: true,
      cornerRadiusMm: 3.5,
      independentPack: true,
      packType: 'shrink',
      remark: '防粘连',
    })
    expect(spec).toBe(
      '尺寸：63 x 88；纸张克重：300g黑芯纸；印刷要求：4c+4c (双面彩印) / 卡牌背面：同一背面；表面处理：哑膜',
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

describe('getSubContractPrintModel 产品行选图盒子优先卡牌说明书兜底', () => {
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
    cust_id: 'cust-1',
    cust_contact: null,
    cust_phone: null,
    cust_billing: {},
  }

  beforeEach(() => {
    state.query.mockReset()
  })

  it('整套游戏合并时：盒子无图用卡牌图兜底；盒子有订单文件图时优先盒子并嵌入字节', async () => {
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
    expect(noBoxImgModel!.lines[0].imageUrl).toBe('https://img/card.png')
    expect(noBoxImgModel!.lines[0].image).toBeNull()
    expect(noBoxImgModel!.lines[0].imageNote).toContain('外部链接')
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
      if (sql.includes('source_file_id, order_id')) {
        return {
          rows: [{
            content: makePng(200, 100),
            storage_kind: 'bytea',
            storage_path: null,
            size_bytes: '1234',
            source_file_id: null,
            order_id: 'ord-1',
          }],
        }
      }
      if (sql.includes('FROM erp.order_files')) {
        return {
          rows: [
            {
              id: 'file-box-1',
              component_id: 'box-1',
              file_name: 'box.png',
              mime_type: 'image/png',
              size_bytes: 1234,
              category: 'sample_photo',
            },
          ],
        }
      }
      return { rows: [] }
    })

    const withBoxFileModel = await getSubContractPrintModel('sc-1')
    expect(withBoxFileModel!.lines[0].imageUrl).toBe('/api/order-files/file-box-1/download')
    // 合同图片强制压缩为 RGB JPEG（宽≤600，小图不放大）
    expect(withBoxFileModel!.lines[0].image?.type).toBe('jpg')
    expect(withBoxFileModel!.lines[0].image?.widthPx).toBe(200)
    expect(withBoxFileModel!.lines[0].imageNote).toBeNull()
  })

  it('单独拆卡牌子合同时只用卡牌图，不借同游戏盒子图', async () => {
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
    expect(cardOnlyModel!.lines[0].imageUrl).toBe('https://img/card.png')
  })
})


/** 合成最小合法 PNG（纯色），供 docx 贴图测试与样本生成 */
export function makePng(width: number, height: number, rgb: [number, number, number] = [30, 90, 160]): Buffer {
  const crcTable: number[] = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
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
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const raw = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const o = rowStart + 1 + x * 3
      raw[o] = rgb[0]
      raw[o + 1] = rgb[1]
      raw[o + 2] = rgb[2]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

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
        image: null,
        imageNote: '无图片',
        imageCandidates: [],
        unitPriceIncTax: 12,
        lineTotalIncTax: 12000,
        cardsPerSet: 54,
        cardTotal: 54000,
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
  it('产品明细真实图片统一展示框嵌入，无图显示无图片', async () => {
    const line = (over: Partial<SubContractPrintModel['lines'][number]>) => ({
      ...sampleModel.lines[0],
      ...over,
    })
    const model: SubContractPrintModel = {
      ...sampleModel,
      lines: [
        line({
          componentId: 'g1-box',
          productLabel: '游戏甲',
          image: {
            data: makePng(400, 200, [200, 40, 40]),
            type: 'png',
            widthPx: 400,
            heightPx: 200,
            alt: '游戏甲 外盒',
            sourceLabel: 'a.png',
          },
          imageNote: null,
        }),
        line({
          componentId: 'g2-box',
          productLabel: '游戏乙',
          image: {
            data: makePng(200, 400, [40, 160, 60]),
            type: 'png',
            widthPx: 200,
            heightPx: 400,
            alt: '游戏乙 外盒',
            sourceLabel: 'b.png',
          },
          imageNote: null,
        }),
        line({
          componentId: 'g3-box',
          productLabel: '游戏丙',
          image: {
            data: makePng(300, 300, [40, 80, 200]),
            type: 'png',
            widthPx: 300,
            heightPx: 300,
            alt: '游戏丙 外盒',
            sourceLabel: 'c.png',
          },
          imageNote: null,
        }),
        line({ componentId: 'g4-box', productLabel: '游戏丁', image: null, imageNote: '无图片' }),
      ],
    }
    const buf = await buildSubContractDocxBuffer(model)
    const entries = readZipEntries(buf)
    const media = Array.from(entries.keys()).filter((k) => k.startsWith('word/media/') && k !== 'word/media/')
    // 页眉 Logo 1 张 + 产品图 3 张
    expect(media).toHaveLength(4)
    const docXml = entries.get('word/document.xml')?.toString('utf8') ?? ''
    expect(docXml).not.toContain('见图片 URL')
    expect(docXml).toContain('无图片')
    const extents = [...docXml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ])
    expect(extents).toHaveLength(3)
    // 统一 24mm 方框：长边均为 90px*9525 EMU，短边等比 45px
    expect(extents).toContainEqual([90 * 9525, 45 * 9525])
    expect(extents).toContainEqual([45 * 9525, 90 * 9525])
    expect(extents).toContainEqual([90 * 9525, 90 * 9525])
  })

})

describe('子合同 Excel 合同导出', () => {
  const baseLine: SubContractPrintModel['lines'][number] = {
    componentId: 'g1-box',
    alias: '抽屉盒',
    type: 'box',
    sku: null,
    perSetQty: 1,
    allocatedPieces: 1000,
    allocatedSets: 1000,
    productLabel: '游戏甲',
    specText: '抽屉盒：外尺寸：98×73×58\n主牌组：54张；尺寸：63x88',
    imageUrl: null,
    image: {
      data: makePng(400, 200, [200, 40, 40]),
      type: 'png',
      widthPx: 400,
      heightPx: 200,
      alt: '游戏甲 抽屉盒',
      sourceLabel: 'a.png',
    },
    imageNote: null,
    imageCandidates: [],
    unitPriceIncTax: 6.2,
    lineTotalIncTax: 6200,
    cardsPerSet: 54,
    cardTotal: 54000,
  }
  const model: SubContractPrintModel = {
    id: 'sc-xlsx',
    orderId: 'ord-1',
    code: 'SUB-2026-010',
    status: 'pending',
    currency: 'CNY',
    amount: 6200 + 4900,
    expectedDelivery: '2026-12-30',
    notes: null,
    signedAt: '2026-12-19',
    supplierName: '示例印务有限公司',
    supplierCode: 'SUP-01',
    orderCode: 'ORD-2026-001',
    orderTitle: '示例桌游',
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
      name: '示例印务有限公司',
      code: 'SUP-01',
      address: '示例市示例区',
      contactPerson: '李经理',
      phone: '13900000000',
      fax: '',
    },
    lines: [
      baseLine,
      {
        ...baseLine,
        componentId: 'g2-box',
        productLabel: '游戏乙',
        allocatedSets: 1000,
        allocatedPieces: 1000,
        image: {
          data: makePng(200, 400, [40, 160, 60]),
          type: 'png',
          widthPx: 200,
          heightPx: 400,
          alt: '游戏乙 抽屉盒',
          sourceLabel: 'b.png',
        },
        unitPriceIncTax: 4.9,
        lineTotalIncTax: 4900,
        cardsPerSet: 25,
        cardTotal: 25000,
      },
      {
        ...baseLine,
        componentId: 'g3-box',
        productLabel: '游戏丙',
        allocatedSets: 500,
        allocatedPieces: 500,
        image: null,
        imageNote: 'WebP图片暂不支持嵌入，请转PNG/JPG',
        unitPriceIncTax: null,
        lineTotalIncTax: null,
        cardsPerSet: null,
        cardTotal: null,
      },
    ],
  }

  it('数值/公式/合计/日期单元格与 Word 内容一致', () => {
    const buf = buildSubContractXlsxBuffer(model)
    expect(buf.subarray(0, 2).toString('ascii')).toBe('PK')
    const entries = readZipEntries(buf)
    const sheet = entries.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
    // 合同头与明细表头
    expect(sheet).toContain('出口产品供需合同')
    expect(sheet).toContain('合同编号：SUB-2026-010')
    expect(sheet).toContain('产品名称、规格')
    expect(sheet).toContain('单价（含税）')
    // 数量/单价数值型，总金额公式带缓存值，合计 SUM 公式
    expect(sheet).toContain('<v>1000</v>')
    expect(sheet).toContain('<v>6.2</v>')
    expect(sheet).toMatch(/<f>ROUND\(D\d+\*F\d+,2\)<\/f><v>6200<\/v>/)
    expect(sheet).toMatch(/<f>SUM\(G\d+:G\d+\)<\/f><v>11100<\/v>/)
    // 无卡牌数量两列，张数只在规格文字里
    expect(sheet).not.toContain('卡牌数量（张/套）')
    expect(sheet).not.toContain('卡牌总数量（张）')
    expect(sheet).not.toContain('54000')
    expect(sheet).not.toContain('25000')
    expect(sheet).toContain('主牌组：54张')
    // 签订时间与预计交付为日期序列号（2026-12-19 / 2026-12-30）
    const serial = (y: number, m: number, d: number) =>
      Math.round(Date.UTC(y, m - 1, d) / 86400000) + 25569
    expect(sheet).toContain(`<v>${serial(2026, 12, 19)}</v>`)
    expect(sheet).toContain(`<v>${serial(2026, 12, 30)}</v>`)
    // 条款/关联订单/签章
    expect(sheet).toContain('二、产品质量标准')
    expect(sheet).toContain('关联主订单：ORD-2026-001')
    expect(sheet).toContain('签字盖章')
    // WebP 占位说明，不静默丢图
    expect(sheet).toContain('WebP图片暂不支持嵌入')
    // 打印：横向适应页宽 + 重复表头
    expect(sheet).toContain('orientation="landscape"')
    expect(sheet).toContain('fitToWidth="1"')
    const workbook = entries.get('xl/workbook.xml')?.toString('utf8') ?? ''
    expect(workbook).toContain('Print_Titles')
    const styles = entries.get('xl/styles.xml')?.toString('utf8') ?? ''
    expect(styles).toContain('yyyy-mm-dd')
  })

  it('产品图片真实嵌入统一 24mm 框并锚定图片列', () => {
    const buf = buildSubContractXlsxBuffer(model)
    const entries = readZipEntries(buf)
    const media = [...entries.keys()].filter((k) => k.startsWith('xl/media/'))
    expect(media).toHaveLength(2)
    const drawing = entries.get('xl/drawings/drawing1.xml')?.toString('utf8') ?? ''
    // 两张图锚定 B 列（col=1），长边统一 90px*9525 EMU，短边等比 45px
    expect(drawing.match(/<xdr:col>1<\/xdr:col>/g)).toHaveLength(4)
    expect(drawing).toContain(`cx="${90 * 9525}" cy="${45 * 9525}"`)
    expect(drawing).toContain(`cx="${45 * 9525}" cy="${90 * 9525}"`)
    expect(drawing).toContain('游戏甲 抽屉盒')
    expect(drawing).toContain('游戏乙 抽屉盒')
  })

  it('多子订单打包：汇总表+每子订单一表，图片公式齐全', () => {
    const model2: SubContractPrintModel = {
      ...model,
      id: 'sc-xlsx-2',
      code: 'SUB-2026-011',
      supplierName: '示例包装有限公司',
      amount: 6200,
      lines: [model.lines[0]],
    }
    const buf = buildSubContractsPackXlsxBuffer([model, model2], model.orderCode)
    const entries = readZipEntries(buf)
    const workbook = entries.get('xl/workbook.xml')?.toString('utf8') ?? ''
    // 表数 = 汇总 + 2 子订单，表名为合同编号
    expect(workbook.match(/<sheet /g)).toHaveLength(3)
    expect(workbook).toContain('name="汇总"')
    expect(workbook).toContain('name="SUB-2026-010"')
    expect(workbook).toContain('name="SUB-2026-011"')
    // 汇总跨表引用各合同合计 + 总合计公式
    const summary = entries.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
    expect(summary).toContain('子订单打包汇总 · ORD-2026-001')
    expect(summary).toMatch(/<f>'SUB-2026-010'!G\d+<\/f><v>11100<\/v>/)
    expect(summary).toMatch(/<f>'SUB-2026-011'!G\d+<\/f><v>6200<\/v>/)
    expect(summary).toMatch(/<f>SUM\(E3:E4\)<\/f><v>17300<\/v>/)
    // 每合同表内容与单合同一致：公式与图片
    const sheet2 = entries.get('xl/worksheets/sheet2.xml')?.toString('utf8') ?? ''
    const sheet3 = entries.get('xl/worksheets/sheet3.xml')?.toString('utf8') ?? ''
    expect(sheet2).toContain('合同编号：SUB-2026-010')
    expect(sheet3).toContain('合同编号：SUB-2026-011')
    expect(sheet2).toMatch(/<f>SUM\(G\d+:G\d+\)<\/f>/)
    expect(sheet3).toMatch(/<f>ROUND\(D\d+\*F\d+,2\)<\/f>/)
    // 图片：第二合同与第一合同共用同一张图，media 只存一份不重复嵌入
    const media = [...entries.keys()].filter((k) => k.startsWith('xl/media/'))
    expect(media).toHaveLength(2)
    expect(entries.has('xl/drawings/drawing2.xml')).toBe(true)
    expect(entries.has('xl/drawings/drawing3.xml')).toBe(true)
  })

  it('同一图片多行引用只存一份 media，锚点齐全', () => {
    const repeated = {
      ...model,
      lines: [model.lines[0], model.lines[0], model.lines[0]],
    }
    const buf = buildSubContractXlsxBuffer(repeated)
    const entries = readZipEntries(buf)
    const media = [...entries.keys()].filter((k) => k.startsWith('xl/media/'))
    expect(media).toHaveLength(1)
    const drawing = entries.get('xl/drawings/drawing1.xml')?.toString('utf8') ?? ''
    expect(drawing.match(/<xdr:twoCellAnchor/g)).toHaveLength(3)
    expect(drawing.match(/r:embed="rId1"/g)).toHaveLength(3)
  })

  it('系统合同金额与明细合计不一致时明确提示', () => {
    const buf = buildSubContractXlsxBuffer({ ...model, amount: 99999 })
    const sheet =
      readZipEntries(buf).get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
    expect(sheet).toContain('与明细合计不一致')
  })
})
