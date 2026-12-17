import { describe, expect, it } from 'vitest'

import { buildBoxDieline, dielineToDxf, dielineToSvg } from '@/lib/box-dieline'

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
})
