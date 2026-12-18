import { describe, expect, it } from 'vitest'

import { buildDielineDocument } from '@/lib/dieline/build-document'
import { DEFAULT_TEMPLATE_PARAMS } from '@/lib/dieline/presets'
import { sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  artworkPlacementForFit,
  centerViewportAtScale,
  CSS_PX_PER_MM,
  effectiveArtworkDpi,
  fitViewport,
  injectArtworkIntoSvg,
  zoomViewportAtPoint,
} from '@/lib/dieline/viewport'

describe('2D dieline viewport', () => {
  it('fits and centers content with padding', () => {
    const transform = fitViewport(200, 100, 448, 248, 24)
    expect(transform.scale).toBe(2)
    expect(transform.offsetX).toBe(24)
    expect(transform.offsetY).toBe(24)
  })

  it('keeps the pointed-at millimetre coordinate fixed while zooming', () => {
    const before = { scale: 2, offsetX: 20, offsetY: 30 }
    const after = zoomViewportAtPoint(before, 220, 230, 4)
    expect((220 - before.offsetX) / before.scale).toBe(
      (220 - after.offsetX) / after.scale,
    )
    expect((230 - before.offsetY) / before.scale).toBe(
      (230 - after.offsetY) / after.scale,
    )
  })

  it('centers actual CSS size at 96 DPI', () => {
    const transform = centerViewportAtScale(100, 50, 500, 300, CSS_PX_PER_MM)
    expect(transform.scale).toBeCloseTo(3.7795, 4)
    expect(transform.offsetX).toBeCloseTo((500 - 100 * CSS_PX_PER_MM) / 2)
  })

  it('calculates cover, contain and stretch artwork placements', () => {
    const cover = artworkPlacementForFit('cover', 100, 100, 2000, 1000)
    expect(cover).toMatchObject({ xMm: -50, yMm: 0, widthMm: 200, heightMm: 100 })

    const contain = artworkPlacementForFit('contain', 100, 100, 2000, 1000)
    expect(contain).toMatchObject({ xMm: 0, yMm: 25, widthMm: 100, heightMm: 50 })

    const stretch = artworkPlacementForFit('stretch', 120, 80, 2000, 1000)
    expect(stretch).toMatchObject({ xMm: 0, yMm: 0, widthMm: 120, heightMm: 80 })
  })

  it('accounts for rotation in placement aspect and effective DPI', () => {
    const placement = artworkPlacementForFit('contain', 100, 100, 2000, 1000, {
      xMm: 0,
      yMm: 0,
      widthMm: 100,
      heightMm: 100,
      rotationDeg: 90,
      opacity: 0.8,
    })
    expect(placement).toMatchObject({ xMm: 25, yMm: 0, widthMm: 50, heightMm: 100 })
    expect(effectiveArtworkDpi(2000, 1000, placement)).toBeCloseTo(508, 0)
  })

  it('injects preview artwork below bleed and cut linework', () => {
    const doc = buildDielineDocument('card', DEFAULT_TEMPLATE_PARAMS.card)
    const svg = sheetToSvg(doc, 0)
    const preview = injectArtworkIntoSvg(svg, 'blob:test&art', {
      xMm: 0,
      yMm: 0,
      widthMm: doc.sheets[0].widthMm,
      heightMm: doc.sheets[0].heightMm,
      rotationDeg: 0,
      opacity: 0.85,
    })
    expect(preview).toContain('id="ARTWORK_PREVIEW"')
    expect(preview).toContain('href="blob:test&amp;art"')
    expect(preview.indexOf('ARTWORK_PREVIEW')).toBeLessThan(preview.indexOf('id="BLEED"'))
    expect(preview.indexOf('ARTWORK_PREVIEW')).toBeLessThan(preview.indexOf('id="CUT"'))
    expect(svg).not.toContain('ARTWORK_PREVIEW')
  })
})
