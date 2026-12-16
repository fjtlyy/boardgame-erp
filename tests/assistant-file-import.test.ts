import { deflateRawSync } from 'node:zlib'

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  buildFailureCsv,
  detectEntity,
  importPermissionDenial,
  looksLikeInvoiceText,
  mapHeaders,
  parseCsv,
  parseImportDate,
  parseSpreadsheetMl,
  validateImportBatch,
  validateImportFile,
  validateImportRows,
} from '@/lib/assistant-file-import'
import {
  extractDocxText,
  extractTableRows,
  extractXlsxRows,
} from '@/server/assistant-file-import'

const TODAY = '2026-12-16'

/** 构造最小 ZIP（deflate），供 xlsx/docx 解析测试；解析器不校验 CRC。 */
function makeZip(entries: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name)
    const raw = Buffer.from(content)
    const compressed = deflateRawSync(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, compressed)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + compressed.length
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]))
}

describe('文件类型校验', () => {
  it('发票图片 JPG 走 AI 提取分流，GIF 明确拒绝并引导', () => {
    const r = validateImportFile({
      fileName: '发票照片.jpg', mimeType: 'image/jpeg', sizeBytes: 100,
      head: new Uint8Array([0xff, 0xd8, 0xff]),
    })
    expect(r).toEqual({ ok: true, kind: 'image', extension: 'jpg' })
    const gif = validateImportFile({
      fileName: '发票照片.gif', mimeType: 'image/gif', sizeBytes: 100,
      head: new TextEncoder().encode('GIF89a'),
    })
    expect(gif.ok).toBe(false)
    if (!gif.ok) expect(gif.error).toContain('JPG/PNG/WebP')
  })

  it('扩展名与魔数不符拒绝', () => {
    const r = validateImportFile({
      fileName: 'fake.pdf', mimeType: 'application/pdf', sizeBytes: 100,
      head: new TextEncoder().encode('not a pdf'),
    })
    expect(r.ok).toBe(false)
  })

  it('超限与批量上限报错', () => {
    const r = validateImportFile({
      fileName: 'big.xlsx', mimeType: '', sizeBytes: 11 * 1024 * 1024,
      head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    })
    expect(r.ok).toBe(false)
    expect(validateImportBatch(Array.from({ length: 11 }, (_, i) => ({ fileName: `${i}.csv`, sizeBytes: 1 })))).toContain('最多')
    expect(validateImportBatch([{ fileName: 'a.csv', sizeBytes: 31 * 1024 * 1024 }])).toContain('总上限')
  })
})

describe('分流识别', () => {
  it('电子发票文本识别，合同文本不误判', () => {
    expect(looksLikeInvoiceText('增值税专用发票 发票号码 12345678 开票日期 2026-12-01 价税合计 ¥100')).toBe(true)
    expect(looksLikeInvoiceText('销售合同 甲方订购卡牌 1000 套，交货日期下月')).toBe(false)
  })

  it('权限：收付款/发票仅管理员，客户供应商订单登录可导入', () => {
    expect(importPermissionDenial('payment', false)).toContain('管理员')
    expect(importPermissionDenial('invoice', false)).toContain('管理员')
    expect(importPermissionDenial('payment', true)).toBeNull()
    expect(importPermissionDenial('customer', false)).toBeNull()
    expect(importPermissionDenial('order', false)).toBeNull()
  })
})

