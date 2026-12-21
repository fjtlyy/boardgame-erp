import { createHash } from 'node:crypto'

/**
 * 最小 XLSX（OOXML）写入器：项目无 xlsx/exceljs 依赖，现有 Excel 导出是
 * SpreadsheetML（.xls）且无法嵌入图片。合同 Excel 需要真实图片、公式与
 * 数值单元格，故手写工作簿（单表/多表）：zip 以 store（不压缩）方式打包，
 * 图片原字节嵌入 xl/media，公式带缓存值并要求打开时重算。
 * 仅支持合同导出所需的子集：合并、样式、公式、图片锚定、打印设置。
 */

export type XlsxImageType = 'png' | 'jpg' | 'gif' | 'bmp'

export type XlsxCell = {
  value?: string | number | null
  /** 不带等号的公式，如 ROUND(D7*F7,2)；value 为缓存结果 */
  formula?: string
  style?: number
}

export type XlsxRow = {
  /** 行高（pt）；给出后锁定（customHeight），图片行不被自动撑高改动 */
  height?: number
  cells: Record<number, XlsxCell>
}

export type XlsxImage = {
  data: Buffer
  type: XlsxImageType
  /** 锚定单元格（0 基列/行）与单元格内偏移（EMU） */
  col: number
  row: number
  offsetXEmu: number
  offsetYEmu: number
  widthEmu: number
  heightEmu: number
  alt: string
}

export type XlsxWorkbookSpec = {
  sheetName: string
  colWidths: number[]
  rows: XlsxRow[]
  merges: string[]
  images: XlsxImage[]
  /** 金额数字格式，如 "￥"#,##0.00 */
  moneyFormat: string
  /** 重复打印行，如 $5:$6 */
  printTitleRows?: string
}

/** 样式索引，与 stylesXml 的 cellXfs 顺序一一对应 */
export const XLSX_STYLE = {
  default: 0,
  title: 1,
  bold: 2,
  wrapTop: 3,
  header: 4,
  borderWrapTop: 5,
  borderCenter: 6,
  qty: 7,
  money: 8,
  date: 9,
  totalMoney: 10,
  totalLabel: 11,
  right: 12,
  center: 13,
  mutedSmall: 14,
  boldRight: 15,
} as const

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** zip store 打包（无压缩），固定时间戳保证输出确定性 */
export function zipStore(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  // DOS 日期 1980-01-01，时间 00:00:00
  const dosDate = 0x21
  const dosTime = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x800, 6) // UTF-8 文件名
    local.writeUInt16LE(0, 8) // store
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuf, entry.data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += 30 + nameBuf.length + entry.data.length
  }
  const centralSize = centralParts.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, ...centralParts, eocd])
}

export function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

