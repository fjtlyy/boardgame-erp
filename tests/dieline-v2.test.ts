import { describe, expect, it } from 'vitest'

import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  exportPresetJson,
  importPresetJson,
  parseSavedToolState,
  parseUserPresets,
} from '@/lib/dieline/presets'
import { sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  buildBoardDieline,
  buildCardDividerDieline,
  buildPunchboardDieline,
} from '@/lib/dieline/templates-boardgame'
import {
  buildBookBoxDieline,
  buildDrawerDieline,
  buildFefco0201Dieline,
} from '@/lib/dieline/templates-packaging'
import {
  buildBellyBandDieline,
  buildHangTagDieline,
  buildLeafletDieline,
} from '@/lib/dieline/templates-print'
import { DEFAULT_LAYER_OPTIONS, DIELINE_CATALOG } from '@/lib/dieline/types'

describe('HaoChi Die-Line Studio V2 目录与新模板几何', () => {
  it('目录包含五大分类共 46 套模板（原 14 套 + 包装 10 套 + 桌游配件 8 套 + 书刊 7 套 + 商业印刷 7 套）', () => {
    expect(DIELINE_CATALOG).toHaveLength(46)
    expect(new Set(DIELINE_CATALOG.map((c) => c.category)).size).toBe(5)
  })

  it('包装新模板：抽屉盒/书型磁吸盒含面纸与灰板芯部件，FEFCO 0201 含瓦楞加放', () => {
    const drawer = buildDrawerDieline({ lengthMm: 140, widthMm: 100, heightMm: 40 })
    expect(drawer.sheets).toHaveLength(3)
    expect(drawer.sheets[0].circles).toHaveLength(0)
    expect(drawer.sheets[0].paths?.[0].commands.filter((c) => c.type === 'arc')).toHaveLength(2)

    const book = buildBookBoxDieline({ lengthMm: 180, widthMm: 130, heightMm: 45, hasMagnet: true })
    expect(book.sheets).toHaveLength(4)
    expect(book.sheets[0].circles.filter((c) => c.layer === 'MAGNET')).toHaveLength(2)

    const rsc = buildFefco0201Dieline({
      lengthMm: 300,
      widthMm: 220,
      heightMm: 180,
      fluteThicknessMm: 3,
      glueFlapMm: 35,
    })
    expect(rsc.sheets).toHaveLength(1)
    expect(rsc.sheets[0].widthMm).toBe(35 + 2 * 303 + 2 * 223)
  })

  it('桌游配件：棋板、筹码板防重叠与桥位、分隔片凸耳', () => {
    const board = buildBoardDieline({ widthMm: 420, heightMm: 420, foldType: 'quad_fold' })
    expect(board.finishedSizeLabel).toContain('210×210')

    const pbCircle = buildPunchboardDieline({
      sheetWidthMm: 280,
      sheetHeightMm: 200,
      marginMm: 12,
      tokenShape: 'circle',
      tokenSizeMm: 25,
      gapMm: 3,
    })
    expect(pbCircle.sheets[0].paths).toHaveLength(9 * 6)
    expect(pbCircle.sheets[0].nicks).toHaveLength(9 * 6 * 2)

    const pbHex = buildPunchboardDieline({
      sheetWidthMm: 280,
      sheetHeightMm: 200,
      tokenShape: 'hex',
      tokenSizeMm: 30,
      gapMm: 2,
    })
    expect(pbHex.sheets[0].paths?.length).toBeGreaterThan(1)
    expect(pbHex.sheets[0].nicks.length).toBe((pbHex.sheets[0].paths?.length ?? 0) * 2)
    expect(() =>
      buildPunchboardDieline({ sheetWidthMm: 100, sheetHeightMm: 100, tokenSizeMm: 95, marginMm: 12 }),
    ).toThrow()

    const div = buildCardDividerDieline({
      widthMm: 66,
      bodyHeightMm: 93,
      tabHeightMm: 12,
      tabWidthMm: 30,
      tabPosition: 'center',
    })
    expect(div.sheets[0].heightMm).toBe(105)
  })

  it('书刊与商业印刷品：骑马钉 4 倍数校验与爬移提示、腰封、吊牌', () => {
    expect(() =>
      buildLeafletDieline({
        panelWidthMm: 120,
        panelHeightMm: 170,
        foldType: 'saddle_booklet',
        pages: 10,
      }),
    ).toThrow('4 的倍数')

    const booklet = buildLeafletDieline({
      panelWidthMm: 120,
      panelHeightMm: 170,
      foldType: 'saddle_booklet',
      pages: 16,
      paperThicknessMm: 0.12,
    })
    expect(booklet.warnings[0]).toContain('爬移量')
    expect(booklet.sheets).toHaveLength(4)

    const band = buildBellyBandDieline({
      boxLengthMm: 150,
      boxWidthMm: 100,
      boxHeightMm: 50,
      bandWidthMm: 50,
    })
    expect(band.sheets[0].creases).toHaveLength(4)

    const tag = buildHangTagDieline({
      widthMm: 50,
      heightMm: 90,
      holeDiameterMm: 4,
      holeOffsetTopMm: 10,
      folded: true,
    })
    expect(tag.sheets[0].widthMm).toBe(100)
    expect(tag.sheets[0].circles).toHaveLength(2)
  })
})

