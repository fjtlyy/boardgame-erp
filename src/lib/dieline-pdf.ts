/**
 * 1:1 矢量刀线 PDF（无第三方依赖）。
 *
 * 公司信息按用户要求固定，不提供界面编辑入口。
 * PDF 使用 Helvetica 英文标注，避免中文字体嵌入问题；
 * 刀线几何与 SVG/DXF 共用同一份参数，单位严格为 mm。
 */

import type {
  BoxDieline,
  CardDieline,
  DimensionAnnotation,
  Point,
  RigidBoxDieline,
  RigidBoxPart,
} from '@/lib/box-dieline'

export const HAOCHI_COMPANY = {
  brand: 'HAOCHI TRADING',
  company: 'Ningbo HaoChi Import & Export Trading Co., Ltd.',
  email: 'Cherry@HaochiTrading.com',
  phone: '+86 158 6753 5117',
  web: 'www.haochitrading.com',
} as const

const MM_TO_PT = 72 / 25.4
const pt = (mm: number) => Math.round(mm * MM_TO_PT * 100) / 100

type Rgb = readonly [number, number, number]
const COLORS = {
  title: [15, 23, 42] as Rgb,
  muted: [100, 116, 139] as Rgb,
  border: [203, 213, 225] as Rgb,
  bleed: [2, 132, 199] as Rgb,
  cut: [225, 29, 72] as Rgb,
  crease: [217, 119, 6] as Rgb,
  safe: [21, 128, 61] as Rgb,
  dim: [71, 85, 105] as Rgb,
  panel: [247, 251, 255] as Rgb,
  tint: [240, 249, 255] as Rgb,
  white: [255, 255, 255] as Rgb,
}

