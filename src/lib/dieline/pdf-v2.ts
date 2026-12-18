import { HAOCHI_COMPANY } from '@/lib/dieline-pdf'

import {
  DEFAULT_LAYER_OPTIONS,
  type DielineDocument,
  type DielineLayerOptions,
  type DielinePath,
  type DielinePathLayer,
  type DielineSheet,
  type PdfExportMode,
  type Point2D,
} from './types'

/**
 * 1:1 矢量刀线 PDF V2（零第三方依赖）。
 *
 * - 严格按 pt = mm * 72 / 25.4 输出真实物理 MediaBox；
 * - DieCut / Crease / Perforation / Bleed / Glue / Safe / Nick 使用 Separation 专色；
 * - 专色描边启用 overprint，并按 CUT/CREASE/... 输出 PDF OCG 图层；
 * - 圆角、圆孔、拇指扣圆弧与筹码桥位缺口使用真实矢量路径；
 * - 支持 annotated（固定公司信息+100mm标尺）与 production（纯生产刀线）。
 */

const MM_TO_PT = 72 / 25.4
const pt = (mm: number) => Math.round(mm * MM_TO_PT * 100) / 100

type Rgb = readonly [number, number, number]
const COLORS = {
  title: [15, 23, 42] as Rgb,
  muted: [100, 116, 139] as Rgb,
  border: [203, 213, 225] as Rgb,
  dim: [71, 85, 105] as Rgb,
  glueFill: [243, 232, 255] as Rgb,
  bleedFill: [240, 249, 255] as Rgb,
  guide: [100, 116, 139] as Rgb,
}

type SpotName =
  | 'CSCut'
  | 'CSCrease'
  | 'CSPerforation'
  | 'CSBleed'
  | 'CSGlue'
  | 'CSSafe'
  | 'CSNick'
  | 'CSMagnet'

type OcgName = 'CUT' | 'CREASE' | 'BLEED' | 'SAFE' | 'GLUE' | 'NICK' | 'GUIDE' | 'DIMENSION'

