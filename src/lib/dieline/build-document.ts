import {
  buildBoxDieline,
  buildCardDieline,
  buildRigidBoxDieline,
  type BoxType,
} from '@/lib/box-dieline'

import { sanitizeTemplateParams, type DielineTemplateParams } from './presets'
import {
  buildGameMapDieline,
  buildGameTilesDieline,
  buildPaperInsertDieline,
  buildPlayerBoardDieline,
  buildScorePadDieline,
  buildStandeeBaseDieline,
  buildStandeeDieline,
  buildTokenSheetDieline,
  type AccessoryTokenShape,
  type GameMapFoldType,
  type ScorePadGlueEdge,
} from './templates-accessories-extra'
import {
  buildBoardDieline,
  buildCardDividerDieline,
  buildPunchboardDieline,
  type BoardFoldType,
  type TokenShape,
} from './templates-boardgame'
import {
  buildBusinessCardDieline,
  buildEnvelopeDieline,
  buildFlyerDieline,
  buildLabelDieline,
  buildPostcardDieline,
  buildStickerSheetDieline,
  buildWrappingPaperDieline,
  type StickerShape,
} from './templates-commercial-extra'
import {
  boxDielineToDocument,
  cardDielineToDocument,
  rigidBoxToDocument,
} from './templates-legacy'
import {
  buildBookBoxDieline,
  buildDrawerDieline,
  buildFefco0201Dieline,
} from './templates-packaging'
import {
  buildAutoBottomDieline,
  buildFefco0427Dieline,
  buildGableDieline,
  buildHexBoxDieline,
  buildOctagonBoxDieline,
  buildSleeveDieline,
  buildTelescopicDieline,
  buildTraySleeveDieline,
  buildTriangleBoxDieline,
  buildTubeBoxDieline,
} from './templates-packaging-extra'
import {
  buildBellyBandDieline,
  buildHangTagDieline,
  buildLeafletDieline,
  type LeafletFoldType,
} from './templates-print'
import {
  buildAccordionManualDieline,
  buildBookletCoverDieline,
  buildDustJacketDieline,
  buildHardcoverCaseDieline,
  buildPerfectBoundDieline,
  buildSingleSheetManualDieline,
  buildSpiralBookDieline,
} from './templates-publishing-extra'
import type { DielineDocument, V2TemplateId } from './types'

/**
 * Builds any catalog template from its persisted parameter record.
 * This is the shared path used by whole-project export; the interactive editor
 * keeps its existing live-preview objects for legacy 3D rendering.
 */