function ascii(text: string) {
  return text
    .replace(/展开总宽/g, 'Flat width')
    .replace(/展开总高/g, 'Flat height')
    .replace(/盖\+插舌/g, 'lid+tongue')
    .replace(/扣底/g, 'lock base')
    .replace(/包边/g, 'turn-in')
    .replace(/插舌/g, 'tongue')
    .replace(/×/g, 'x')
    .replace(/·/g, '|')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

class PdfPage {
  readonly widthMm: number
  readonly heightMm: number
  private ops: string[] = []

  constructor(widthMm: number, heightMm: number) {
    this.widthMm = widthMm
    this.heightMm = heightMm
  }

  private x(mm: number) {
    return pt(mm)
  }

  private y(mm: number) {
    return pt(this.heightMm - mm)
  }

  private color(rgb: Rgb, stroke: boolean) {
    const values = rgb.map((value) => Math.round((value / 255) * 1000) / 1000).join(' ')
    this.ops.push(`${values} ${stroke ? 'RG' : 'rg'}`)
  }

  line(x1: number, y1: number, x2: number, y2: number, rgb: Rgb, widthMm = 0.25, dash?: number[]) {
    this.color(rgb, true)
    this.ops.push(`${pt(widthMm)} w`)
    this.ops.push(dash ? `[${dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    this.ops.push(`${this.x(x1)} ${this.y(y1)} m ${this.x(x2)} ${this.y(y2)} l S`)
    this.ops.push('[] 0 d')
  }

  rect(
    x: number,
    y: number,
    width: number,
    height: number,
    options: { stroke?: Rgb; fill?: Rgb; widthMm?: number; dash?: number[] } = {},
  ) {
    if (options.fill) this.color(options.fill, false)
    if (options.stroke) this.color(options.stroke, true)
    this.ops.push(`${pt(options.widthMm ?? 0.25)} w`)
    this.ops.push(options.dash ? `[${options.dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    this.ops.push(
      `${this.x(x)} ${this.y(y + height)} ${pt(width)} ${pt(height)} re ${options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S'}`,
    )
    this.ops.push('[] 0 d')
  }

  roundedRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
    options: { stroke?: Rgb; fill?: Rgb; widthMm?: number; dash?: number[] } = {},
  ) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2))
    if (r === 0) return this.rect(x, y, width, height, options)
    const k = r * 0.5522847498
    if (options.fill) this.color(options.fill, false)
    if (options.stroke) this.color(options.stroke, true)
    this.ops.push(`${pt(options.widthMm ?? 0.25)} w`)
    this.ops.push(options.dash ? `[${options.dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    const path = [
      `${this.x(x + r)} ${this.y(y)} m`,
      `${this.x(x + width - r)} ${this.y(y)} l`,
      `${this.x(x + width - r + k)} ${this.y(y)} ${this.x(x + width)} ${this.y(y + r - k)} ${this.x(x + width)} ${this.y(y + r)} c`,
      `${this.x(x + width)} ${this.y(y + height - r)} l`,
      `${this.x(x + width)} ${this.y(y + height - r + k)} ${this.x(x + width - r + k)} ${this.y(y + height)} ${this.x(x + width - r)} ${this.y(y + height)} c`,
      `${this.x(x + r)} ${this.y(y + height)} l`,
      `${this.x(x + r - k)} ${this.y(y + height)} ${this.x(x)} ${this.y(y + height - r + k)} ${this.x(x)} ${this.y(y + height - r)} c`,
      `${this.x(x)} ${this.y(y + r)} l`,
      `${this.x(x)} ${this.y(y + r - k)} ${this.x(x + r - k)} ${this.y(y)} ${this.x(x + r)} ${this.y(y)} c`,
      'h',
      options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S',
    ]
    this.ops.push(path.join('\n'))
    this.ops.push('[] 0 d')
  }

  polygon(
    points: Point[],
    offsetX: number,
    offsetY: number,
    options: { stroke?: Rgb; fill?: Rgb; widthMm?: number; dash?: number[] } = {},
  ) {
    if (!points.length) return
    if (options.fill) this.color(options.fill, false)
    if (options.stroke) this.color(options.stroke, true)
    this.ops.push(`${pt(options.widthMm ?? 0.25)} w`)
    this.ops.push(options.dash ? `[${options.dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    const path = points.map((point, index) => {
      const command = index === 0 ? 'm' : 'l'
      return `${this.x(offsetX + point.x)} ${this.y(offsetY + point.y)} ${command}`
    })
    path.push('h', options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S')
    this.ops.push(path.join('\n'))
    this.ops.push('[] 0 d')
  }

  text(
    value: string,
    x: number,
    y: number,
    options: { size?: number; bold?: boolean; color?: Rgb; align?: 'left' | 'center' | 'right' } = {},
  ) {
    const size = options.size ?? 8
    const clean = ascii(value)
    const approxWidthMm = (clean.length * size * 0.52) / MM_TO_PT
    const startX =
      options.align === 'center' ? x - approxWidthMm / 2 : options.align === 'right' ? x - approxWidthMm : x
    this.color(options.color ?? COLORS.title, false)
    this.ops.push(
      `BT /${options.bold ? 'F2' : 'F1'} ${size} Tf ${this.x(startX)} ${this.y(y)} Td (${clean}) Tj ET`,
    )
  }

  content() {
    return this.ops.join('\n')
  }
}

function buildPdf(pages: PdfPage[]) {
  const objects: string[] = []
  const add = (body: string) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const boldFontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const pageIds: number[] = []

  for (const page of pages) {
    const content = page.content()
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] ` +
        `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldFontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Blob([pdf], { type: 'application/pdf' })
}

function headerFooter(page: PdfPage, title: string, subtitle: string, pageLabel: string) {
  const margin = 14
  page.text(`${HAOCHI_COMPANY.brand} | OEM/ODM BOARD GAMES & PACKAGING`, margin, 13, {
    size: 8,
    bold: true,
    color: COLORS.muted,
  })
  page.text(title, margin, 20, { size: 15, bold: true })
  page.text(subtitle, margin, 26, { size: 8.5, color: COLORS.muted })
  page.text('SCALE 1:1 (ACTUAL SIZE)', page.widthMm - margin, 18, {
    size: 10,
    bold: true,
    color: COLORS.cut,
    align: 'right',
  })
  page.text('Print at 100% / Do Not Scale', page.widthMm - margin, 23.5, {
    size: 8,
    color: COLORS.muted,
    align: 'right',
  })
  page.text(pageLabel, page.widthMm - margin, 28, {
    size: 7.5,
    color: COLORS.muted,
    align: 'right',
  })
  page.line(margin, 30, page.widthMm - margin, 30, COLORS.border, 0.3)

  const footerY = page.heightMm - 20
  page.line(margin, footerY, page.widthMm - margin, footerY, COLORS.border, 0.3)
  page.text(HAOCHI_COMPANY.company, margin, footerY + 5.5, { size: 8.5, bold: true })
  page.text('OEM/ODM Board Game, Card & Rigid Box Manufacturer | Ningbo, China', margin, footerY + 10.5, {
    size: 7.5,
    color: COLORS.muted,
  })
  page.text(`Web: ${HAOCHI_COMPANY.web} | Tel/WhatsApp: ${HAOCHI_COMPANY.phone}`, page.widthMm - margin, footerY + 5.5, {
    size: 7.5,
    color: COLORS.dim,
    align: 'right',
  })
  page.text(`Email: ${HAOCHI_COMPANY.email} | (c) 2026 HaoChi Trading`, page.widthMm - margin, footerY + 10.5, {
    size: 7.5,
    color: COLORS.dim,
    align: 'right',
  })
}

function calibrationRuler(page: PdfPage, x: number, y: number) {
  page.line(x, y, x + 100, y, COLORS.title, 0.35)
  for (let i = 0; i <= 10; i++) {
    const tickX = x + i * 10
    page.line(tickX, y, tickX, y - (i % 5 === 0 ? 4 : 2.5), COLORS.title, 0.25)
    if (i % 5 === 0) page.text(`${i * 10}`, tickX, y + 4.5, { size: 6.5, align: 'center', color: COLORS.dim })
  }
  page.text('100 mm calibration ruler', x + 108, y + 1, { size: 7.5, color: COLORS.dim })
}

function drawDimension(page: PdfPage, dim: DimensionAnnotation, offsetX: number, offsetY: number) {
  const x1 = offsetX + dim.from.x
  const y1 = offsetY + dim.from.y
  const x2 = offsetX + dim.to.x
  const y2 = offsetY + dim.to.y
  page.line(x1, y1, x2, y2, COLORS.dim, 0.18)
  const tick = 2
  if (dim.orientation === 'horizontal') {
    page.line(x1, y1 - tick, x1, y1 + tick, COLORS.dim, 0.18)
    page.line(x2, y2 - tick, x2, y2 + tick, COLORS.dim, 0.18)
    page.text(dim.label, (x1 + x2) / 2, y1 - 2.2, { size: 7, bold: true, align: 'center', color: COLORS.dim })
  } else {
    page.line(x1 - tick, y1, x1 + tick, y1, COLORS.dim, 0.18)
    page.line(x2 - tick, y2, x2 + tick, y2, COLORS.dim, 0.18)
    page.text(dim.label, x1 - 2.5, (y1 + y2) / 2, { size: 7, bold: true, align: 'right', color: COLORS.dim })
  }
}

type GenericDieline = {
  envelopeWidthMm: number
  envelopeHeightMm: number
  panels: BoxDieline['panels']
  cutOutline: Point[]
  bleedOutline?: Point[]
  creases: BoxDieline['creases']
  dimensions: DimensionAnnotation[]
}

function genericPage(
  dieline: GenericDieline,
  title: string,
  subtitle: string,
  pageLabel: string,
  specLines: string[],
  notes: string[],
) {
  const margin = 42
  const specWidth = 92
  const pageW = Math.max(297, Math.ceil(dieline.envelopeWidthMm + margin * 2 + specWidth + 18))
  const pageH = Math.max(210, Math.ceil(dieline.envelopeHeightMm + 118))
  const page = new PdfPage(pageW, pageH)
  headerFooter(page, title, subtitle, pageLabel)

  const offsetX = margin
  const offsetY = 62
  for (const panel of dieline.panels) {
    page.rect(offsetX + panel.x, offsetY + panel.y, panel.widthMm, panel.heightMm, {
      fill: panel.kind === 'glue' ? [232, 247, 238] : COLORS.panel,
    })
    if (panel.widthMm >= 24 && panel.heightMm >= 12) {
      page.text(panel.code.replace(/_/g, ' ').toUpperCase(), offsetX + panel.x + panel.widthMm / 2, offsetY + panel.y + panel.heightMm / 2, {
        size: 6.5,
        align: 'center',
        color: COLORS.dim,
      })
    }
  }
  if (dieline.bleedOutline) {
    page.polygon(dieline.bleedOutline, offsetX, offsetY, { stroke: COLORS.bleed, widthMm: 0.3 })
  }
  page.polygon(dieline.cutOutline, offsetX, offsetY, { stroke: COLORS.cut, widthMm: 0.35 })
  for (const crease of dieline.creases) {
    page.line(
      offsetX + crease.from.x,
      offsetY + crease.from.y,
      offsetX + crease.to.x,
      offsetY + crease.to.y,
      COLORS.crease,
      0.28,
      [2.5, 1.5],
    )
  }
  for (const dim of dieline.dimensions) drawDimension(page, dim, offsetX, offsetY)

  const specX = pageW - 14 - specWidth
  let y = 44
  page.text('SPECIFICATIONS', specX, y, { size: 10, bold: true })
  y += 3
  page.line(specX, y, specX + specWidth, y, COLORS.title, 0.3)
  for (const line of specLines) {
    y += 6.5
    page.text(line, specX, y, { size: 8, color: COLORS.dim })
  }
  y += 10
  page.text('LINE LEGEND', specX, y, { size: 10, bold: true })
  y += 3
  page.line(specX, y, specX + specWidth, y, COLORS.title, 0.3)
  const legend: Array<[string, Rgb, number[] | undefined]> = [
    ['Bleed line', COLORS.bleed, undefined],
    ['Cut / die-line', COLORS.cut, undefined],
    ['Crease / fold', COLORS.crease, [2.5, 1.5]],
    ['Dimension', COLORS.dim, undefined],
  ]
  for (const [label, color, dash] of legend) {
    y += 7
    page.line(specX, y - 1, specX + 18, y - 1, color, 0.4, dash)
    page.text(label, specX + 22, y, { size: 8, color: COLORS.dim })
  }
  y += 12
  page.text('PRE-PRESS NOTES', specX, y, { size: 10, bold: true })
  y += 3
  page.line(specX, y, specX + specWidth, y, COLORS.title, 0.3)
  for (const note of notes) {
    const words = note.split(' ')
    let line = ''
    for (const word of words) {
      if (`${line} ${word}`.trim().length > 52 && line) {
        y += 5
        page.text(line, specX, y, { size: 7.4, color: COLORS.dim })
        line = word
      } else {
        line = `${line} ${word}`.trim()
      }
    }
    if (line) {
      y += 5
      page.text(line, specX, y, { size: 7.4, color: COLORS.dim })
    }
    y += 2
  }

  calibrationRuler(page, 14, pageH - 28)
  return page
}

const BOX_TITLES: Record<BoxDieline['boxType'], string> = {
  tuck_end: 'TUCK-END BOX',
  lock_bottom: 'LOCK-BOTTOM BOX',
  mailer: 'MAILER BOX',
}

export function boxDielineToPdf(dieline: BoxDieline) {
  const page = genericPage(
    dieline,
    `${BOX_TITLES[dieline.boxType]} DIE-LINE: ${dieline.lengthMm} x ${dieline.widthMm} x ${dieline.heightMm} mm`,
    `Finished size: ${dieline.lengthMm} x ${dieline.widthMm} x ${dieline.heightMm} mm | Flat size: ${dieline.envelopeWidthMm} x ${dieline.envelopeHeightMm} mm | Units: mm`,
    'Page 1 of 1',
    [
      `Finished size: ${dieline.lengthMm} x ${dieline.widthMm} x ${dieline.heightMm} mm`,
      `Flat cut size: ${dieline.envelopeWidthMm} x ${dieline.envelopeHeightMm} mm`,
      `Board / paper thickness: ${dieline.thicknessMm} mm`,
      `Glue flap: ${dieline.glueFlapMm} mm`,
      `Tongue: ${dieline.tongueMm} mm`,
      `Net area: ${dieline.netAreaM2.toFixed(4)} m2`,
    ],
    [
      'Preview template only. Confirm glue flap, tongue, dust flaps and lock allowance with the factory before production.',
      'Keep artwork inside safe margins and extend background color beyond trim where required.',
      'Export final artwork in CMYK at 300 DPI with fonts outlined. Keep die-line on a separate non-printing spot-color layer.',
    ],
  )
  return buildPdf([page])
}

function rigidPage(rigid: RigidBoxDieline, part: RigidBoxPart, pageLabel: string) {
  const isLid = part.part === 'lid'
  return genericPage(
    part,
    `TWO-PIECE RIGID BOX DIE-LINE: ${isLid ? 'LID / TOP WRAP' : 'BASE / BOTTOM WRAP'}`,
    `Finished ${isLid ? 'lid' : 'base'} size: ${part.lengthMm} x ${part.widthMm} x ${part.heightMm} mm | Flat wrap: ${part.envelopeWidthMm} x ${part.envelopeHeightMm} mm | Units: mm`,
    pageLabel,
    [
      `Finished size: ${part.lengthMm} x ${part.widthMm} x ${part.heightMm} mm`,
      `Flat wrap cut: ${part.envelopeWidthMm} x ${part.envelopeHeightMm} mm`,
      `With bleed: ${part.envelopeWidthMm + part.bleedMm * 2} x ${part.envelopeHeightMm + part.bleedMm * 2} mm`,
      `Greyboard: ${rigid.boardThicknessMm} mm`,
      `Turn-in / tab: ${part.turnInMm} / ${part.tabMm} mm`,
      `Sliding clearance: ${rigid.clearancePerSideMm} mm per side`,
      'Wrap paper: 157 gsm C1S art paper (confirm)',
    ],
    [
      'Wrap-paper template only. Greyboard core and V-groove cutting are not included and must be confirmed by the factory.',
      `Extend background artwork across all ${part.turnInMm} mm turn-ins and out to the blue bleed line.`,
      'Keep logos, titles and barcodes at least 3 mm from fold lines.',
      'Check side-wall orientation. Back wall artwork is rotated 180 degrees in the flat layout.',
      'Export final artwork in CMYK at 300 DPI with fonts outlined. Keep die-line on a separate non-printing spot-color layer.',
    ],
  )
}

export function rigidBoxToPdf(rigid: RigidBoxDieline) {
  return buildPdf([rigidPage(rigid, rigid.lid, 'Page 1 of 2'), rigidPage(rigid, rigid.base, 'Page 2 of 2')])
}

export function cardToPdf(card: CardDieline) {
  const pageW = Math.max(210, Math.ceil(card.bleedWidthMm + 76))
  const pageH = Math.max(297, Math.ceil(card.bleedHeightMm + 178))
  const page = new PdfPage(pageW, pageH)
  headerFooter(
    page,
    `CARD DIE-LINE TEMPLATE: ${card.widthMm} x ${card.heightMm} mm (R${card.radiusMm})`,
    `Sheet: ${pageW} x ${pageH} mm | Units: Millimeters (mm)`,
    'Page 1 of 1',
  )
  const cx = pageW / 2
  const cy = 34 + (pageH - 148) / 2
  const bleedX = cx - card.bleedWidthMm / 2
  const bleedY = cy - card.bleedHeightMm / 2
  const trimX = cx - card.widthMm / 2
  const trimY = cy - card.heightMm / 2
  const safeX = cx - card.safeWidthMm / 2
  const safeY = cy - card.safeHeightMm / 2

  page.roundedRect(bleedX, bleedY, card.bleedWidthMm, card.bleedHeightMm, card.bleedRadiusMm, {
    fill: COLORS.tint,
    stroke: COLORS.bleed,
    widthMm: 0.3,
  })
  page.roundedRect(trimX, trimY, card.widthMm, card.heightMm, card.radiusMm, {
    fill: COLORS.white,
    stroke: COLORS.cut,
    widthMm: 0.35,
  })
  page.roundedRect(safeX, safeY, card.safeWidthMm, card.safeHeightMm, card.safeRadiusMm, {
    stroke: COLORS.safe,
    widthMm: 0.28,
    dash: [1.8, 1.2],
  })
  page.line(trimX, cy, trimX + card.widthMm, cy, COLORS.border, 0.18, [2, 1.5])
  page.line(cx, trimY, cx, trimY + card.heightMm, COLORS.border, 0.18, [2, 1.5])
  page.text('LIVE / SAFE AREA', cx, cy - 5, { size: 9, bold: true, align: 'center', color: COLORS.safe })
  page.text(`${card.safeWidthMm} x ${card.safeHeightMm} mm`, cx, cy, { size: 8, align: 'center' })
  page.text(`TRIM: ${card.widthMm} x ${card.heightMm} (R${card.radiusMm})`, cx, cy + 5, {
    size: 8,
    bold: true,
    align: 'center',
    color: COLORS.cut,
  })
  page.text(`BLEED: ${card.bleedWidthMm} x ${card.bleedHeightMm} mm`, cx, cy + 10, {
    size: 8,
    align: 'center',
    color: COLORS.bleed,
  })

  const cropGap = card.bleedMm + 3
  const cropLen = 5
  for (const [x, y, dx, dy] of [
    [trimX, trimY - cropGap, 0, -cropLen],
    [trimX - cropGap, trimY, -cropLen, 0],
    [trimX + card.widthMm, trimY - cropGap, 0, -cropLen],
    [trimX + card.widthMm + cropGap, trimY, cropLen, 0],
    [trimX, trimY + card.heightMm + cropGap, 0, cropLen],
    [trimX - cropGap, trimY + card.heightMm, -cropLen, 0],
    [trimX + card.widthMm, trimY + card.heightMm + cropGap, 0, cropLen],
    [trimX + card.widthMm + cropGap, trimY + card.heightMm, cropLen, 0],
  ] as const) {
    page.line(x, y, x + dx, y + dy, COLORS.title, 0.2)
  }
  drawDimension(
    page,
    {
      from: { x: trimX, y: trimY - cropGap - cropLen - 5 },
      to: { x: trimX + card.widthMm, y: trimY - cropGap - cropLen - 5 },
      label: `${card.widthMm} mm`,
      orientation: 'horizontal',
    },
    0,
    0,
  )
  drawDimension(
    page,
    {
      from: { x: trimX + card.widthMm + cropGap + cropLen + 6, y: trimY },
      to: { x: trimX + card.widthMm + cropGap + cropLen + 6, y: trimY + card.heightMm },
      label: `${card.heightMm} mm`,
      orientation: 'vertical',
    },
    0,
    0,
  )

  let y = pageH - 104
  page.text('DIE-LINE SPECIFICATIONS & LEGEND', 16, y, { size: 10, bold: true })
  y += 3
  page.line(16, y, pageW - 16, y, COLORS.title, 0.3)
  const rows: Array<[string, string, Rgb]> = [
    ['Bleed line', `${card.bleedWidthMm} x ${card.bleedHeightMm} mm, R${card.bleedRadiusMm}`, COLORS.bleed],
    ['Cut / trim line', `${card.widthMm} x ${card.heightMm} mm, R${card.radiusMm}`, COLORS.cut],
    ['Safe area', `${card.safeWidthMm} x ${card.safeHeightMm} mm, R${card.safeRadiusMm}`, COLORS.safe],
  ]
  for (const [label, value, color] of rows) {
    y += 7
    page.line(16, y - 1, 34, y - 1, color, 0.4, label === 'Safe area' ? [1.8, 1.2] : undefined)
    page.text(label, 38, y, { size: 8.5, bold: true })
    page.text(value, 82, y, { size: 8.5, color: COLORS.dim })
  }
  y += 11
  page.text('PRE-PRESS PREPARATION GUIDELINES', 16, y, { size: 10, bold: true })
  const notes = [
    `Extend background artwork ${card.bleedMm} mm beyond trim on every side.`,
    `Keep text, logos and important graphics inside the safe area (${card.safeMm} mm from trim).`,
    'Export print-ready artwork in CMYK at 300 DPI with fonts outlined.',
    'Keep the die-line on a separate non-printing spot-color layer in the final artwork file.',
    'Confirm the corner radius against the existing card die before production.',
  ]
  for (const note of notes) {
    y += 6
    page.text(`- ${note}`, 16, y, { size: 8, color: COLORS.dim })
  }
  calibrationRuler(page, 16, pageH - 28)
  return buildPdf([page])
}
