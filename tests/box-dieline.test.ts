import { describe, expect, it } from 'vitest'

import {
  buildBoxDieline,
  buildCardDieline,
  buildRigidBoxDieline,
  cardToDxf,
  cardToSvg,
  dielineToDxf,
  dielineToSvg,
  rigidPartToDxf,
  rigidPartToSvg,
} from '@/lib/box-dieline'
import { boxDielineToPdf, cardToPdf, rigidBoxToPdf } from '@/lib/dieline-pdf'

describe('box dieline geometry', () => {
  it('builds a tuck-end envelope from panel dimensions', () => {
    const dieline = buildBoxDieline({
      boxType: 'tuck_end',
      lengthMm: 120,
      widthMm: 80,
      heightMm: 40,
      glueFlapMm: 15,
      tongueMm: 15,
    })

    expect(dieline.envelopeWidthMm).toBe(415)
    expect(dieline.envelopeHeightMm).toBe(230)
    expect(dieline.panels.find((panel) => panel.code === 'front')).toMatchObject({
      widthMm: 120,
      heightMm: 40,
    })
    expect(dieline.cutOutline.length).toBeGreaterThan(20)
    expect(dieline.creases.length).toBeGreaterThan(5)
    expect(dieline.netAreaM2).toBeGreaterThan(0)
  })

  it('uses a lock allowance for the lock-bottom box', () => {
    const dieline = buildBoxDieline({
      boxType: 'lock_bottom',
      lengthMm: 120,
      widthMm: 80,
      heightMm: 40,
      glueFlapMm: 15,
      tongueMm: 15,
    })

    expect(dieline.lockAllowanceMm).toBe(12)
    expect(dieline.envelopeHeightMm).toBe(227)
    expect(dieline.panels.find((panel) => panel.code === 'bottom')?.name).toBe('扣底')
  })

  it('builds a mailer envelope and hinge panels', () => {
    const dieline = buildBoxDieline({
      boxType: 'mailer',
      lengthMm: 180,
      widthMm: 120,
      heightMm: 60,
      tongueMm: 30,
    })

    expect(dieline.sideFlapMm).toBe(45)
    expect(dieline.envelopeWidthMm).toBe(390)
    expect(dieline.envelopeHeightMm).toBe(390)
    expect(dieline.panels.map((panel) => panel.code)).toContain('lid')
    expect(dieline.panels.map((panel) => panel.code)).toContain('base')
  })

  it('exports layered SVG and DXF with dimensions', () => {
    const dieline = buildBoxDieline({
      boxType: 'tuck_end',
      lengthMm: 120,
      widthMm: 80,
      heightMm: 40,
    })
    const svg = dielineToSvg(dieline)
    const dxf = dielineToDxf(dieline)

    expect(svg).toContain('id="CUT"')
    expect(svg).toContain('id="CREASE"')
    expect(svg).toContain('id="DIMENSION"')
    expect(svg).toContain('120 L')
    expect(dxf).toContain('CUT')
    expect(dxf).toContain('CREASE')
    expect(dxf).toContain('DIMENSION')
    expect(dxf).toContain('$INSUNITS')
  })

  it('rejects impossible dimensions instead of silently drawing', () => {
    expect(() =>
      buildBoxDieline({ boxType: 'tuck_end', lengthMm: 10, widthMm: 80, heightMm: 40 }),
    ).toThrow('长度 L')
  })

  it('builds card bleed and safe geometry with matching corner radii', () => {
    const card = buildCardDieline({ widthMm: 63, heightMm: 88, radiusMm: 3, bleedMm: 3, safeMm: 3 })
    expect(card).toMatchObject({
      bleedWidthMm: 69,
      bleedHeightMm: 94,
      bleedRadiusMm: 6,
      safeWidthMm: 57,
      safeHeightMm: 82,
      safeRadiusMm: 0,
    })
    expect(cardToSvg(card)).toContain('id="BLEED"')
    expect(cardToDxf(card)).toContain('CARD 63x88 R3')
  })

  it('derives the rigid-box base from board thickness and clearance', () => {
    const rigid = buildRigidBoxDieline({
      lengthMm: 150,
      widthMm: 100,
      heightMm: 50,
      boardThicknessMm: 2,
      turnInMm: 15,
      bleedMm: 3,
    })
    expect(rigid.base).toMatchObject({ lengthMm: 145, widthMm: 95, heightMm: 48 })
    expect(rigid.lid.envelopeWidthMm).toBe(280)
    expect(rigid.lid.envelopeHeightMm).toBe(230)
    expect(rigidPartToSvg(rigid, rigid.lid)).toContain('id="BLEED"')
    expect(rigidPartToDxf(rigid.base)).toContain('RIGID BASE 145x95x48')
  })

  it('exports 1:1 vector PDFs with fixed company information and calibration', async () => {
    const boxPdf = await boxDielineToPdf(
      buildBoxDieline({ boxType: 'tuck_end', lengthMm: 120, widthMm: 80, heightMm: 40 }),
    ).text()
    const cardPdf = await cardToPdf(
      buildCardDieline({ widthMm: 63, heightMm: 88, radiusMm: 3 }),
    ).text()
    const rigidPdf = await rigidBoxToPdf(
      buildRigidBoxDieline({ lengthMm: 150, widthMm: 100, heightMm: 50, boardThicknessMm: 2 }),
    ).text()

    for (const pdf of [boxPdf, cardPdf, rigidPdf]) {
      expect(pdf.startsWith('%PDF-1.4')).toBe(true)
      expect(pdf).toContain('HAOCHI TRADING')
      expect(pdf).toContain('100 mm calibration ruler')
      expect(pdf).toContain('/MediaBox')
    }
    expect(rigidPdf).toContain('/Count 2')
    expect(cardPdf).toContain('CARD DIE-LINE TEMPLATE: 63 x 88 mm')
  })

it('reverse tuck card box 66x91x22.5 matches the reference flat size', () => {
  const box = buildBoxDieline({
    boxType: 'tuck_end',
    lengthMm: 66,
    widthMm: 22.5,
    heightMm: 91,
    thicknessMm: 0.4,
    glueFlapMm: 14,
    tongueMm: 17.6,
  })
  expect(box.envelopeWidthMm).toBe(191)
  expect(box.envelopeHeightMm).toBe(171.2)
  const topLid = box.panels.find((panel) => panel.code === 'top_lid')
  const bottomLid = box.panels.find((panel) => panel.code === 'bottom')
  const back = box.panels.find((panel) => panel.code === 'back')
  const front = box.panels.find((panel) => panel.code === 'front')
  expect(topLid?.x).toBe(back?.x)
  expect(bottomLid?.x).toBe(front?.x)
  expect(box.panels.some((panel) => panel.code === 'bottom_tongue')).toBe(true)
})

  it('straight tuck keeps both lids on the back panel', () => {
    const box = buildBoxDieline({
      boxType: 'tuck_end',
      tuckStyle: 'straight',
      lengthMm: 66,
      widthMm: 22.5,
      heightMm: 91,
      thicknessMm: 0.4,
      glueFlapMm: 14,
      tongueMm: 17.6,
    })
    expect(box.tuckStyle).toBe('straight')
    expect(box.envelopeWidthMm).toBe(191)
    expect(box.envelopeHeightMm).toBe(171.2)
    const back = box.panels.find((panel) => panel.code === 'back')
    expect(box.panels.find((panel) => panel.code === 'top_lid')?.x).toBe(back?.x)
    expect(box.panels.find((panel) => panel.code === 'bottom')?.x).toBe(back?.x)
    expect(box.panels.find((panel) => panel.code === 'bottom_tongue')?.x).toBe(
      (back?.x ?? 0) + 4.62,
    )
  })
})
