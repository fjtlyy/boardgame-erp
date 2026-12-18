import { describe, expect, it } from 'vitest'

import { dielineDocToPdf } from '@/lib/dieline/pdf-v2'
import {
  DEFAULT_TEMPLATE_PARAMS,
  defaultParamsByTemplate,
  parseSavedToolState,
} from '@/lib/dieline/presets'
import { dielineDocToDxfZip, dielineDocToSvgZip, sheetToDxf, sheetToSvg } from '@/lib/dieline/svg-dxf'
import {
  buildGameMapDieline,
  buildGameTilesDieline,
  buildPaperInsertDieline,
  buildPlayerBoardDieline,
  buildScorePadDieline,
  buildStandeeBaseDieline,
  buildStandeeDieline,
  buildTokenSheetDieline,
} from '@/lib/dieline/templates-accessories-extra'
import { DIELINE_CATALOG } from '@/lib/dieline/types'

const docs = () => [
  buildPlayerBoardDieline({ widthMm: 220, heightMm: 160 }),
  buildStandeeDieline({ widthMm: 55, heightMm: 90 }),
  buildStandeeBaseDieline({ lengthMm: 55, widthMm: 28 }),
  buildGameTilesDieline({ sheetWidthMm: 280, sheetHeightMm: 200 }),
  buildTokenSheetDieline({ sheetWidthMm: 280, sheetHeightMm: 200 }),
  buildPaperInsertDieline({ lengthMm: 280, widthMm: 200, heightMm: 45 }),
  buildGameMapDieline({ widthMm: 560, heightMm: 420 }),
  buildScorePadDieline({ widthMm: 140, heightMm: 200 }),
]

describe('board-game accessory template completion batch', () => {
  it('registers eight accessory templates with independent defaults', () => {
    const ids = docs().map((doc) => doc.templateId)
    expect(ids).toHaveLength(8)
    expect(new Set(ids).size).toBe(8)
    for (const id of ids) {
      expect(DIELINE_CATALOG.some((item) => item.id === id && item.category === 'boardgame')).toBe(true)
      expect(DEFAULT_TEMPLATE_PARAMS[id]).toBeTruthy()
      expect(defaultParamsByTemplate()[id]).toEqual(DEFAULT_TEMPLATE_PARAMS[id])
    }
    expect(DIELINE_CATALOG).toHaveLength(46)
  })

  it('builds complete geometry with factory-confirmation warnings', () => {
    const byId = Object.fromEntries(docs().map((doc) => [doc.templateId, doc]))
    expect(byId.player_board.sheets.map((sheet) => sheet.partCode)).toEqual([
      'PLAYER_BOARD_FACE',
      'PLAYER_BOARD_CORE',
      'PLAYER_BOARD_BACKING',
    ])
    expect(byId.score_pad.sheets.map((sheet) => sheet.partCode)).toEqual([
      'SCORE_PAD_COVER',
      'SCORE_PAD_PAGE',
    ])
    expect(byId.standee.sheets[0].cutPolygons[0]).toHaveLength(10)
    expect(byId.standee_base.sheets[0].roundedRects.filter((rect) => rect.layer === 'CUT')).toHaveLength(2)
    expect(byId.game_tiles.finishedSizeLabel).toContain('8 块')
    expect(byId.token_sheet.sheets[0].circles).toHaveLength(40)
    expect(byId.paper_insert.sheets[0].guides).toHaveLength(2)
    expect(byId.game_map.sheets[0].creases).toHaveLength(2)
    expect(byId.score_pad.sheets[1].perforations).toHaveLength(1)

    for (const doc of docs()) {
      expect(doc.preview3d?.kind).toBe('boardgame_accessory')
      expect(doc.netAreaM2).toBeGreaterThan(0)
      expect(doc.warnings.join(' ')).toMatch(/待.*确认/)
      for (const sheet of doc.sheets) {
        expect(sheet.widthMm).toBeGreaterThan(0)
        expect(sheet.heightMm).toBeGreaterThan(0)
        expect(
          sheet.cutPolygons.length + sheet.roundedRects.length + sheet.circles.length,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('exports every accessory template through SVG, DXF, ZIP and PDF', async () => {
    for (const doc of docs()) {
      expect(sheetToSvg(doc, 0)).toContain('<svg')
      expect(sheetToDxf(doc, 0)).toContain('SECTION')
      expect((await dielineDocToSvgZip(doc).arrayBuffer()).byteLength).toBeGreaterThan(100)
      expect((await dielineDocToDxfZip(doc).arrayBuffer()).byteLength).toBeGreaterThan(100)
      const pdf = Buffer.from(await dielineDocToPdf(doc, { mode: 'production' }).arrayBuffer())
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
      expect(pdf.toString('latin1')).toContain('/OCProperties')
    }
  })

  it('validates fit and quantity instead of producing impossible layouts', () => {
    expect(() => buildStandeeDieline({ widthMm: 55, heightMm: 90, tabWidthMm: 55 })).toThrow(
      '插脚宽度须小于立牌宽度',
    )
    expect(() =>
      buildStandeeBaseDieline({ lengthMm: 40, widthMm: 24, slotLengthMm: 36 }),
    ).toThrow('插槽过大')
    expect(() =>
      buildTokenSheetDieline({ sheetWidthMm: 280, sheetHeightMm: 200, targetQuantity: 100 }),
    ).toThrow('超过单张容量')
    expect(() =>
      buildGameTilesDieline({
        sheetWidthMm: 100,
        sheetHeightMm: 100,
        tileWidthMm: 95,
        tileHeightMm: 95,
        marginMm: 10,
      }),
    ).toThrow('无法排入拼块')
    expect(() =>
      buildScorePadDieline({ widthMm: 140, heightMm: 200, tearOffsetMm: 60, safeMm: 20 }),
    ).not.toThrow()
  })

  it('restores accessory parameters independently from saved tool state', () => {
    const paramsByTemplate = defaultParamsByTemplate()
    paramsByTemplate.standee = { ...paramsByTemplate.standee, widthMm: 66 }
    paramsByTemplate.token_sheet = { ...paramsByTemplate.token_sheet, tokenShape: 'hex', targetQuantity: 24 }
    paramsByTemplate.game_map = { ...paramsByTemplate.game_map, foldType: 'accordion' }
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'standee',
        paramsByTemplate,
        layers: {},
        pdfMode: 'annotated',
        category: 'boardgame',
        search: 'standee',
      }),
    )
    expect(restored?.paramsByTemplate.standee.widthMm).toBe(66)
    expect(restored?.paramsByTemplate.standee_base.lengthMm).toBe(55)
    expect(restored?.paramsByTemplate.token_sheet.tokenShape).toBe('hex')
    expect(restored?.paramsByTemplate.game_map.foldType).toBe('accordion')
  })
})
