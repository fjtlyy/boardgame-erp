import { HAOCHI_COMPANY } from '@/lib/dieline-pdf'

import {
  DEFAULT_LAYER_OPTIONS,
  type DielineDocument,
  type DielineLayerOptions,
  type PdfExportMode,
  type Point2D,
} from './types'

/**
 * 1:1 矢量刀线 PDF V2（零第三方依赖）。
 *
 * - 严格按 pt = mm * 72 / 25.4 输出真实物理 MediaBox；
 * - 声明印前 /Separation 专色（DieCut / Crease / Bleed）；
 * - 圆角矩形与圆孔全部使用标准三次贝塞尔曲线（k = 0.5522847498）；
 * - 支持 annotated（带固定公司信息+100mm标尺）与 production（纯刀线）。
 */

const MM_TO_PT = 72 / 25.4
const pt = (mm: number) => Math.round(mm * MM_TO_PT * 100) / 100

type Rgb = readonly [number, number, number]
const COLORS = {
  title: [15, 23, 42] as Rgb,
  muted: [100, 116, 139] as Rgb,
  border: [203, 213, 225] as Rgb,
  safe: [21, 128, 61] as Rgb,
  dim: [71, 85, 105] as Rgb,
  glueFill: [243, 232, 255] as Rgb,
  glueStroke: [147, 51, 234] as Rgb,
  bleedFill: [240, 249, 255] as Rgb,
}

function ascii(text: string): string {
  return text
    .replace(/×/g, 'x')
    .replace(/·/g, '|')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

class PdfPageV2 {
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

  private rgb(rgb: Rgb, stroke: boolean) {
    const v = rgb.map((c) => Math.round((c / 255) * 1000) / 1000).join(' ')
    this.ops.push(`${v} ${stroke ? 'RG' : 'rg'}`)
  }

  private spotStroke(csName: 'CSCut' | 'CSCrease' | 'CSBleed') {
    this.ops.push(`/${csName} CS 1 SCN`)
  }

  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    stroke: Rgb | 'CSCut' | 'CSCrease' | 'CSBleed',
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
      stroke?: Rgb | 'CSCut' | 'CSCrease' | 'CSBleed'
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
      stroke?: Rgb | 'CSCut' | 'CSCrease' | 'CSBleed'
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
    options: { stroke?: Rgb | 'CSCut' | 'CSCrease'; widthMm?: number; dash?: number[] } = {},
  ) {
    this.roundedRect(cx - r, cy - r, r * 2, r * 2, r, options)
  }

  polygon(
    points: Point2D[],
    offsetX: number,
    offsetY: number,
    options: {
      stroke?: Rgb | 'CSCut' | 'CSCrease' | 'CSBleed'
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
    const path = points.map((p, idx) => `${this.x(offsetX + p.x)} ${this.y(offsetY + p.y)} ${idx === 0 ? 'm' : 'l'}`)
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
    this.rgb(options.color ?? COLORS.title, false)
    this.ops.push(
      `BT /${options.bold ? 'F2' : 'F1'} ${size} Tf ${this.x(startX)} ${this.y(y)} Td (${clean}) Tj ET`,
    )
  }

  content() {
    return this.ops.join('\n')
  }
}

function buildPdfBlobV2(pages: PdfPageV2[]): Blob {
  const objects: string[] = []
  const add = (body: string) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const boldFontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const fnCutId = add('<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.882 0.114 0.282] /N 1 >>')
  const fnCreaseId = add('<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.851 0.467 0.024] /N 1 >>')
  const fnBleedId = add('<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.008 0.518 0.78] /N 1 >>')
  const csCutId = add(`[/Separation /DieCut /DeviceRGB ${fnCutId} 0 R]`)
  const csCreaseId = add(`[/Separation /Crease /DeviceRGB ${fnCreaseId} 0 R]`)
  const csBleedId = add(`[/Separation /Bleed /DeviceRGB ${fnBleedId} 0 R]`)

  const pageIds: number[] = []
  for (const page of pages) {
    const content = page.content()
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] ` +
        `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldFontId} 0 R >> ` +
        `/ColorSpace << /CSCut ${csCutId} 0 R /CSCrease ${csCreaseId} 0 R /CSBleed ${csBleedId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`

  const chunks = ['%PDF-1.4\n']
  const offsets: number[] = [0]
  let bytes = chunks[0].length
  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytes)
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
    chunks.push(entry)
    bytes += entry.length
  }
  const xrefPos = bytes
  chunks.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`)
  return new Blob(chunks, { type: 'application/pdf' })
}

