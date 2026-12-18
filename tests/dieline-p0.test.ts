import { describe, expect, it } from 'vitest'

import {
  buildBoxDieline,
  buildCardDieline,
  buildRigidBoxDieline,
} from '@/lib/box-dieline'
import { dielineDocToPdf, dielinePdfPreflight } from '@/lib/dieline/pdf-v2'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  importPresetJson,
  parseSavedToolState,
  presetParamsForTemplate,
} from '@/lib/dieline/presets'
import {
  dielineDocToDxfZip,
  dielineDocToSvgZip,
  sheetToDxf,
  sheetToSvg,
} from '@/lib/dieline/svg-dxf'
import {
  buildBoardDieline,
  buildCardDividerDieline,
  buildPunchboardDieline,
} from '@/lib/dieline/templates-boardgame'
import {
  boxDielineToDocument,
  cardDielineToDocument,
  rigidBoxToDocument,
} from '@/lib/dieline/templates-legacy'
import {
  buildBellyBandDieline,
  buildHangTagDieline,
  buildLeafletDieline,
} from '@/lib/dieline/templates-print'
import { DEFAULT_LAYER_OPTIONS } from '@/lib/dieline/types'

describe('P0 参数状态与预设校验', () => {
  it('schema v3 完整恢复每个模板的独立参数、图层和 PDF 模式', () => {
    const paramsByTemplate = defaultParamsByTemplate()
    paramsByTemplate.drawer.lengthMm = 222
    paramsByTemplate.book_box.lengthMm = 333
    paramsByTemplate.board.coreGapMm = 4
    const saved = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'drawer',
        paramsByTemplate,
        layers: { cut: false, nick: false },
        pdfMode: 'production',
        category: 'packaging',
        search: 'drawer',
      }),
    )
    expect(saved?.paramsByTemplate.drawer.lengthMm).toBe(222)
    expect(saved?.paramsByTemplate.book_box.lengthMm).toBe(333)
    expect(saved?.paramsByTemplate.board.coreGapMm).toBe(4)
    expect(saved?.layers.cut).toBe(false)
    expect(saved?.layers.crease).toBe(true)
    expect(saved?.pdfMode).toBe('production')
  })

  it('迁移 v1.2 状态，并拒绝非法枚举、超大文件和过多参数', () => {
    const migrated = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 2,
        templateId: 'tuck_end',
        params: { lengthMm: 180, widthMm: 90, heightMm: 50, thicknessMm: 0.6 },
      }),
    )
    expect(migrated?.schemaVersion).toBe(3)
    expect(migrated?.paramsByTemplate.tuck_end.lengthMm).toBe(180)
    expect(migrated?.paramsByTemplate.drawer.lengthMm).toBe(
      DEFAULT_TEMPLATE_PARAMS.drawer.lengthMm,
    )

    const params = presetParamsForTemplate({
      schemaVersion: 2,
      id: 'bad-enum',
      name: 'bad',
      templateId: 'leaflet',
      params: { leafletFoldType: 'hacked', leafletPages: 999999 },
      updatedAt: '2026-12-18',
    })
    expect(params.foldType).toBe(DEFAULT_TEMPLATE_PARAMS.leaflet.foldType)
    expect(params.pages).toBe(DEFAULT_TEMPLATE_PARAMS.leaflet.pages)

    expect(importPresetJson('x'.repeat(64 * 1024 + 1)).ok).toBe(false)
    const tooMany = Object.fromEntries(Array.from({ length: 81 }, (_, i) => [`k${i}`, i]))
    expect(
      importPresetJson(
        JSON.stringify({
          schemaVersion: 2,
          id: 'many',
          name: 'many',
          templateId: 'card',
          params: tooMany,
          updatedAt: '2026-12-18',
        }),
      ).ok,
    ).toBe(false)
  })
})