function ascii(text: string): string {
  return text
    .replace(/×/g, 'x')
    .replace(/·/g, '|')
    .replace(/Ø/g, 'DIA ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

function pdfTextHex(text: string): string {
  let hex = 'FEFF'
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase()
  }
  return `<${hex}>`
}

class PdfPageV2 {
  readonly widthMm: number
  readonly heightMm: number
  trimBoxMm: [number, number, number, number]
  bleedBoxMm: [number, number, number, number]
  private ops: string[] = []

  constructor(widthMm: number, heightMm: number) {
    this.widthMm = widthMm
    this.heightMm = heightMm
    this.trimBoxMm = [0, 0, widthMm, heightMm]
    this.bleedBoxMm = [0, 0, widthMm, heightMm]
  }

  private x(mm: number) {
    return pt(mm)
  }

  private y(mm: number) {
    return pt(this.heightMm - mm)
  }

  private rgb(rgb: Rgb, stroke: boolean) {
    const v = rgb.map((c) => Math.round((c / 255) * 1000) / 1000).join(' ')
    this.ops.push(`/GSNormal gs ${v} ${stroke ? 'RG' : 'rg'}`)
  }

  private spotStroke(csName: SpotName) {
    this.ops.push(`/GSOverprint gs /${csName} CS 1 SCN`)
  }

  layer(name: OcgName, draw: () => void) {
    this.ops.push(`/OC /OC${name} BDC`)
    draw()
    this.ops.push('EMC')
  }

  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    stroke: Rgb | SpotName,
    widthMm = 0.25,
    dash?: number[],
  ) {
    if (typeof stroke === 'string') this.spotStroke(stroke)
    else this.rgb(stroke, true)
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
    options: {
      stroke?: Rgb | SpotName
      fill?: Rgb
      widthMm?: number
      dash?: number[]
    } = {},
  ) {
    if (options.fill) this.rgb(options.fill, false)
    if (options.stroke) {
      if (typeof options.stroke === 'string') this.spotStroke(options.stroke)
      else this.rgb(options.stroke, true)
    }
    this.ops.push(`${pt(options.widthMm ?? 0.25)} w`)
    this.ops.push(options.dash ? `[${options.dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    this.ops.push(
      `${this.x(x)} ${this.y(y + height)} ${pt(width)} ${pt(height)} re ${
        options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S'
      }`,
    )
    this.ops.push('[] 0 d')
  }

  roundedRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
    options: {
      stroke?: Rgb | SpotName
      fill?: Rgb
      widthMm?: number
      dash?: number[]
    } = {},
  ) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2))
    if (r === 0) return this.rect(x, y, width, height, options)
    const k = r * 0.5522847498
    if (options.fill) this.rgb(options.fill, false)
    if (options.stroke) {
      if (typeof options.stroke === 'string') this.spotStroke(options.stroke)
      else this.rgb(options.stroke, true)
    }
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

  circle(
    cx: number,
    cy: number,
    r: number,
    options: { stroke?: Rgb | SpotName; widthMm?: number; dash?: number[] } = {},
  ) {
    this.roundedRect(cx - r, cy - r, r * 2, r * 2, r, options)
  }

  polygon(
    points: Point2D[],
    offsetX: number,
    offsetY: number,
    options: {
      stroke?: Rgb | SpotName
      fill?: Rgb
      widthMm?: number
      dash?: number[]
    } = {},
  ) {
    if (!points.length) return
    if (options.fill) this.rgb(options.fill, false)
    if (options.stroke) {
      if (typeof options.stroke === 'string') this.spotStroke(options.stroke)
      else this.rgb(options.stroke, true)
    }
    this.ops.push(`${pt(options.widthMm ?? 0.25)} w`)
    this.ops.push(options.dash ? `[${options.dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    const path = points.map(
      (p, idx) => `${this.x(offsetX + p.x)} ${this.y(offsetY + p.y)} ${idx === 0 ? 'm' : 'l'}`,
    )
    path.push('h', options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S')
    this.ops.push(path.join('\n'))
    this.ops.push('[] 0 d')
  }

  path(
    item: DielinePath,
    offsetX: number,
    offsetY: number,
    stroke: Rgb | SpotName,
    widthMm = 0.28,
    dash?: number[],
  ) {
    if (typeof stroke === 'string') this.spotStroke(stroke)
    else this.rgb(stroke, true)
    this.ops.push(`${pt(widthMm)} w`)
    this.ops.push(dash ? `[${dash.map(pt).join(' ')}] 0 d` : '[] 0 d')
    const ops: string[] = []
    const point = (p: Point2D) => `${this.x(offsetX + p.x)} ${this.y(offsetY + p.y)}`
    for (const command of item.commands) {
      if (command.type === 'move') {
        ops.push(`${point(command.point)} m`)
      } else if (command.type === 'line') {
        ops.push(`${point(command.point)} l`)
      } else if (command.type === 'close') {
        ops.push('h')
      } else {
        const direction = command.sweep === 'clockwise' ? 1 : -1
        let delta = direction * (command.endAngleDeg - command.startAngleDeg)
        delta = ((delta % 360) + 360) % 360
        if (delta === 0) delta = 360
        const segments = Math.max(1, Math.ceil(delta / 90))
        const step = (direction * delta) / segments
        for (let i = 0; i < segments; i++) {
          const a0 = ((command.startAngleDeg + step * i) * Math.PI) / 180
          const a1 = ((command.startAngleDeg + step * (i + 1)) * Math.PI) / 180
          const alpha = (4 / 3) * Math.tan((a1 - a0) / 4)
          const p0 = {
            x: command.center.x + command.radius * Math.cos(a0),
            y: command.center.y + command.radius * Math.sin(a0),
          }
          const p3 = {
            x: command.center.x + command.radius * Math.cos(a1),
            y: command.center.y + command.radius * Math.sin(a1),
          }
          const p1 = {
            x: p0.x - alpha * command.radius * Math.sin(a0),
            y: p0.y + alpha * command.radius * Math.cos(a0),
          }
          const p2 = {
            x: p3.x + alpha * command.radius * Math.sin(a1),
            y: p3.y - alpha * command.radius * Math.cos(a1),
          }
          ops.push(`${point(p1)} ${point(p2)} ${point(p3)} c`)
        }
      }
    }
    ops.push('S')
    this.ops.push(ops.join('\n'))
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
    this.rgb(options.color ?? COLORS.title, false)
    this.ops.push(
      `BT /${options.bold ? 'F2' : 'F1'} ${size} Tf ${this.x(startX)} ${this.y(y)} Td (${clean}) Tj ET`,
    )
  }

  content() {
    return this.ops.join('\n')
  }
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

function expandBounds(bounds: Bounds | null, x: number, y: number): Bounds {
  if (!bounds) return { minX: x, minY: y, maxX: x, maxY: y }
  return {
    minX: Math.min(bounds.minX, x),
    minY: Math.min(bounds.minY, y),
    maxX: Math.max(bounds.maxX, x),
    maxY: Math.max(bounds.maxY, y),
  }
}

function sheetBounds(sheet: DielineSheet, kind: 'cut' | 'bleed'): Bounds | null {
  let bounds: Bounds | null = null
  const polygons = kind === 'cut' ? sheet.cutPolygons : sheet.bleedPolygons
  for (const poly of polygons) for (const p of poly) bounds = expandBounds(bounds, p.x, p.y)
  for (const r of sheet.roundedRects.filter((item) => item.layer === (kind === 'cut' ? 'CUT' : 'BLEED'))) {
    bounds = expandBounds(bounds, r.x, r.y)
    bounds = expandBounds(bounds, r.x + r.width, r.y + r.height)
  }
  if (kind === 'cut') {
    for (const c of sheet.circles.filter((item) => item.layer === 'CUT' || item.layer === 'HOLE')) {
      bounds = expandBounds(bounds, c.cx - c.r, c.cy - c.r)
      bounds = expandBounds(bounds, c.cx + c.r, c.cy + c.r)
    }
    for (const path of sheet.paths ?? []) {
      if (path.layer !== 'CUT') continue
      for (const command of path.commands) {
        if (command.type === 'move' || command.type === 'line') {
          bounds = expandBounds(bounds, command.point.x, command.point.y)
        } else if (command.type === 'arc') {
          bounds = expandBounds(bounds, command.center.x - command.radius, command.center.y - command.radius)
          bounds = expandBounds(bounds, command.center.x + command.radius, command.center.y + command.radius)
        }
      }
    }
  }
  return bounds
}

export type DielinePdfPageSize = {
  partCode: string
  partName: string
  widthMm: number
  heightMm: number
}

export function dielinePdfPageSizes(
  doc: DielineDocument,
  mode: PdfExportMode = 'annotated',
): DielinePdfPageSize[] {
  return doc.sheets.map((sheet) => {
    const widthMm = mode === 'annotated' ? Math.max(240, sheet.widthMm + 80) : sheet.widthMm + 32
    const heightMm = sheet.heightMm + (mode === 'annotated' ? 66 : 28)
    return {
      partCode: sheet.partCode,
      partName: sheet.partName,
      widthMm: Math.round(widthMm * 100) / 100,
      heightMm: Math.round(heightMm * 100) / 100,
    }
  })
}

export function dielinePdfPreflight(
  doc: DielineDocument,
  mode: PdfExportMode,
  layers: DielineLayerOptions,
): string[] {
  const enabled = Object.entries(layers)
    .filter(([, value]) => value)
    .map(([key]) => key.toUpperCase())
  const sizes = dielinePdfPageSizes(doc, mode)
    .map((page) => `${page.partCode} ${page.widthMm}×${page.heightMm}mm`)
    .join('；')
  return [
    `模式：${mode === 'annotated' ? '标注说明版' : '纯生产刀线版'}；页数：${doc.sheets.length}`,
    `页面物理尺寸：${sizes}`,
    `启用图层：${enabled.join(' / ') || '无'}`,
    doc.warnings.length ? `工艺警告：${doc.warnings.length} 条，导出前请确认` : '工艺警告：无',
  ]
}

function buildPdfBlobV2(pages: PdfPageV2[], doc: DielineDocument, mode: PdfExportMode): Blob {
  const objects: string[] = []
  const add = (body: string) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = add('')
  const pagesId = add('')
  const infoId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const boldFontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const gsNormalId = add('<< /Type /ExtGState /OP false /op false /OPM 1 >>')
  const gsOverprintId = add('<< /Type /ExtGState /OP true /op true /OPM 1 >>')

  const spotDefs: Array<[SpotName, string, [number, number, number]]> = [
    ['CSCut', 'DieCut', [0.882, 0.114, 0.282]],
    ['CSCrease', 'Crease', [0.851, 0.467, 0.024]],
    ['CSPerforation', 'Perforation', [0.486, 0.227, 0.929]],
    ['CSBleed', 'Bleed', [0.008, 0.518, 0.78]],
    ['CSGlue', 'Glue', [0.576, 0.2, 0.918]],
    ['CSSafe', 'Safe', [0.082, 0.502, 0.239]],
    ['CSNick', 'Nick', [0.059, 0.463, 0.431]],
    ['CSMagnet', 'Magnet', [0.851, 0.467, 0.024]],
  ]
  const spotIds = new Map<SpotName, number>()
  for (const [resource, name, rgb] of spotDefs) {
    const fnId = add(`<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [${rgb.join(' ')}] /N 1 >>`)
    spotIds.set(resource, add(`[/Separation /${name} /DeviceRGB ${fnId} 0 R]`))
  }

  const ocgNames: OcgName[] = ['CUT', 'CREASE', 'BLEED', 'SAFE', 'GLUE', 'NICK', 'GUIDE', 'DIMENSION']
  const ocgIds = new Map<OcgName, number>()
  for (const name of ocgNames) {
    ocgIds.set(name, add(`<< /Type /OCG /Name (${name}) >>`))
  }

  const pageIds: number[] = []
  for (const page of pages) {
    const content = page.content()
    const contentId = add(`<< /Length ${new TextEncoder().encode(content).length} >>\nstream\n${content}\nendstream`)
    const colorSpaces = spotDefs
      .map(([resource]) => `/${resource} ${spotIds.get(resource)} 0 R`)
      .join(' ')
    const properties = ocgNames.map((name) => `/OC${name} ${ocgIds.get(name)} 0 R`).join(' ')
    const box = (values: [number, number, number, number]) =>
      `[${values.map((value) => pt(value)).join(' ')}]`
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] ` +
        `/CropBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] /TrimBox ${box(page.trimBoxMm)} /BleedBox ${box(page.bleedBoxMm)} ` +
        `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldFontId} 0 R >> ` +
        `/ColorSpace << ${colorSpaces} >> /Properties << ${properties} >> ` +
        `/ExtGState << /GSNormal ${gsNormalId} 0 R /GSOverprint ${gsOverprintId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }

  const ocgRefs = ocgNames.map((name) => `${ocgIds.get(name)} 0 R`).join(' ')
  objects[catalogId - 1] =
    `<< /Type /Catalog /Pages ${pagesId} 0 R /OCProperties << /OCGs [${ocgRefs}] ` +
    `/D << /Name (HaoChi Die-Line Layers) /BaseState /ON /ON [${ocgRefs}] /OFF [] /Order [${ocgRefs}] >> >> >>`
  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`
  const now = new Date()
  const pdfDate = `D:${now.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`
  objects[infoId - 1] =
    `<< /Title ${pdfTextHex(`${doc.titleZh} ${doc.titleEn} ${mode} 1:1`)} ` +
    `/Author ${pdfTextHex(HAOCHI_COMPANY.company)} /Creator (HaoChi Die-Line Studio) ` +
    `/Producer (HaoChi Die-Line Studio PDF V2) /Subject ${pdfTextHex(`${doc.finishedSizeLabel}; ${doc.flatSizeLabel}`)} ` +
    `/Keywords ${pdfTextHex(`dieline,${doc.templateId},DieCut,Crease,Bleed,1:1`)} ` +
    `/CreationDate (${pdfDate}) /ModDate (${pdfDate}) >>`

  const chunks = ['%PDF-1.5\n']
  const offsets: number[] = [0]
  let bytes = chunks[0].length
  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytes)
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
    chunks.push(entry)
    bytes += new TextEncoder().encode(entry).length
  }
  const xrefPos = bytes
  chunks.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`,
  )
  return new Blob(chunks, { type: 'application/pdf' })
}

const PATH_SPOT: Record<DielinePathLayer, SpotName | Rgb> = {
  CUT: 'CSCut',
  CREASE: 'CSCrease',
  PERFORATION: 'CSPerforation',
  BLEED: 'CSBleed',
  SAFE: 'CSSafe',
  GLUE: 'CSGlue',
  GUIDE: COLORS.guide,
}

export function dielineDocToPdf(
  doc: DielineDocument,
  options: { mode?: PdfExportMode; layers?: DielineLayerOptions } = {},
): Blob {
  const mode = options.mode ?? 'annotated'
  const layers = options.layers ?? DEFAULT_LAYER_OPTIONS
  const dateStr = new Date().toISOString().slice(0, 10)

  const pages = doc.sheets.map((sheet, idx) => {
    const size = dielinePdfPageSizes(doc, mode)[idx]
    const pageW = size.widthMm
    const pageH = size.heightMm
    const ox = mode === 'annotated' ? 28 : 16
    const oy = mode === 'annotated' ? 38 : 14
    const page = new PdfPageV2(pageW, pageH)

    const cutBounds = sheetBounds(sheet, 'cut') ?? {
      minX: 0,
      minY: 0,
      maxX: sheet.widthMm,
      maxY: sheet.heightMm,
    }
    const bleedBounds = sheetBounds(sheet, 'bleed') ?? cutBounds
    const toPageBox = (bounds: Bounds): [number, number, number, number] => [
      Math.max(0, ox + bounds.minX),
      Math.max(0, pageH - (oy + bounds.maxY)),
      Math.min(pageW, ox + bounds.maxX),
      Math.min(pageH, pageH - (oy + bounds.minY)),
    ]
    page.trimBoxMm = toPageBox(cutBounds)
    page.bleedBoxMm = toPageBox(bleedBounds)

    if (mode === 'annotated') {
      page.text(HAOCHI_COMPANY.brand, 14, 11, { size: 12, bold: true })
      page.text(
        `${HAOCHI_COMPANY.company} | ${HAOCHI_COMPANY.email} | ${HAOCHI_COMPANY.phone} | ${HAOCHI_COMPANY.web}`,
        14,
        16.5,
        { size: 7.5, color: COLORS.muted },
      )
      page.text(
        `${doc.titleEn.toUpperCase()} (${sheet.partCode}) - PAGE ${idx + 1}/${doc.sheets.length}`,
        pageW - 14,
        11,
        { size: 9.5, bold: true, align: 'right' },
      )
      page.text(`Scale 1:1 | Print at 100% / Actual Size | ${dateStr}`, pageW - 14, 16.5, {
        size: 7.5,
        color: COLORS.muted,
        align: 'right',
      })
      page.line(14, 21, pageW - 14, 21, COLORS.border, 0.25)
    }

    const paths = sheet.paths ?? []
    const drawPaths = (layer: DielinePathLayer, widthMm = 0.28, dash?: number[]) => {
      for (const item of paths.filter((path) => path.layer === layer)) {
        page.path(item, ox, oy, PATH_SPOT[layer], widthMm, dash)
      }
    }

    if (layers.bleed) {
      page.layer('BLEED', () => {
        for (const poly of sheet.bleedPolygons) {
          page.polygon(poly, ox, oy, {
            stroke: 'CSBleed',
            fill: mode === 'annotated' ? COLORS.bleedFill : undefined,
            widthMm: 0.2,
          })
        }
        for (const r of sheet.roundedRects.filter((x) => x.layer === 'BLEED')) {
          page.roundedRect(ox + r.x, oy + r.y, r.width, r.height, r.radius, {
            stroke: 'CSBleed',
            fill: mode === 'annotated' ? COLORS.bleedFill : undefined,
            widthMm: 0.2,
          })
        }
        drawPaths('BLEED', 0.2)
      })
    }

    if (layers.glue) {
      page.layer('GLUE', () => {
        for (const g of sheet.glueAreas) {
          page.rect(ox + g.x, oy + g.y, g.width, g.height, {
            stroke: 'CSGlue',
            fill: mode === 'annotated' ? COLORS.glueFill : undefined,
            widthMm: 0.18,
            dash: [1.5, 1.5],
          })
        }
        drawPaths('GLUE', 0.2, [1.5, 1.5])
      })
    }

    if (layers.safe) {
      page.layer('SAFE', () => {
        for (const r of sheet.roundedRects.filter((x) => x.layer === 'SAFE')) {
          page.roundedRect(ox + r.x, oy + r.y, r.width, r.height, r.radius, {
            stroke: 'CSSafe',
            widthMm: 0.22,
            dash: [2.5, 1.5],
          })
        }
        drawPaths('SAFE', 0.22, [2.5, 1.5])
      })
    }

    if (layers.guide && mode === 'annotated') {
      page.layer('GUIDE', () => {
        for (const guide of sheet.guides ?? []) {
          page.line(ox + guide.from.x, oy + guide.from.y, ox + guide.to.x, oy + guide.to.y, COLORS.guide, 0.18, [1.5, 2])
        }
        drawPaths('GUIDE', 0.18, [1.5, 2])
      })
    }

    if (layers.crease) {
      page.layer('CREASE', () => {
        for (const cr of sheet.creases) {
          page.line(ox + cr.from.x, oy + cr.from.y, ox + cr.to.x, oy + cr.to.y, 'CSCrease', 0.22, [3, 2])
        }
        for (const pf of sheet.perforations) {
          page.line(ox + pf.from.x, oy + pf.from.y, ox + pf.to.x, oy + pf.to.y, 'CSPerforation', 0.2, [1.2, 1.5])
        }
        for (const c of sheet.circles.filter((x) => x.layer === 'MAGNET')) {
          page.circle(ox + c.cx, oy + c.cy, c.r, { stroke: 'CSMagnet', widthMm: 0.22, dash: [1.5, 1] })
        }
        drawPaths('CREASE', 0.22, [3, 2])
        drawPaths('PERFORATION', 0.2, [1.2, 1.5])
      })
    }

    if (layers.cut) {
      page.layer('CUT', () => {
        for (const poly of sheet.cutPolygons) {
          page.polygon(poly, ox, oy, { stroke: 'CSCut', widthMm: 0.3 })
        }
        for (const r of sheet.roundedRects.filter((x) => x.layer === 'CUT')) {
          page.roundedRect(ox + r.x, oy + r.y, r.width, r.height, r.radius, {
            stroke: 'CSCut',
            widthMm: 0.3,
          })
        }
        for (const c of sheet.circles.filter((x) => x.layer === 'CUT' || x.layer === 'HOLE')) {
          page.circle(ox + c.cx, oy + c.cy, c.r, { stroke: 'CSCut', widthMm: 0.28 })
        }
        drawPaths('CUT', 0.3)
      })
    }

    if (layers.nick) {
      page.layer('NICK', () => {
        for (const nick of sheet.nicks) {
          page.line(ox + nick.from.x, oy + nick.from.y, ox + nick.to.x, oy + nick.to.y, 'CSNick', 0.35)
        }
      })
    }

    if (layers.dimensions && mode === 'annotated') {
      page.layer('DIMENSION', () => {
        for (const dim of sheet.dimensions) {
          page.line(ox + dim.from.x, oy + dim.from.y, ox + dim.to.x, oy + dim.to.y, COLORS.dim, 0.18)
          page.text(dim.label, ox + (dim.from.x + dim.to.x) / 2, oy + (dim.from.y + dim.to.y) / 2 - 2, {
            size: 7,
            color: COLORS.dim,
            align: 'center',
          })
        }
        for (const lbl of sheet.labels) {
          page.text(lbl.text, ox + lbl.x, oy + lbl.y, { size: 7, color: COLORS.muted, align: 'center' })
        }
      })
    }

    if (mode === 'annotated') {
      const footerY = pageH - 12
      page.line(14, footerY - 8, pageW - 14, footerY - 8, COLORS.border, 0.25)
      page.line(14, footerY, 114, footerY, COLORS.title, 0.45)
      page.line(14, footerY - 2.5, 14, footerY + 2.5, COLORS.title, 0.45)
      page.line(114, footerY - 2.5, 114, footerY + 2.5, COLORS.title, 0.45)
      page.text('100 mm calibration ruler', 14, footerY + 5, { size: 7, color: COLORS.muted })
      page.text(
        `Sheet: ${sheet.widthMm} x ${sheet.heightMm} mm | Spots: DieCut / Crease / Bleed / Glue / Safe / Nick | Verify with factory before production`,
        pageW - 14,
        footerY + 5,
        { size: 7, color: COLORS.muted, align: 'right' },
      )
    }

    return page
  })

  return buildPdfBlobV2(pages, doc, mode)
}