function stylesXml(moneyFormat: string): string {
  // CT_Font 子元素顺序：name, b, color, sz（严格 Schema 校验顺序，写反 Excel 报错修复）
  const font = (inner: string) => `<font><name val="Microsoft YaHei"/>${inner}</font>`
  const fonts = [
    font('<sz val="11"/>'),
    font('<b/><sz val="11"/>'),
    font('<b/><color rgb="FF232C57"/><sz val="16"/>'),
    font('<b/><color rgb="FFFFFFFF"/><sz val="11"/>'),
    font('<color rgb="FF5A657D"/><sz val="9"/>'),
  ]
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF232C57"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>',
  ]
  const thin = '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border>'
  const borders = ['<border/>', thin]
  // numFmtId：164 数量、165 金额、166 日期
  const xf = (
    fontId: number,
    fillId: number,
    borderId: number,
    numFmtId: number,
    alignment: string,
  ) =>
    `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment ${alignment}/></xf>`
  const cellXfs = [
    xf(0, 0, 0, 0, 'vertical="center"'), // 0 default
    xf(2, 0, 0, 0, 'horizontal="center" vertical="center"'), // 1 title
    xf(1, 0, 0, 0, 'vertical="center" wrapText="1"'), // 2 bold
    xf(0, 0, 0, 0, 'vertical="top" wrapText="1"'), // 3 wrapTop
    xf(3, 2, 1, 0, 'horizontal="center" vertical="center" wrapText="1"'), // 4 header
    xf(0, 0, 1, 0, 'vertical="top" wrapText="1"'), // 5 borderWrapTop
    xf(0, 0, 1, 0, 'horizontal="center" vertical="center" wrapText="1"'), // 6 borderCenter
    xf(0, 0, 1, 164, 'horizontal="center" vertical="center"'), // 7 qty
    xf(0, 0, 1, 165, 'horizontal="right" vertical="center"'), // 8 money
    xf(0, 0, 0, 166, 'horizontal="left" vertical="center"'), // 9 date
    xf(1, 3, 1, 165, 'horizontal="right" vertical="center"'), // 10 totalMoney
    xf(1, 3, 1, 0, 'horizontal="right" vertical="center"'), // 11 totalLabel
    xf(0, 0, 0, 0, 'horizontal="right" vertical="center" wrapText="1"'), // 12 right
    xf(0, 0, 0, 0, 'horizontal="center" vertical="center" wrapText="1"'), // 13 center
    xf(4, 0, 0, 0, 'vertical="center" wrapText="1"'), // 14 mutedSmall
    xf(1, 0, 0, 0, 'horizontal="right" vertical="center"'), // 15 boldRight
  ]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0"/><numFmt numFmtId="165" formatCode="${escapeXml(moneyFormat)}"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="${fonts.length}">${fonts.join('')}</fonts>
<fills count="${fills.length}">${fills.join('')}</fills>
<borders count="${borders.length}">${borders.join('')}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${cellXfs.length}">${cellXfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`
}

function cellXml(ref: string, cell: XlsxCell): string {
  const style = cell.style ? ` s="${cell.style}"` : ''
  if (cell.formula) {
    const cached = typeof cell.value === 'number' ? cell.value : 0
    return `<c r="${ref}"${style}><f>${escapeXml(cell.formula)}</f><v>${cached}</v></c>`
  }
  if (cell.value === null || cell.value === undefined || cell.value === '') {
    return `<c r="${ref}"${style}/>`
  }
  if (typeof cell.value === 'number') {
    return `<c r="${ref}"${style}><v>${cell.value}</v></c>`
  }
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`
}

function sheetXml(spec: XlsxWorkbookSpec): string {
  const cols = spec.colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')
  const rows = spec.rows
    .map((row, r) => {
      const cells = Object.entries(row.cells)
        .map(([col, cell]) => cellXml(`${columnName(Number(col))}${r + 1}`, cell))
        .join('')
      const height =
        row.height !== undefined ? ` ht="${row.height}" customHeight="1"` : ''
      return `<row r="${r + 1}"${height}>${cells}</row>`
    })
    .join('')
  const merges =
    spec.merges.length > 0
      ? `<mergeCells count="${spec.merges.length}">${spec.merges
          .map((m) => `<mergeCell ref="${m}"/>`)
          .join('')}</mergeCells>`
      : ''
  const lastCol = columnName(spec.colWidths.length - 1)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${lastCol}${spec.rows.length}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<cols>${cols}</cols>
<sheetData>${rows}</sheetData>
${merges}
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
<headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter>
${spec.images.length > 0 ? '<drawing r:id="rId1"/>' : ''}
</worksheet>`
}