describe('表格解析', () => {
  it('CSV 引号/逗号/空行', () => {
    const rows = parseCsv('客户编码,客户名称,备注\nC001,"示例,客户","含""引号"""\n\nC002,乙客户,')
    expect(rows).toEqual([
      ['客户编码', '客户名称', '备注'],
      ['C001', '示例,客户', '含"引号"'],
      ['C002', '乙客户', ''],
    ])
  })

  it('xlsx 共享字符串与数字单元格', () => {
    const xlsx = makeZip({
      'xl/sharedStrings.xml':
        '<sst><si><t>客户编码</t></si><si><t>客户名称</t></si><si><t>C001</t></si><si><t>示例客户</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData>' +
        '<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>42</v></c></row>' +
        '</sheetData></worksheet>',
    })
    expect(extractXlsxRows(xlsx)).toEqual([
      ['客户编码', '客户名称'],
      ['C001', '示例客户', '42'],
    ])
  })

  it('docx 段落文本抽取', () => {
    const docx = makeZip({
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>给示例客户创建订单</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>游戏名称：示例游戏，1000套</w:t></w:r></w:p></w:body></w:document>',
    })
    expect(extractDocxText(docx)).toContain('游戏名称：示例游戏，1000套')
  })

  it('SpreadsheetML .xls 解析；二进制 .xls 引导另存', () => {
    const xml =
      '<?xml version="1.0"?><Workbook><Worksheet><Table>' +
      '<Row><Cell><Data ss:Type="String">编码</Data></Cell><Cell><Data ss:Type="String">名称</Data></Cell></Row>' +
      '<Row><Cell><Data ss:Type="String">S001</Data></Cell><Cell><Data ss:Type="String">示例供应商</Data></Cell></Row>' +
      '</Table></Worksheet></Workbook>'
    expect(parseSpreadsheetMl(xml)).toEqual([['编码', '名称'], ['S001', '示例供应商']])
    expect(() =>
      extractTableRows('xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3])),
    ).toThrow('另存为 .xlsx')
  })
})

describe('表头映射与实体识别', () => {
  it('客户表识别且编码不被名称抢列', () => {
    const headers = ['客户编码', '客户名称', '联系人', '邮箱']
    const d = detectEntity(headers)
    expect(d.entity).toBe('customer')
    expect(d.mapping).toMatchObject({ code: 0, name: 1, contactPerson: 2, email: 3 })
  })

  it('收付款表识别', () => {
    const d = detectEntity(['方向', '客户', '金额', '收付日期', '流水号'])
    expect(d.entity).toBe('payment')
    expect(d.mapping).toMatchObject({ direction: 0, partyName: 1, amount: 2, paidOn: 3 })
  })

  it('订单表识别', () => {
    const d = detectEntity(['客户', '游戏名称', '套数', '金额', '预计出货日'])
    expect(d.entity).toBe('order')
  })

  it('手动映射覆盖', () => {
    const mapping = mapHeaders('supplier', ['编号', '公司', '税号'])
    expect(mapping.code).toBe(0)
    expect(mapping.taxRegistrationNo).toBe(2)
  })
})

describe('行校验与重复', () => {
  it('客户行：缺失/邮箱错误/文件内重复', () => {
    const rows = validateImportRows(
      'customer',
      [
        ['C001', '甲客户', 'bad-email'],
        ['C001', '甲客户副本', 'a@example.com'],
        ['', '无编码客户', ''],
      ],
      { code: 0, name: 1, email: 2 },
      TODAY,
    )
    expect(rows[0].errors.join()).toContain('邮箱')
    expect(rows[1].duplicateInFile).toBe(true)
    expect(rows[2].errors.join()).toContain('缺少客户编码')
  })

  it('收付款行：方向/金额/未来日期/Excel 序列日期', () => {
    const rows = validateImportRows(
      'payment',
      [
        ['收款', '甲客户', '1,000.50', 'USD', '2026-12-01'],
        ['付款', '乙供应商', '-5', 'CNY', '2027-01-01'],
        ['in', '甲客户', '100', '', '46288'],
      ],
      { direction: 0, partyName: 1, amount: 2, currency: 3, paidOn: 4 },
      TODAY,
    )
    expect(rows[0].errors).toEqual([])
    expect(rows[0].values.direction).toBe('in')
    expect(rows[1].errors.join()).toContain('金额')
    expect(rows[1].errors.join()).toContain('未来日期')
    expect(rows[2].values.paidOn).toBe(parseImportDate('46288'))
    expect(rows[2].values.currency).toBe('CNY')
  })

  it('供应商类别中文映射与未知类别报错', () => {
    const rows = validateImportRows(
      'supplier',
      [
        ['S001', '甲印刷', '印刷厂'],
        ['S002', '乙公司', '外星类别'],
      ],
      { code: 0, name: 1, category: 2 },
      TODAY,
    )
    expect(rows[0].values.category).toBe('printing')
    expect(rows[1].errors.join()).toContain('类别')
  })

  it('订单行套数校验', () => {
    const rows = validateImportRows(
      'order',
      [['甲客户', '示例游戏', '1,000套'], ['甲客户', '另一游戏', 'abc']],
      { customerName: 0, productName: 1, sets: 2 },
      TODAY,
    )
    expect(rows[0].values.sets).toBe('1000')
    expect(rows[1].errors.join()).toContain('套数')
  })

  it('失败行 CSV 带原因', () => {
    const csv = buildFailureCsv(['编码', '名称'], [{ cells: ['C001', '甲'], reason: '重复' }])
    expect(csv).toContain('失败原因')
    expect(csv).toContain('重复')
  })
})
