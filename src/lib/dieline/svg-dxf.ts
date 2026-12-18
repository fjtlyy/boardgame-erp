import {
  DEFAULT_LAYER_OPTIONS,
  type DielineDocument,
  type DielineLayerOptions,
  type DielinePath,
  type DielinePathLayer,
  type DielineRoundedRect,
  type Point2D,
} from './types'

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function polyPoints(pts: Point2D[]): string {
  return pts.map((p) => `${p.x},${p.y}`).join(' ')
}

function arcPoint(cx: number, cy: number, r: number, angleDeg: number): Point2D {
  const rad = (angleDeg * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

function arcDelta(start: number, end: number, sweep: 'clockwise' | 'counterclockwise'): number {
  const raw = sweep === 'clockwise' ? end - start : start - end
  const normalized = ((raw % 360) + 360) % 360
  return normalized === 0 ? 360 : normalized
}

export function dielinePathToSvgD(path: DielinePath): string {
  const parts: string[] = []
  for (const command of path.commands) {
    if (command.type === 'move') {
      parts.push(`M ${command.point.x} ${command.point.y}`)
    } else if (command.type === 'line') {
      parts.push(`L ${command.point.x} ${command.point.y}`)
    } else if (command.type === 'arc') {
      const end = arcPoint(command.center.x, command.center.y, command.radius, command.endAngleDeg)
      const largeArc = arcDelta(command.startAngleDeg, command.endAngleDeg, command.sweep) > 180 ? 1 : 0
      const sweepFlag = command.sweep === 'clockwise' ? 1 : 0
      parts.push(
        `A ${command.radius} ${command.radius} 0 ${largeArc} ${sweepFlag} ${end.x.toFixed(3)} ${end.y.toFixed(3)}`,
      )
    } else {
      parts.push('Z')
    }
  }
  return parts.join(' ')
}

const PATH_STYLES: Record<DielinePathLayer, string> = {
  CUT: 'fill="none" stroke="#e11d48" stroke-width="0.75"',
  CREASE: 'fill="none" stroke="#d97706" stroke-width="0.55" stroke-dasharray="4 2.5"',
  PERFORATION: 'fill="none" stroke="#7c3aed" stroke-width="0.5" stroke-dasharray="2 2"',
  BLEED: 'fill="#f0f9ff" fill-opacity="0.55" stroke="#0284c7" stroke-width="0.5"',
  SAFE: 'fill="none" stroke="#15803d" stroke-width="0.5" stroke-dasharray="3.5 2"',
  GLUE: 'fill="#f3e8ff" fill-opacity="0.8" stroke="#9333ea" stroke-width="0.35" stroke-dasharray="2 2"',
  GUIDE: 'fill="none" stroke="#64748b" stroke-width="0.4" stroke-dasharray="1.5 2"',
}

function layerEnabled(layer: DielinePathLayer, layers: DielineLayerOptions): boolean {
  if (layer === 'CUT') return layers.cut
  if (layer === 'CREASE' || layer === 'PERFORATION') return layers.crease
  if (layer === 'BLEED') return layers.bleed
  if (layer === 'SAFE') return layers.safe
  if (layer === 'GLUE') return layers.glue
  return layers.guide
}

export function sheetToSvg(
  doc: DielineDocument,
  sheetIndex = 0,
  layers: DielineLayerOptions = DEFAULT_LAYER_OPTIONS,
): string {
  const sheet = doc.sheets[sheetIndex] ?? doc.sheets[0]
  if (!sheet) return ''
  const pad = 36
  const vx = -pad
  const vy = -pad - 20
  const vw = sheet.widthMm + pad * 2
  const vh = sheet.heightMm + pad * 2 + 24
  const paths = sheet.paths ?? []
  const pathMarkup = (layer: DielinePathLayer) =>
    paths
      .filter((path) => path.layer === layer)
      .map((path) => `<path d="${dielinePathToSvgD(path)}" ${PATH_STYLES[layer]}/>`)
      .join('')

  const glueMarkup = layers.glue
    ? sheet.glueAreas
        .map(
          (g) =>
            `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" fill="#f3e8ff" fill-opacity="0.8" stroke="#9333ea" stroke-width="0.35" stroke-dasharray="2 2"/>`,
        )
        .join('') + pathMarkup('GLUE')
    : ''
  const bleedMarkup = layers.bleed
    ? [
        ...sheet.bleedPolygons.map(
          (poly) =>
            `<polygon points="${polyPoints(poly)}" fill="#f0f9ff" fill-opacity="0.55" stroke="#0284c7" stroke-width="0.5"/>`,
        ),
        ...sheet.roundedRects
          .filter((r) => r.layer === 'BLEED')
          .map(
            (r) =>
              `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.radius}" ry="${r.radius}" fill="#f0f9ff" fill-opacity="0.55" stroke="#0284c7" stroke-width="0.5"/>`,
          ),
        pathMarkup('BLEED'),
      ].join('')
    : ''
  const cutMarkup = layers.cut
    ? [
        ...sheet.cutPolygons.map(
          (poly) =>
            `<polygon points="${polyPoints(poly)}" fill="none" stroke="#e11d48" stroke-width="0.75"/>`,
        ),
        ...sheet.roundedRects
          .filter((r) => r.layer === 'CUT')
          .map(
            (r) =>
              `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.radius}" ry="${r.radius}" fill="none" stroke="#e11d48" stroke-width="0.75"/>`,
          ),
        ...sheet.circles
          .filter((c) => c.layer === 'CUT' || c.layer === 'HOLE')
          .map(
            (c) =>
              `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" fill="${c.layer === 'HOLE' ? '#ffffff' : 'none'}" stroke="#e11d48" stroke-width="0.7"/>`,
          ),
        pathMarkup('CUT'),
      ].join('')
    : ''
  const nickMarkup = layers.nick
    ? sheet.nicks
        .map(
          (n) =>
            `<line x1="${n.from.x}" y1="${n.from.y}" x2="${n.to.x}" y2="${n.to.y}" stroke="#0f766e" stroke-width="0.9" stroke-dasharray="1.2 0.8"/>`,
        )
        .join('')
    : ''
  const creaseMarkup = layers.crease
    ? [
        ...sheet.creases.map(
          (c) =>
            `<line x1="${c.from.x}" y1="${c.from.y}" x2="${c.to.x}" y2="${c.to.y}" stroke="#d97706" stroke-width="0.55" stroke-dasharray="4 2.5"/>`,
        ),
        ...sheet.perforations.map(
          (p) =>
            `<line x1="${p.from.x}" y1="${p.from.y}" x2="${p.to.x}" y2="${p.to.y}" stroke="#7c3aed" stroke-width="0.5" stroke-dasharray="2 2"/>`,
        ),
        ...sheet.circles
          .filter((c) => c.layer === 'MAGNET')
          .map(
            (c) =>
              `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" fill="#fef3c7" stroke="#d97706" stroke-width="0.55" stroke-dasharray="2 1.5"/>`,
          ),
        pathMarkup('CREASE'),
        pathMarkup('PERFORATION'),
      ].join('')
    : ''
  const safeMarkup = layers.safe
    ? sheet.roundedRects
        .filter((r) => r.layer === 'SAFE')
        .map(
          (r) =>
            `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.radius}" ry="${r.radius}" fill="none" stroke="#15803d" stroke-width="0.5" stroke-dasharray="3.5 2"/>`,
        )
        .join('') + pathMarkup('SAFE')
    : ''
  const guideMarkup = layers.guide
    ? (sheet.guides ?? [])
        .map(
          (g) =>
            `<line x1="${g.from.x}" y1="${g.from.y}" x2="${g.to.x}" y2="${g.to.y}" stroke="#64748b" stroke-width="0.4" stroke-dasharray="1.5 2"/>`,
        )
        .join('') + pathMarkup('GUIDE')
    : ''
  const dimMarkup = layers.dimensions
    ? [
        ...sheet.dimensions.map((d) => {
          const mx = (d.from.x + d.to.x) / 2
          const my = (d.from.y + d.to.y) / 2
          const transform =
            d.orientation === 'vertical' ? ` transform="rotate(-90 ${mx + 5} ${my})"` : ''
          const lx = d.orientation === 'vertical' ? mx + 5 : mx
          const ly = d.orientation === 'vertical' ? my : my - 3.5
          return `<line x1="${d.from.x}" y1="${d.from.y}" x2="${d.to.x}" y2="${d.to.y}" stroke="#334155" stroke-width="0.4"/><text x="${lx}" y="${ly}" class="dim"${transform}>${esc(d.label)}</text>`
        }),
        ...sheet.labels.map((l) => `<text x="${l.x}" y="${l.y}" class="part">${esc(l.text)}</text>`),
      ].join('')
    : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}mm" height="${vh}mm">
  <style>
    .title { font: 700 6.5px sans-serif; fill: #0f172a; }
    .dim { font: 5.5px sans-serif; fill: #334155; text-anchor: middle; }
    .part { font: 600 5.5px sans-serif; fill: #475569; text-anchor: middle; dominant-baseline: middle; }
  </style>
  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#ffffff"/>
  <text x="0" y="${vy + 9}" class="title">${esc(doc.titleZh)} · ${esc(sheet.partName)} (${sheet.widthMm}×${sheet.heightMm} mm)</text>
  ${layers.bleed ? `<g id="BLEED">${bleedMarkup}</g>` : ''}
  ${layers.glue ? `<g id="GLUE">${glueMarkup}</g>` : ''}
  ${layers.safe ? `<g id="SAFE">${safeMarkup}</g>` : ''}
  ${layers.guide ? `<g id="GUIDE">${guideMarkup}</g>` : ''}
  ${layers.crease ? `<g id="CREASE">${creaseMarkup}</g>` : ''}
  ${layers.cut ? `<g id="CUT">${cutMarkup}</g>` : ''}
  ${layers.nick ? `<g id="NICK">${nickMarkup}</g>` : ''}
  ${layers.dimensions ? `<g id="DIMENSION">${dimMarkup}</g>` : ''}
</svg>`
}

function normalizeDeg(angle: number): number {
  return ((angle % 360) + 360) % 360
}

export function sheetToDxf(
  doc: DielineDocument,
  sheetIndex = 0,
  layers: DielineLayerOptions = DEFAULT_LAYER_OPTIONS,
): string {
  const sheet = doc.sheets[sheetIndex] ?? doc.sheets[0]
  if (!sheet) return ''
  const lines: string[] = []
  const pair = (code: number, value: string | number) => {
    lines.push(String(code), String(value))
  }
  const line = (layer: string, a: Point2D, b: Point2D) => {
    pair(0, 'LINE'); pair(8, layer); pair(10, a.x); pair(20, -a.y); pair(30, 0)
    pair(11, b.x); pair(21, -b.y); pair(31, 0)
  }
  const circle = (layer: string, cx: number, cy: number, r: number) => {
    pair(0, 'CIRCLE'); pair(8, layer); pair(10, cx); pair(20, -cy); pair(30, 0); pair(40, r)
  }
  const arc = (
    layer: string,
    cx: number,
    cy: number,
    r: number,
    startAngleDeg: number,
    endAngleDeg: number,
    sweep: 'clockwise' | 'counterclockwise',
  ) => {
    const dxfStart = sweep === 'clockwise' ? -endAngleDeg : -startAngleDeg
    const dxfEnd = sweep === 'clockwise' ? -startAngleDeg : -endAngleDeg
    pair(0, 'ARC'); pair(8, layer); pair(10, cx); pair(20, -cy); pair(30, 0); pair(40, r)
    pair(50, normalizeDeg(dxfStart)); pair(51, normalizeDeg(dxfEnd))
  }
  const text = (layer: string, x: number, y: number, height: number, value: string) => {
    const clean = value.replace(/[^\x20-\x7E]/g, '').trim()
    if (!clean) return
    pair(0, 'TEXT'); pair(8, layer); pair(10, x); pair(20, -y); pair(30, 0); pair(40, height); pair(1, clean)
  }
  const polygon = (layer: string, pts: Point2D[]) => {
    pts.forEach((pt, idx) => line(layer, pt, pts[(idx + 1) % pts.length]))
  }
  const roundedRect = (r: DielineRoundedRect) => {
    const radius = Math.max(0, Math.min(r.radius, r.width / 2, r.height / 2))
    if (radius === 0) {
      polygon(r.layer, [
        { x: r.x, y: r.y },
        { x: r.x + r.width, y: r.y },
        { x: r.x + r.width, y: r.y + r.height },
        { x: r.x, y: r.y + r.height },
      ])
      return
    }
    const x1 = r.x; const x2 = r.x + r.width; const y1 = r.y; const y2 = r.y + r.height
    line(r.layer, { x: x1 + radius, y: y1 }, { x: x2 - radius, y: y1 })
    arc(r.layer, x2 - radius, y1 + radius, radius, -90, 0, 'clockwise')
    line(r.layer, { x: x2, y: y1 + radius }, { x: x2, y: y2 - radius })
    arc(r.layer, x2 - radius, y2 - radius, radius, 0, 90, 'clockwise')
    line(r.layer, { x: x2 - radius, y: y2 }, { x: x1 + radius, y: y2 })
    arc(r.layer, x1 + radius, y2 - radius, radius, 90, 180, 'clockwise')
    line(r.layer, { x: x1, y: y2 - radius }, { x: x1, y: y1 + radius })
    arc(r.layer, x1 + radius, y1 + radius, radius, 180, 270, 'clockwise')
  }
  const path = (item: DielinePath) => {
    let current: Point2D | null = null
    let start: Point2D | null = null
    for (const command of item.commands) {
      if (command.type === 'move') {
        current = command.point; start = command.point
      } else if (command.type === 'line') {
        if (current) line(item.layer, current, command.point)
        current = command.point
      } else if (command.type === 'arc') {
        arc(item.layer, command.center.x, command.center.y, command.radius, command.startAngleDeg, command.endAngleDeg, command.sweep)
        current = arcPoint(command.center.x, command.center.y, command.radius, command.endAngleDeg)
      } else if (command.type === 'close' && current && start) {
        line(item.layer, current, start); current = start
      }
    }
  }

  pair(0, 'SECTION'); pair(2, 'HEADER'); pair(9, '$INSUNITS'); pair(70, 4); pair(0, 'ENDSEC')
  pair(0, 'SECTION'); pair(2, 'ENTITIES')
  if (layers.bleed) for (const poly of sheet.bleedPolygons) polygon('BLEED', poly)
  if (layers.glue) {
    for (const g of sheet.glueAreas) {
      polygon('GLUE', [
        { x: g.x, y: g.y },
        { x: g.x + g.width, y: g.y },
        { x: g.x + g.width, y: g.y + g.height },
        { x: g.x, y: g.y + g.height },
      ])
    }
  }
  if (layers.cut) for (const poly of sheet.cutPolygons) polygon('CUT', poly)
  for (const r of sheet.roundedRects) {
    const enabled =
      (r.layer === 'CUT' && layers.cut) ||
      (r.layer === 'BLEED' && layers.bleed) ||
      (r.layer === 'SAFE' && layers.safe)
    if (enabled) roundedRect(r)
  }
  for (const c of sheet.circles) {
    const enabled =
      ((c.layer === 'CUT' || c.layer === 'HOLE') && layers.cut) ||
      (c.layer === 'MAGNET' && layers.crease)
    if (enabled) circle(c.layer, c.cx, c.cy, c.r)
  }
  if (layers.crease) {
    for (const cr of sheet.creases) line('CREASE', cr.from, cr.to)
    for (const pf of sheet.perforations) line('PERFORATION', pf.from, pf.to)
  }
  if (layers.nick) for (const nick of sheet.nicks) line('NICK', nick.from, nick.to)
  if (layers.guide) for (const guide of sheet.guides ?? []) line('GUIDE', guide.from, guide.to)
  for (const item of sheet.paths ?? []) if (layerEnabled(item.layer, layers)) path(item)
  if (layers.dimensions) {
    for (const dim of sheet.dimensions) {
      line('DIMENSION', dim.from, dim.to)
      text('DIMENSION', (dim.from.x + dim.to.x) / 2, (dim.from.y + dim.to.y) / 2 - 3, 4.5, dim.label)
    }
    for (const label of sheet.labels) text('INFO', label.x, label.y, 4.5, label.text)
  }
  text('INFO', 0, -24, 6, `${doc.titleEn.toUpperCase()} | ${sheet.partCode} ${sheet.widthMm}x${sheet.heightMm} mm`)
  pair(0, 'ENDSEC'); pair(0, 'EOF')
  return `${lines.join('\n')}\n`
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'part'
}

export function createStoredZip(
  files: Array<{ name: string; content: string | Uint8Array }>,
  options: { preservePaths?: boolean } = {},
): Blob {
  const encoder = new TextEncoder()
  const now = new Date()
  const dosTime =
    (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)
  const dosDate =
    ((Math.max(1980, now.getFullYear()) - 1980) << 9) |
    ((now.getMonth() + 1) << 5) |
    now.getDate()
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const zipName = options.preservePaths
      ? file.name
          .split('/')
          .map((part) => part.replace(/[\\:*?"<>|\u0000-\u001f]/g, '-').trim())
          .filter((part) => part && part !== '.' && part !== '..')
          .join('/') || 'file'
      : safeFilePart(file.name)
    const name = encoder.encode(zipName)
    const data = typeof file.content === 'string' ? encoder.encode(file.content) : file.content
    const crc = crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true)
    local.setUint16(8, 0, true)
    local.setUint16(10, dosTime, true)
    local.setUint16(12, dosDate, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, name.length, true)
    chunks.push(new Uint8Array(local.buffer), name, data)
    const header = new DataView(new ArrayBuffer(46))
    header.setUint32(0, 0x02014b50, true)
    header.setUint16(4, 20, true)
    header.setUint16(6, 20, true)
    header.setUint16(8, 0x0800, true)
    header.setUint16(10, 0, true)
    header.setUint16(12, dosTime, true)
    header.setUint16(14, dosDate, true)
    header.setUint32(16, crc, true)
    header.setUint32(20, data.length, true)
    header.setUint32(24, data.length, true)
    header.setUint16(28, name.length, true)
    header.setUint32(42, offset, true)
    central.push(new Uint8Array(header.buffer), name)
    offset += 30 + name.length + data.length
  }
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], {
    type: 'application/zip',
  })
}

export function dielineDocToSvgZip(
  doc: DielineDocument,
  layers: DielineLayerOptions = DEFAULT_LAYER_OPTIONS,
): Blob {
  return createStoredZip(
    doc.sheets.map((sheet, index) => ({
      name: `${doc.fileBase}-${String(index + 1).padStart(2, '0')}-${sheet.partCode.toLowerCase()}.svg`,
      content: sheetToSvg(doc, index, layers),
    })),
  )
}

export function dielineDocToDxfZip(
  doc: DielineDocument,
  layers: DielineLayerOptions = DEFAULT_LAYER_OPTIONS,
): Blob {
  return createStoredZip(
    doc.sheets.map((sheet, index) => ({
      name: `${doc.fileBase}-${String(index + 1).padStart(2, '0')}-${sheet.partCode.toLowerCase()}.dxf`,
      content: sheetToDxf(doc, index, layers),
    })),
  )
}