function drawingXml(images: Array<XlsxImage & { relId: number }>): string {
  const anchors = images
    .map((img, i) => {
      const from = `<xdr:from><xdr:col>${img.col}</xdr:col><xdr:colOff>${img.offsetXEmu}</xdr:colOff><xdr:row>${img.row}</xdr:row><xdr:rowOff>${img.offsetYEmu}</xdr:rowOff></xdr:from>`
      const to = `<xdr:to><xdr:col>${img.col}</xdr:col><xdr:colOff>${img.offsetXEmu + img.widthEmu}</xdr:colOff><xdr:row>${img.row}</xdr:row><xdr:rowOff>${img.offsetYEmu + img.heightEmu}</xdr:rowOff></xdr:to>`
      return `<xdr:twoCellAnchor editAs="oneCell">${from}${to}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="产品图片${i + 1}" descr="${escapeXml(img.alt)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${img.relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${img.widthEmu}" cy="${img.heightEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`
}

const IMAGE_CONTENT_TYPES: Record<XlsxImageType, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
}

/** 多表工作簿：每表独立图片/打印标题，图片 media 全局编号不串表。 */
export function buildXlsxMultiBuffer(specs: XlsxWorkbookSpec[]): Buffer {
  if (specs.length === 0) throw new Error('工作簿至少需要一个工作表')
  const moneyFormat = specs[0].moneyFormat
  const imageExts = [...new Set(specs.flatMap((sp) => sp.images.map((i) => i.type)))]
  const sheetOverrides = specs
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('')
  const drawingOverrides = specs
    .map((sp, i) => sp.images.length > 0
      ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
      : '')
    .join('')
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${imageExts
    .map((ext) => `<Default Extension="${ext}" ContentType="${IMAGE_CONTENT_TYPES[ext]}"/>`)
    .join('')}<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetOverrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${drawingOverrides}</Types>`

  const definedNames = specs
    .map((sp, i) => sp.printTitleRows
      ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escapeXml(sp.sheetName)}'!${sp.printTitleRows}</definedName>`
      : '')
    .join('')
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${specs
    .map((sp, i) => `<sheet name="${escapeXml(sp.sheetName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('')}</sheets>${definedNames ? `<definedNames>${definedNames}</definedNames>` : ''}<calcPr fullCalcOnLoad="1"/></workbook>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${specs
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('')}<Relationship Id="rId${specs.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`

  const entries: Array<{ name: string; data: Buffer }> = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        'utf8',
      ),
    },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml(moneyFormat), 'utf8') },
  ]

  // 同一图片被多行/多表引用时只存一份 media（整套外发每行都借盒图，
  // 原样重复嵌入会把合同 Excel 撑到几十 MB，手机 Excel/WPS 打开报错）。
  const mediaByHash = new Map<string, string>()
  let mediaSeq = 0
  specs.forEach((spec, sheetIdx) => {
    const n = sheetIdx + 1
    entries.push({ name: `xl/worksheets/sheet${n}.xml`, data: Buffer.from(sheetXml(spec), 'utf8') })
    if (spec.images.length === 0) return
    const relIdByMedia = new Map<string, number>()
    const sheetMedia: Array<{ name: string; data: Buffer }> = []
    const imagesWithRel = spec.images.map((img) => {
      const hash = createHash('sha256').update(img.data).digest('hex') + img.type
      let name = mediaByHash.get(hash)
      if (!name) {
        name = `image${++mediaSeq}.${img.type}`
        mediaByHash.set(hash, name)
        sheetMedia.push({ name, data: img.data })
      }
      let relId = relIdByMedia.get(name)
      if (!relId) { relId = relIdByMedia.size + 1; relIdByMedia.set(name, relId) }
      return { ...img, relId, mediaName: name }
    })
    entries.push(
      {
        name: `xl/worksheets/_rels/sheet${n}.xml.rels`,
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${n}.xml"/></Relationships>`,
          'utf8',
        ),
      },
      { name: `xl/drawings/drawing${n}.xml`, data: Buffer.from(drawingXml(imagesWithRel), 'utf8') },
      {
        name: `xl/drawings/_rels/drawing${n}.xml.rels`,
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[...relIdByMedia.entries()]
            .map(
              ([name, relId]) =>
                `<Relationship Id="rId${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${name}"/>`,
            )
            .join('')}</Relationships>`,
          'utf8',
        ),
      },
      ...sheetMedia.map((m) => ({ name: `xl/media/${m.name}`, data: m.data })),
    )
  })

  return zipStore(entries)
}

export function buildXlsxBuffer(spec: XlsxWorkbookSpec): Buffer {
  return buildXlsxMultiBuffer([spec])
}