export function dielineDocToPdf(
  doc: DielineDocument,
  options: { mode?: PdfExportMode; layers?: DielineLayerOptions } = {},
): Blob {
  const mode = options.mode ?? 'annotated'
  const layers = options.layers ?? DEFAULT_LAYER_OPTIONS
  const dateStr = new Date().toISOString().slice(0, 10)

  const pages = doc.sheets.map((sheet, idx) => {
    const padX = mode === 'annotated' ? 28 : 16
    const headerH = mode === 'annotated' ? 38 : 14
    const footerH = mode === 'annotated' ? 28 : 14
    const minPageW = mode === 'annotated' ? 220 : sheet.widthMm + padX * 2
    const pageW = Math.max(minPageW, sheet.widthMm + padX * 2)
    const pageH = sheet.heightMm + headerH + footerH
    const ox = (pageW - sheet.widthMm) / 2
    const oy = headerH

    const page = new PdfPageV2(pageW, pageH)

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

    if (layers.bleed) {
      for (const poly of sheet.bleedPolygons) {
        page.polygon(poly, ox, oy, { stroke: 'CSBleed', fill: COLORS.bleedFill, widthMm: 0.2 })
      }
      for (const r of sheet.roundedRects.filter((x) => x.layer === 'BLEED')) {
        page.roundedRect(ox + r.x, oy + r.y, r.width, r.height, r.radius, {
          stroke: 'CSBleed',
          fill: COLORS.bleedFill,
          widthMm: 0.2,
        })
      }
    }

    if (layers.glue) {
      for (const g of sheet.glueAreas) {
        page.rect(ox + g.x, oy + g.y, g.width, g.height, {
          stroke: COLORS.glueStroke,
          fill: COLORS.glueFill,
          widthMm: 0.18,
          dash: [1.5, 1.5],
        })
      }
    }

    if (layers.safe) {
      for (const r of sheet.roundedRects.filter((x) => x.layer === 'SAFE')) {
        page.roundedRect(ox + r.x, oy + r.y, r.width, r.height, r.radius, {
          stroke: COLORS.safe,
          widthMm: 0.22,
          dash: [2.5, 1.5],
        })
      }
    }

    if (layers.crease) {
      for (const cr of sheet.creases) {
        page.line(ox + cr.from.x, oy + cr.from.y, ox + cr.to.x, oy + cr.to.y, 'CSCrease', 0.22, [3, 2])
      }
      for (const pf of sheet.perforations) {
        page.line(ox + pf.from.x, oy + pf.from.y, ox + pf.to.x, oy + pf.to.y, 'CSCrease', 0.2, [1.2, 1.5])
      }
      for (const c of sheet.circles.filter((x) => x.layer === 'MAGNET')) {
        page.circle(ox + c.cx, oy + c.cy, c.r, { stroke: 'CSCrease', widthMm: 0.22, dash: [1.5, 1] })
      }
    }

    if (layers.cut) {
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
    }

    if (layers.dimensions && mode === 'annotated') {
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
    }

    if (mode === 'annotated') {
      const footerY = pageH - 12
      page.line(14, footerY - 8, pageW - 14, footerY - 8, COLORS.border, 0.25)
      page.line(14, footerY, 114, footerY, COLORS.title, 0.45)
      page.line(14, footerY - 2.5, 14, footerY + 2.5, COLORS.title, 0.45)
      page.line(114, footerY - 2.5, 114, footerY + 2.5, COLORS.title, 0.45)
      page.text('100 mm calibration ruler', 14, footerY + 5, { size: 7, color: COLORS.muted })
      page.text(
        `Sheet: ${sheet.widthMm} x ${sheet.heightMm} mm | Spots: DieCut / Crease / Bleed | Verify with factory before production`,
        pageW - 14,
        footerY + 5,
        { size: 7, color: COLORS.muted, align: 'right' },
      )
    }

    return page
  })

  return buildPdfBlobV2(pages)
}