describe('P0 旧模板统一文档与导出', () => {
  it('双插盒、卡牌、天地盒都进入 DielineDocument，图层和生产 PDF 生效', async () => {
    const box = boxDielineToDocument(
      buildBoxDieline({ boxType: 'tuck_end', lengthMm: 120, widthMm: 80, heightMm: 40 }),
    )
    const card = cardDielineToDocument(
      buildCardDieline({ widthMm: 63, heightMm: 88, radiusMm: 3 }),
    )
    const rigid = rigidBoxToDocument(
      buildRigidBoxDieline({
        lengthMm: 150,
        widthMm: 100,
        heightMm: 50,
        boardThicknessMm: 2,
      }),
    )
    expect(box.sheets[0].glueAreas).toHaveLength(1)
    expect(card.sheets[0].roundedRects.map((r) => r.layer)).toEqual(['BLEED', 'CUT', 'SAFE'])
    expect(rigid.sheets.map((s) => s.partCode)).toEqual([
      'LID_WRAP',
      'BASE_WRAP',
      'LID_CORE',
      'BASE_CORE',
    ])

    const noCutSvg = sheetToSvg(card, 0, { ...DEFAULT_LAYER_OPTIONS, cut: false })
    expect(noCutSvg).not.toContain('id="CUT"')
    const pdf = await dielineDocToPdf(rigid, { mode: 'production' }).text()
    expect(pdf).toContain('/Count 4')
    expect(pdf).toContain('/Separation /DieCut')
    expect(pdf).toContain('/OCProperties')
    expect(pdf).toContain('/GSOverprint')
    expect(pdf).toContain('/OP true')
    expect(pdf).toContain('/TrimBox')
    expect(pdf).toContain('/BleedBox')
    expect(pdf).toContain('/Title <FEFF')
    expect(pdf).not.toContain('HAOCHI TRADING')
    expect(dielinePdfPreflight(rigid, 'production', DEFAULT_LAYER_OPTIONS)[0]).toContain('页数：4')
  })

  it('DXF 保留圆角、粘口、桥位并受图层开关控制；多部件 ZIP 包含全部部件', async () => {
    const tag = buildHangTagDieline({ widthMm: 50, heightMm: 90, radiusMm: 4 })
    const tagDxf = sheetToDxf(tag, 0)
    expect(tagDxf).toContain('\nARC\n')
    expect(sheetToDxf(tag, 0, { ...DEFAULT_LAYER_OPTIONS, cut: false })).not.toContain('\nCUT\n')

    const box = boxDielineToDocument(
      buildBoxDieline({ boxType: 'tuck_end', lengthMm: 120, widthMm: 80, heightMm: 40 }),
    )
    expect(sheetToDxf(box, 0)).toContain('\nGLUE\n')

    const punch = buildPunchboardDieline({
      sheetWidthMm: 280,
      sheetHeightMm: 200,
      tokenShape: 'hex',
      tokenSizeMm: 30,
      gapMm: 2,
      nickCount: 4,
    })
    const punchDxf = sheetToDxf(punch, 0)
    expect(punchDxf).toContain('\nNICK\n')
    expect(sheetToDxf(punch, 0, { ...DEFAULT_LAYER_OPTIONS, nick: false })).not.toContain(
      '\nNICK\n',
    )
    const punchPdf = await dielineDocToPdf(punch, { mode: 'production' }).text()
    expect(punchPdf).toContain('/Separation /Nick')
    expect(punchPdf).toContain('/OCNICK BDC')

    const rigid = rigidBoxToDocument(
      buildRigidBoxDieline({
        lengthMm: 150,
        widthMm: 100,
        heightMm: 50,
        boardThicknessMm: 2,
      }),
    )
    const svgZip = await dielineDocToSvgZip(rigid).text()
    const dxfZip = await dielineDocToDxfZip(rigid).text()
    for (const part of ['lid_wrap', 'base_wrap', 'lid_core', 'base_core']) {
      expect(svgZip).toContain(part)
      expect(dxfZip).toContain(part)
    }
  })
})

describe('P0 几何语义', () => {
  it('分隔片圆角进入切线，凸耳底线是 GUIDE 而不是齿线', () => {
    const divider = buildCardDividerDieline({
      widthMm: 66,
      bodyHeightMm: 93,
      radiusMm: 5,
    })
    expect(divider.sheets[0].perforations).toHaveLength(0)
    expect(divider.sheets[0].guides).toHaveLength(1)
    expect(
      divider.sheets[0].paths
        ?.find((path) => path.layer === 'CUT')
        ?.commands.filter((command) => command.type === 'arc'),
    ).toHaveLength(4)
  })

  it('棋板输出面纸、灰板分片和背纸；骑马钉逐张拼版；十字折为 2×2', () => {
    const board = buildBoardDieline({
      widthMm: 420,
      heightMm: 420,
      foldType: 'quad_fold',
      coreGapMm: 3,
    })
    expect(board.sheets.map((s) => s.partCode)).toEqual([
      'GAME_BOARD',
      'BOARD_CORE',
      'BOARD_BACKING',
    ])
    expect(board.sheets[1].cutPolygons).toHaveLength(4)

    const booklet = buildLeafletDieline({
      panelWidthMm: 120,
      panelHeightMm: 170,
      foldType: 'saddle_booklet',
      pages: 12,
      paperThicknessMm: 0.12,
    })
    expect(booklet.sheets).toHaveLength(3)
    expect(booklet.sheets[0].labels.map((label) => label.text)).toContain('P12')
    expect(booklet.sheets[0].labels.map((label) => label.text)).toContain('P1')
    expect(booklet.sheets[2].creases[0].from.x).toBeLessThan(120)

    const cross = buildLeafletDieline({
      panelWidthMm: 120,
      panelHeightMm: 170,
      foldType: 'cross_fold',
    })
    expect(cross.sheets[0].heightMm).toBe(340)
    expect(cross.sheets[0].roundedRects).toHaveLength(4)
  })

  it('腰封带宽校验与对折吊牌双面板安全区', () => {
    expect(() =>
      buildBellyBandDieline({
        boxLengthMm: 80,
        boxWidthMm: 100,
        boxHeightMm: 50,
        bandWidthMm: 90,
      }),
    ).toThrow('不能大于')
    const tag = buildHangTagDieline({ widthMm: 50, heightMm: 90, folded: true })
    expect(tag.sheets[0].roundedRects.filter((r) => r.layer === 'SAFE')).toHaveLength(2)
  })
})