describe('SVG / DXF 图层与 1:1 专色矢量 PDF V2', () => {
  it('sheetToSvg 受图层开关控制，sheetToDxf 输出毫米单位', () => {
    const doc = buildCardDividerDieline({ widthMm: 66, bodyHeightMm: 93 })
    const fullSvg = sheetToSvg(doc, 0, DEFAULT_LAYER_OPTIONS)
    expect(fullSvg).toContain('id="BLEED"')
    expect(fullSvg).toContain('id="DIMENSION"')

    const noBleed = sheetToSvg(doc, 0, { ...DEFAULT_LAYER_OPTIONS, bleed: false, dimensions: false })
    expect(noBleed).not.toContain('id="BLEED"')
    expect(noBleed).not.toContain('id="DIMENSION"')

    const dxf = sheetToDxf(doc, 0)
    expect(dxf).toContain('$INSUNITS')
    expect(dxf).toContain('CUT')
  })

  it('dielineDocToPdf 输出真实 1:1 MediaBox、印前专色 /Separation、双页与生产模式', async () => {
    const book = buildBookBoxDieline({ lengthMm: 180, widthMm: 130, heightMm: 45 })
    const annotatedPdf = await dielineDocToPdf(book, { mode: 'annotated' }).text()
    expect(annotatedPdf.startsWith('%PDF-1.5')).toBe(true)
    expect(annotatedPdf).toContain('/Count 4')
    expect(annotatedPdf).toContain('/Separation /DieCut')
    expect(annotatedPdf).toContain('/Separation /Crease')
    expect(annotatedPdf).toContain('/Separation /Bleed')
    expect(annotatedPdf).toContain('HAOCHI TRADING')
    expect(annotatedPdf).toContain('100 mm calibration ruler')

    const prodPdf = await dielineDocToPdf(book, { mode: 'production' }).text()
    expect(prodPdf).not.toContain('HAOCHI TRADING')
    expect(prodPdf).toContain('/MediaBox')

    // 1:1 物理尺寸检验：production 模式下 width = sheet.widthMm + 32
    const tag = buildHangTagDieline({ widthMm: 50, heightMm: 90 })
    const tagPdf = await dielineDocToPdf(tag, { mode: 'production' }).text()
    const expectedW = Math.round(((50 + 32) * 72) / 25.4 * 100) / 100
    const expectedH = Math.round(((90 + 28) * 72) / 25.4 * 100) / 100
    expect(tagPdf).toContain(`/MediaBox [0 0 ${expectedW} ${expectedH}]`)
  })
})

describe('自定义参数预设 JSON 导入导出与持久化校验', () => {
  it('正常导出/导入预设，损坏或非法模板 ID 拒绝', () => {
    const raw = exportPresetJson({
      schemaVersion: 2,
      id: 'p1',
      name: '标准抽屉盒',
      templateId: 'drawer',
      params: { v2L: 140, v2W: 100, v2H: 40 },
      updatedAt: '2026-12-18',
    })
    const ok = importPresetJson(raw)
    expect(ok.ok).toBe(true)
    expect(importPresetJson('not-json').ok).toBe(false)
    expect(importPresetJson(JSON.stringify({ schemaVersion: 2, templateId: 'hacked' })).ok).toBe(false)
    expect(parseUserPresets('bad')).toEqual([])
    expect(parseSavedToolState('{"schemaVersion":2,"templateId":"book_box","params":{}}')?.templateId).toBe(
      'book_box',
    )
  })
})