export function buildDielineDocument(
  templateId: V2TemplateId,
  rawParams: DielineTemplateParams,
): DielineDocument {
  const params = sanitizeTemplateParams(templateId, rawParams)
  const n = (key: string, fallback = 0) =>
    typeof params[key] === 'number' ? (params[key] as number) : fallback
  const s = (key: string, fallback: string) =>
    typeof params[key] === 'string' ? (params[key] as string) : fallback
  const b = (key: string, fallback = false) =>
    typeof params[key] === 'boolean' ? (params[key] as boolean) : fallback

  switch (templateId) {
    case 'tuck_end':
    case 'lock_bottom':
    case 'mailer':
      return boxDielineToDocument(
        buildBoxDieline({
          boxType: templateId as BoxType,
          lengthMm: n('lengthMm'),
          widthMm: n('widthMm'),
          heightMm: n('heightMm'),
          thicknessMm: n('thicknessMm'),
          glueFlapMm: n('glueFlapMm'),
          tongueMm: n('tongueMm'),
          tuckStyle: s('tuckStyle', 'reverse') === 'straight' ? 'straight' : 'reverse',
        }),
      )
    case 'rigid':
      return rigidBoxToDocument(
        buildRigidBoxDieline({
          lengthMm: n('lengthMm'),
          widthMm: n('widthMm'),
          heightMm: n('heightMm'),
          boardThicknessMm: n('boardThicknessMm', 2),
          turnInMm: n('turnInMm', 15),
          bleedMm: n('bleedMm', 3),
          clearanceMm: n('clearanceMm', 0.5),
        }),
      )
    case 'card':
      return cardDielineToDocument(
        buildCardDieline({
          widthMm: n('widthMm'),
          heightMm: n('heightMm'),
          radiusMm: n('radiusMm'),
          bleedMm: n('bleedMm', 3),
          safeMm: n('safeMm', 3),
        }),
      )
    case 'drawer':
      return buildDrawerDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        clearanceMm: n('clearanceMm', 1.5),
        turnInMm: n('turnInMm', 15),
        bleedMm: n('bleedMm', 3),
        thumbNotch: b('thumbNotch', true),
      })
    case 'book_box':
      return buildBookBoxDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        flapMm: n('flapWidthMm', 45),
        turnInMm: n('turnInMm', 15),
        bleedMm: n('bleedMm', 3),
        hasMagnet: b('hasMagnet', true),
      })
    case 'fefco_0201':
      return buildFefco0201Dieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        fluteThicknessMm: n('fluteThicknessMm', 3),
        glueFlapMm: n('overlapMm', 35),
        slotWidthMm: n('slotWidthMm', 6),
        bleedMm: n('bleedMm', 3),
      })
    case 'auto_bottom':
      return buildAutoBottomDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        tongueMm: n('tongueMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'telescopic':
      return buildTelescopicDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        lidDepthMm: n('lidDepthMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        clearanceMm: n('clearanceMm'),
        turnInMm: n('turnInMm', 15),
        bleedMm: n('bleedMm', 3),
      })
    case 'fefco_0427':
      return buildFefco0427Dieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        fluteThicknessMm: n('fluteThicknessMm', 3),
        tuckMm: n('tuckMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'gable':
      return buildGableDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        handleHeightMm: n('handleHeightMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'sleeve':
      return buildSleeveDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        clearanceMm: n('clearanceMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'tray_sleeve':
      return buildTraySleeveDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        clearanceMm: n('clearanceMm'),
        turnInMm: n('turnInMm', 15),
        bleedMm: n('bleedMm', 3),
      })
    case 'hex_box':
      return buildHexBoxDieline({
        sideMm: n('sideMm'),
        heightMm: n('heightMm'),
        lidHeightMm: n('lidHeightMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        clearanceMm: n('clearanceMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'octagon_box':
      return buildOctagonBoxDieline({
        sideMm: n('sideMm'),
        heightMm: n('heightMm'),
        lidHeightMm: n('lidHeightMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        clearanceMm: n('clearanceMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'tube_box':
      return buildTubeBoxDieline({
        diameterMm: n('diameterMm'),
        heightMm: n('heightMm'),
        lidHeightMm: n('lidHeightMm'),
        overlapMm: n('overlapMm'),
        thicknessMm: n('thicknessMm'),
        clearanceMm: n('clearanceMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'triangle_box':
      return buildTriangleBoxDieline({
        sideMm: n('sideMm'),
        lengthMm: n('lengthMm'),
        thicknessMm: n('thicknessMm'),
        glueFlapMm: n('glueFlapMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'player_board':
      return buildPlayerBoardDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        wrapMm: n('wrapMm', 15),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'standee':
      return buildStandeeDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        tabWidthMm: n('tabWidthMm'),
        tabHeightMm: n('tabHeightMm'),
        thicknessMm: n('thicknessMm', 2),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 3),
      })
    case 'standee_base':
      return buildStandeeBaseDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        slotLengthMm: n('slotLengthMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        clearanceMm: n('clearanceMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'game_tiles':
      return buildGameTilesDieline({
        sheetWidthMm: n('sheetWidthMm'),
        sheetHeightMm: n('sheetHeightMm'),
        tileWidthMm: n('tileWidthMm'),
        tileHeightMm: n('tileHeightMm'),
        marginMm: n('marginMm'),
        gapMm: n('gapMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
        boardThicknessMm: n('boardThicknessMm', 2),
      })
    case 'token_sheet':
      return buildTokenSheetDieline({
        sheetWidthMm: n('sheetWidthMm'),
        sheetHeightMm: n('sheetHeightMm'),
        tokenShape: s('tokenShape', 'circle') as AccessoryTokenShape,
        tokenSizeMm: n('tokenSizeMm'),
        targetQuantity: n('targetQuantity'),
        marginMm: n('marginMm'),
        gapMm: n('gapMm'),
        bleedMm: n('bleedMm', 3),
        thicknessMm: n('thicknessMm'),
      })
    case 'paper_insert':
      return buildPaperInsertDieline({
        lengthMm: n('lengthMm'),
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        dividerCols: n('dividerCols'),
        dividerRows: n('dividerRows'),
        glueFlapMm: n('glueFlapMm'),
        thicknessMm: n('thicknessMm'),
        bleedMm: n('bleedMm', 3),
      })
    case 'game_map':
      return buildGameMapDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        foldType: s('foldType', 'quad_fold') as GameMapFoldType,
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
        paperThicknessMm: n('paperThicknessMm'),
      })
    case 'score_pad':
      return buildScorePadDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        pages: n('pages'),
        glueEdge: s('glueEdge', 'top') as ScorePadGlueEdge,
        glueWidthMm: n('glueWidthMm'),
        tearOffsetMm: n('tearOffsetMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'perfect_bound':
      return buildPerfectBoundDieline({
        pageWidthMm: n('pageWidthMm'),
        pageHeightMm: n('pageHeightMm'),
        pages: n('pages'),
        paperThicknessMm: n('paperThicknessMm'),
        spineWidthMm: n('spineWidthMm'),
        hingeMm: n('hingeMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'hardcover_case':
      return buildHardcoverCaseDieline({
        trimWidthMm: n('trimWidthMm'),
        trimHeightMm: n('trimHeightMm'),
        spineWidthMm: n('spineWidthMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        squareMm: n('squareMm'),
        hingeGapMm: n('hingeGapMm'),
        turnInMm: n('turnInMm', 15),
        bleedMm: n('bleedMm', 3),
      })
    case 'dust_jacket':
      return buildDustJacketDieline({
        bookWidthMm: n('bookWidthMm'),
        bookHeightMm: n('bookHeightMm'),
        spineWidthMm: n('spineWidthMm'),
        flapWidthMm: n('flapWidthMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'spiral_book':
      return buildSpiralBookDieline({
        pageWidthMm: n('pageWidthMm'),
        pageHeightMm: n('pageHeightMm'),
        pages: n('pages'),
        holePitchMm: n('holePitchMm'),
        holeDiameterMm: n('holeDiameterMm'),
        holeMarginMm: n('holeMarginMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 8),
      })
    case 'accordion_manual':
      return buildAccordionManualDieline({
        panelWidthMm: n('panelWidthMm'),
        panelHeightMm: n('panelHeightMm'),
        panels: n('panels'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 4),
        paperThicknessMm: n('paperThicknessMm'),
      })
    case 'single_sheet_manual':
      return buildSingleSheetManualDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        columns: n('columns'),
        rows: n('rows'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
        paperThicknessMm: n('paperThicknessMm'),
      })
    case 'booklet_cover':
      return buildBookletCoverDieline({
        pageWidthMm: n('pageWidthMm'),
        pageHeightMm: n('pageHeightMm'),
        flapWidthMm: n('flapWidthMm'),
        pages: n('pages'),
        paperThicknessMm: n('paperThicknessMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'label':
      return buildLabelDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 2),
        safeMm: n('safeMm', 3),
        peelTabMm: n('peelTabMm'),
      })
    case 'sticker_sheet':
      return buildStickerSheetDieline({
        sheetWidthMm: n('sheetWidthMm'),
        sheetHeightMm: n('sheetHeightMm'),
        stickerWidthMm: n('stickerWidthMm'),
        stickerHeightMm: n('stickerHeightMm'),
        shape: s('stickerShape', 'circle') as StickerShape,
        marginMm: n('marginMm'),
        gapMm: n('gapMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 2),
        safeMm: n('safeMm', 3),
      })
    case 'envelope':
      return buildEnvelopeDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        flapHeightMm: n('flapHeightMm'),
        sideFlapMm: n('sideFlapMm'),
        bottomFlapMm: n('bottomFlapMm'),
        windowWidthMm: n('windowWidthMm'),
        windowHeightMm: n('windowHeightMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'business_card':
      return buildBusinessCardDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 4),
      })
    case 'flyer':
      return buildFlyerDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        columns: n('columns'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 6),
        paperThicknessMm: n('paperThicknessMm'),
      })
    case 'postcard':
      return buildPostcardDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 5),
      })
    case 'wrapping_paper':
      return buildWrappingPaperDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        repeatWidthMm: n('repeatWidthMm'),
        repeatHeightMm: n('repeatHeightMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 6),
        paperThicknessMm: n('paperThicknessMm'),
      })
    case 'board':
      return buildBoardDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        foldType: s('foldType', 'quad_fold') as BoardFoldType,
        boardThicknessMm: n('boardThicknessMm', 2),
        wrapMm: n('wrapMm', 15),
        bleedMm: n('bleedMm', 3),
        coreGapMm: n('coreGapMm', 3),
      })
    case 'punchboard':
      return buildPunchboardDieline({
        sheetWidthMm: n('sheetWidthMm'),
        sheetHeightMm: n('sheetHeightMm'),
        boardThicknessMm: n('boardThicknessMm', 2),
        marginMm: n('marginMm', 12),
        tokenShape: s('tokenShape', 'circle') as TokenShape,
        tokenSizeMm: n('tokenSizeMm'),
        gapMm: n('gapMm', 3),
        bleedMm: n('bleedMm', 3),
        nickCount: n('nickCount', 2),
      })
    case 'card_divider':
      return buildCardDividerDieline({
        widthMm: n('widthMm'),
        bodyHeightMm: n('bodyHeightMm'),
        tabHeightMm: n('tabHeightMm', 12),
        tabWidthMm: n('tabWidthMm', 30),
        tabPosition: s('tabPosition', 'left') as 'left' | 'center' | 'right',
        radiusMm: n('radiusMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 3),
      })
    case 'leaflet':
      return buildLeafletDieline({
        panelWidthMm: n('pageWidthMm'),
        panelHeightMm: n('pageHeightMm'),
        foldType: s('foldType', 'tri_roll') as LeafletFoldType,
        pages: n('pages', 12),
        paperThicknessMm: n('paperThicknessMm'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 3),
      })
    case 'belly_band':
      return buildBellyBandDieline({
        boxLengthMm: n('lengthMm'),
        boxWidthMm: n('widthMm'),
        boxHeightMm: n('heightMm'),
        bandWidthMm: n('bandWidthMm'),
        paperThicknessMm: n('paperThicknessMm'),
        overlapMm: n('overlapMm', 20),
        bleedMm: n('bleedMm', 3),
      })
    case 'hang_tag':
      return buildHangTagDieline({
        widthMm: n('widthMm'),
        heightMm: n('heightMm'),
        radiusMm: n('radiusMm'),
        holeDiameterMm: n('holeDiameterMm', 4),
        holeOffsetTopMm: n('holeOffsetMm', 10),
        folded: b('folded'),
        bleedMm: n('bleedMm', 3),
        safeMm: n('safeMm', 3),
      })
  }
}
