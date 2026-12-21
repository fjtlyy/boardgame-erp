import { describe, expect, it } from 'vitest'

import {
  buildXlsxBuffer,
  buildXlsxMultiBuffer,
  type XlsxWorkbookSpec,
} from '@/lib/xlsx-writer'

/** zip store（不压缩）条目读取：顺序扫描本地文件头 */
function readStoreEntries(buf: Buffer): Map<string, string> {
  const entries = new Map<string, string>()
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const size = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const start = offset + 30 + nameLen + extraLen
    entries.set(name, buf.subarray(start, start + size).toString('utf8'))
    offset = start + size
  }
  return entries
}

const spec = (sheetName: string): XlsxWorkbookSpec => ({
  sheetName,
  colWidths: [20, 20],
  rows: [{ cells: { 0: { value: '标题' }, 1: { value: 1 } } }],
  merges: ['A1:B1'],
  images: [],
  moneyFormat: '"￥"#,##0.00',
  printTitleRows: '$1:$1',
})

function expectWorksheetSchemaOrder(sheet: string) {
  // OOXML CT_Worksheet 元素顺序（本 writer 用到的子集）
  const order = [
    '<sheetPr>',
    '<dimension ',
    '<sheetViews>',
    '<cols>',
    '<sheetData>',
    '<mergeCells ',
    '<pageMargins ',
    '<pageSetup ',
    '<headerFooter>',
  ]
  const positions = order.map((tag) => sheet.indexOf(tag))
  positions.forEach((pos, i) => expect(pos, order[i]).toBeGreaterThanOrEqual(0))
  for (let i = 1; i < positions.length; i++) {
    expect(positions[i], `${order[i]} 应在 ${order[i - 1]} 之后`).toBeGreaterThan(positions[i - 1])
  }
  // 页脚居中是控制符 &C，不是 <C> 子标签
  expect(sheet).toContain('<oddFooter>&amp;C&amp;P / &amp;N</oddFooter>')
  expect(sheet).not.toContain('<oddFooter><C>')
}

describe('xlsx writer OOXML Schema 顺序', () => {
  it('单表：pageMargins 在 pageSetup 前，oddFooter 无 <C> 子标签', () => {
    const entries = readStoreEntries(buildXlsxBuffer(spec('合同')))
    expectWorksheetSchemaOrder(entries.get('xl/worksheets/sheet1.xml') ?? '')
  })

  it('多表打包：每张表都符合顺序', () => {
    const entries = readStoreEntries(buildXlsxMultiBuffer([spec('汇总'), spec('合同1')]))
    expectWorksheetSchemaOrder(entries.get('xl/worksheets/sheet1.xml') ?? '')
    expectWorksheetSchemaOrder(entries.get('xl/worksheets/sheet2.xml') ?? '')
  })

  it('styles 字体子元素顺序 name→b→color→sz', () => {
    const entries = readStoreEntries(buildXlsxBuffer(spec('合同')))
    const styles = entries.get('xl/styles.xml') ?? ''
    expect(styles).toContain(
      '<font><name val="Microsoft YaHei"/><b/><color rgb="FF232C57"/><sz val="16"/></font>',
    )
    expect(styles).not.toMatch(/<font><(sz|b|color)/)
  })
})
