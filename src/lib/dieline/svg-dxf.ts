import {
  DEFAULT_LAYER_OPTIONS,
  type DielineDocument,
  type DielineLayerOptions,
  type Point2D,
} from './types'

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function polyPoints(pts: Point2D[]): string {
  return pts.map((p) => `${p.x},${p.y}`).join(' ')
}

export function sheetToSvg(
  doc: DielineDocument,
  sheetIndex = 0,
  layers: DielineLayerOptions = DEFAULT_LAYER_OPTIONS,
): string {
  const sheet = doc.sheets[sheetIndex] ?? doc.sheets[0]
  if (!sheet) return ''

  const pad = 26
  const vx = -pad
  const vy = -pad - 20
  const vw = sheet.widthMm + pad * 2
  const vh = sheet.heightMm + pad * 2 + 24

  const glueMarkup = layers.glue
    ? sheet.glueAreas
        .map(
          (g) =>
            `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" fill="#f3e8ff" fill-opacity="0.8" stroke="#9333ea" stroke-width="0.35" stroke-dasharray="2 2"/>`,
        )
        .join('')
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
        ...sheet.nicks.map(
          (n) =>
            `<line x1="${n.from.x}" y1="${n.from.y}" x2="${n.to.x}" y2="${n.to.y}" stroke="#ffffff" stroke-width="1.3"/>`,
        ),
      ].join('')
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
      ].join('')
    : ''

  const safeMarkup = layers.safe
    ? sheet.roundedRects
        .filter((r) => r.layer === 'SAFE')
        .map(
          (r) =>
            `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.radius}" ry="${r.radius}" fill="none" stroke="#15803d" stroke-width="0.5" stroke-dasharray="3.5 2"/>`,
        )
        .join('')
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
        ...sheet.labels.map(
          (l) =>
            `<text x="${l.x}" y="${l.y}" class="part">${esc(l.text)}</text>`,
        ),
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
  ${layers.crease ? `<g id="CREASE">${creaseMarkup}</g>` : ''}
  ${layers.cut ? `<g id="CUT">${cutMarkup}</g>` : ''}
  ${layers.dimensions ? `<g id="DIMENSION">${dimMarkup}</g>` : ''}
</svg>`
}

export function sheetToDxf(doc: DielineDocument, sheetIndex = 0): string {
  const sheet = doc.sheets[sheetIndex] ?? doc.sheets[0]
  if (!sheet) return ''

  const lines: string[] = []
  const pair = (code: number, value: string | number) => {
    lines.push(String(code), String(value))
  }
  const line = (layer: string, a: Point2D, b: Point2D) => {
    pair(0, 'LINE')
    pair(8, layer)
    pair(10, a.x)
    pair(20, -a.y)
    pair(30, 0)
    pair(11, b.x)
    pair(21, -b.y)
    pair(31, 0)
  }
  const circle = (layer: string, cx: number, cy: number, r: number) => {
    pair(0, 'CIRCLE')
    pair(8, layer)
    pair(10, cx)
    pair(20, -cy)
    pair(30, 0)
    pair(40, r)
  }
  const text = (layer: string, x: number, y: number, height: number, value: string) => {
    pair(0, 'TEXT')
    pair(8, layer)
    pair(10, x)
    pair(20, -y)
    pair(30, 0)
    pair(40, height)
    pair(1, value.replace(/[^\x20-\x7E]/g, ''))
  }

  pair(0, 'SECTION')
  pair(2, 'HEADER')
  pair(9, '$INSUNITS')
  pair(70, 4)
  pair(0, 'ENDSEC')
  pair(0, 'SECTION')
  pair(2, 'ENTITIES')

  for (const poly of sheet.bleedPolygons) {
    poly.forEach((pt, idx) => line('BLEED', pt, poly[(idx + 1) % poly.length]))
  }
  for (const poly of sheet.cutPolygons) {
    poly.forEach((pt, idx) => line('CUT', pt, poly[(idx + 1) % poly.length]))
  }
  for (const r of sheet.roundedRects) {
    const pts: Point2D[] = [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
    ]
    pts.forEach((pt, idx) => line(r.layer, pt, pts[(idx + 1) % pts.length]))
  }
  for (const c of sheet.circles) {
    circle(c.layer, c.cx, c.cy, c.r)
  }
  for (const cr of sheet.creases) {
    line('CREASE', cr.from, cr.to)
  }
  for (const pf of sheet.perforations) {
    line('PERFORATION', pf.from, pf.to)
  }
  for (const dim of sheet.dimensions) {
    line('DIMENSION', dim.from, dim.to)
    text('DIMENSION', (dim.from.x + dim.to.x) / 2, (dim.from.y + dim.to.y) / 2 - 3, 4.5, dim.label)
  }
  text('INFO', 0, -24, 6, `${doc.titleEn.toUpperCase()} | ${sheet.partCode} ${sheet.widthMm}x${sheet.heightMm} mm`)

  pair(0, 'ENDSEC')
  pair(0, 'EOF')
  return `${lines.join('\n')}\n`
}
