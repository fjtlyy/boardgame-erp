export type DielineViewportTransform = {
  scale: number
  offsetX: number
  offsetY: number
}

export type ArtworkPlacement = {
  xMm: number
  yMm: number
  widthMm: number
  heightMm: number
  rotationDeg: 0 | 90 | 180 | 270
  opacity: number
}

export type ArtworkFitMode = 'cover' | 'contain' | 'stretch' | 'custom'

export const CSS_PX_PER_MM = 96 / 25.4
export const MIN_VIEW_SCALE = 0.05
export const MAX_VIEW_SCALE = 30

export function clampViewScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.min(MAX_VIEW_SCALE, Math.max(MIN_VIEW_SCALE, scale))
}

export function fitViewport(
  contentWidthMm: number,
  contentHeightMm: number,
  viewportWidthPx: number,
  viewportHeightPx: number,
  paddingPx = 24,
): DielineViewportTransform {
  const safeWidth = Math.max(1, contentWidthMm)
  const safeHeight = Math.max(1, contentHeightMm)
  const availableWidth = Math.max(1, viewportWidthPx - paddingPx * 2)
  const availableHeight = Math.max(1, viewportHeightPx - paddingPx * 2)
  const scale = clampViewScale(
    Math.min(availableWidth / safeWidth, availableHeight / safeHeight),
  )
  return {
    scale,
    offsetX: (viewportWidthPx - safeWidth * scale) / 2,
    offsetY: (viewportHeightPx - safeHeight * scale) / 2,
  }
}

export function centerViewportAtScale(
  contentWidthMm: number,
  contentHeightMm: number,
  viewportWidthPx: number,
  viewportHeightPx: number,
  scale: number,
): DielineViewportTransform {
  const nextScale = clampViewScale(scale)
  return {
    scale: nextScale,
    offsetX: (viewportWidthPx - contentWidthMm * nextScale) / 2,
    offsetY: (viewportHeightPx - contentHeightMm * nextScale) / 2,
  }
}

export function zoomViewportAtPoint(
  transform: DielineViewportTransform,
  pointXPx: number,
  pointYPx: number,
  nextScale: number,
): DielineViewportTransform {
  const scale = clampViewScale(nextScale)
  const contentX = (pointXPx - transform.offsetX) / transform.scale
  const contentY = (pointYPx - transform.offsetY) / transform.scale
  return {
    scale,
    offsetX: pointXPx - contentX * scale,
    offsetY: pointYPx - contentY * scale,
  }
}

export function artworkPlacementForFit(
  mode: Exclude<ArtworkFitMode, 'custom'>,
  sheetWidthMm: number,
  sheetHeightMm: number,
  imageWidthPx: number,
  imageHeightPx: number,
  previous?: ArtworkPlacement,
): ArtworkPlacement {
  const base: ArtworkPlacement = {
    xMm: 0,
    yMm: 0,
    widthMm: sheetWidthMm,
    heightMm: sheetHeightMm,
    rotationDeg: previous?.rotationDeg ?? 0,
    opacity: previous?.opacity ?? 0.85,
  }
  if (mode === 'stretch' || imageWidthPx <= 0 || imageHeightPx <= 0) return base

  const rotated = base.rotationDeg === 90 || base.rotationDeg === 270
  const imageAspect = rotated
    ? imageHeightPx / imageWidthPx
    : imageWidthPx / imageHeightPx
  const sheetAspect = sheetWidthMm / sheetHeightMm

  if (mode === 'cover') {
    if (imageAspect > sheetAspect) {
      const widthMm = sheetHeightMm * imageAspect
      return { ...base, xMm: (sheetWidthMm - widthMm) / 2, widthMm }
    }
    const heightMm = sheetWidthMm / imageAspect
    return { ...base, yMm: (sheetHeightMm - heightMm) / 2, heightMm }
  }

  if (imageAspect > sheetAspect) {
    const heightMm = sheetWidthMm / imageAspect
    return { ...base, yMm: (sheetHeightMm - heightMm) / 2, heightMm }
  }
  const widthMm = sheetHeightMm * imageAspect
  return { ...base, xMm: (sheetWidthMm - widthMm) / 2, widthMm }
}

export function effectiveArtworkDpi(
  imageWidthPx: number,
  imageHeightPx: number,
  placement: ArtworkPlacement,
): number {
  if (imageWidthPx <= 0 || imageHeightPx <= 0) return 0
  const rotated = placement.rotationDeg === 90 || placement.rotationDeg === 270
  const widthPx = rotated ? imageHeightPx : imageWidthPx
  const heightPx = rotated ? imageWidthPx : imageHeightPx
  const dpiX = widthPx / (Math.max(0.1, placement.widthMm) / 25.4)
  const dpiY = heightPx / (Math.max(0.1, placement.heightMm) / 25.4)
  return Math.min(dpiX, dpiY)
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Inserts artwork below bleed/cut/crease linework for on-screen checking.
 * Exported SVG/PDF/DXF generation does not use this preview-only markup.
 */
export function injectArtworkIntoSvg(
  svg: string,
  artworkUrl: string,
  placement: ArtworkPlacement,
): string {
  if (!svg || !artworkUrl) return svg
  const centerX = placement.xMm + placement.widthMm / 2
  const centerY = placement.yMm + placement.heightMm / 2
  const transform = placement.rotationDeg
    ? ` transform="rotate(${placement.rotationDeg} ${centerX} ${centerY})"`
    : ''
  const image = `<image id="ARTWORK_PREVIEW" href="${escapeXmlAttribute(artworkUrl)}" x="${placement.xMm}" y="${placement.yMm}" width="${placement.widthMm}" height="${placement.heightMm}" preserveAspectRatio="none" opacity="${Math.min(1, Math.max(0, placement.opacity))}"${transform}/>`
  const insertionPoints = ['<g id="BLEED">', '<g id="GLUE">', '<g id="SAFE">', '<g id="CUT">']
  for (const point of insertionPoints) {
    const index = svg.indexOf(point)
    if (index >= 0) return `${svg.slice(0, index)}${image}${svg.slice(index)}`
  }
  return svg.replace('</svg>', `${image}</svg>`)
}
