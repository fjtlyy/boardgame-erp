import type {
  BoxDieline,
  CardDieline,
  RigidBoxDieline,
  RigidBoxPart,
} from '@/lib/box-dieline'

import {
  polygonAreaM2,
  rectPolygon,
  round2,
  type DielineDocument,
  type DielineSheet,
  type Point2D,
} from './types'

const BOX_TITLES: Record<BoxDieline['boxType'], { zh: string; en: string }> = {
  tuck_end: { zh: '双插盒（顺插/反插纸卡盒）', en: 'Straight / Reverse Tuck End Card Tuck Box' },
  lock_bottom: { zh: '扣底盒', en: 'Snap Lock Bottom Box' },
  mailer: { zh: '飞机盒', en: 'FEFCO 0427 Mailer' },
}

function shifted(points: Point2D[], dx: number, dy: number): Point2D[] {
  return points.map((point) => ({ x: round2(point.x + dx), y: round2(point.y + dy) }))
}

export function boxDielineToDocument(dieline: BoxDieline): DielineDocument {
  const title =
    dieline.boxType === 'tuck_end'
      ? dieline.tuckStyle === 'straight'
        ? { zh: '双插盒（顺插纸卡盒）', en: 'Straight Tuck End (STE) Card Tuck Box' }
        : { zh: '双插盒（反插纸卡盒）', en: 'Reverse Tuck End (RTE) Card Tuck Box' }
      : BOX_TITLES[dieline.boxType]
  const sheet: DielineSheet = {
    partCode: dieline.boxType.toUpperCase(),
    partName: title.zh,
    widthMm: dieline.envelopeWidthMm,
    heightMm: dieline.envelopeHeightMm,
    bleedPolygons: [],
    cutPolygons: [dieline.cutOutline],
    roundedRects: [],
    circles: [],
    creases: dieline.creases,
    perforations: [],
    glueAreas: dieline.panels
      .filter((panel) => panel.kind === 'glue')
      .map((panel) => ({
        x: panel.x,
        y: panel.y,
        width: panel.widthMm,
        height: panel.heightMm,
      })),
    nicks: [],
    dimensions: dieline.dimensions,
    labels: dieline.panels.map((panel) => ({
      x: round2(panel.x + panel.widthMm / 2),
      y: round2(panel.y + panel.heightMm / 2),
      text: panel.code.toUpperCase(),
    })),
    paths: [],
    guides: [],
  }
  return {
    templateId: dieline.boxType,
    titleZh: title.zh,
    titleEn: title.en,
    fileBase: `${dieline.boxType}${dieline.boxType === 'tuck_end' ? `-${dieline.tuckStyle}` : ''}-${dieline.lengthMm}x${dieline.widthMm}x${dieline.heightMm}-dieline`,
    finishedSizeLabel: `${dieline.lengthMm}×${dieline.widthMm}×${dieline.heightMm} mm`,
    flatSizeLabel: `${dieline.envelopeWidthMm}×${dieline.envelopeHeightMm} mm`,
    netAreaM2: dieline.netAreaM2,
    sheets: [sheet],
    warnings: dieline.warnings,
    meta: [
      { label: '成品尺寸', value: `${dieline.lengthMm} × ${dieline.widthMm} × ${dieline.heightMm} mm` },
      { label: '展开尺寸', value: `${dieline.envelopeWidthMm} × ${dieline.envelopeHeightMm} mm` },
      ...(dieline.boxType === 'tuck_end'
        ? [{ label: '开口方式', value: dieline.tuckStyle === 'straight' ? '顺插（同侧）' : '反插（异侧）' }]
        : []),
      { label: '纸厚', value: `${dieline.thicknessMm} mm` },
      { label: '净面积', value: `${dieline.netAreaM2} m²` },
    ],
    preview3d: null,
  }
}

export function cardDielineToDocument(card: CardDieline): DielineDocument {
  const sheet: DielineSheet = {
    partCode: 'CARD',
    partName: '卡牌',
    widthMm: card.bleedWidthMm,
    heightMm: card.bleedHeightMm,
    bleedPolygons: [],
    cutPolygons: [],
    roundedRects: [
      {
        x: 0,
        y: 0,
        width: card.bleedWidthMm,
        height: card.bleedHeightMm,
        radius: card.bleedRadiusMm,
        layer: 'BLEED',
      },
      {
        x: card.bleedMm,
        y: card.bleedMm,
        width: card.widthMm,
        height: card.heightMm,
        radius: card.radiusMm,
        layer: 'CUT',
      },
      {
        x: card.bleedMm + card.safeMm,
        y: card.bleedMm + card.safeMm,
        width: card.safeWidthMm,
        height: card.safeHeightMm,
        radius: card.safeRadiusMm,
        layer: 'SAFE',
      },
    ],
    circles: [],
    creases: [],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      {
        from: { x: card.bleedMm, y: -8 },
        to: { x: card.bleedMm + card.widthMm, y: -8 },
        label: `${card.widthMm} W`,
        orientation: 'horizontal',
      },
      {
        from: { x: card.bleedWidthMm + 8, y: card.bleedMm },
        to: { x: card.bleedWidthMm + 8, y: card.bleedMm + card.heightMm },
        label: `${card.heightMm} H`,
        orientation: 'vertical',
      },
    ],
    labels: [
      {
        x: card.bleedWidthMm / 2,
        y: card.bleedHeightMm / 2,
        text: `CARD ${card.widthMm}x${card.heightMm} R${card.radiusMm}`,
      },
    ],
    paths: [],
    guides: [],
  }
  return {
    templateId: 'card',
    titleZh: '卡牌',
    titleEn: 'Game Card',
    fileBase: `card-${card.widthMm}x${card.heightMm}-R${card.radiusMm}-dieline`,
    finishedSizeLabel: `${card.widthMm}×${card.heightMm} mm R${card.radiusMm}`,
    flatSizeLabel: `含出血 ${card.bleedWidthMm}×${card.bleedHeightMm} mm`,
    netAreaM2: round2((card.widthMm * card.heightMm) / 1_000_000),
    sheets: [sheet],
    warnings: card.warnings,
    meta: [
      { label: '成品尺寸', value: `${card.widthMm} × ${card.heightMm} mm` },
      { label: '圆角', value: `R${card.radiusMm} mm` },
      { label: '出血 / 安全区', value: `${card.bleedMm} / ${card.safeMm} mm` },
      { label: '含出血尺寸', value: `${card.bleedWidthMm} × ${card.bleedHeightMm} mm` },
    ],
    preview3d: null,
  }
}

function rigidWrapSheet(part: RigidBoxPart): DielineSheet {
  const bleed = part.bleedMm
  return {
    partCode: part.part === 'lid' ? 'LID_WRAP' : 'BASE_WRAP',
    partName: part.part === 'lid' ? '天盖包纸' : '地盒包纸',
    widthMm: round2(part.envelopeWidthMm + bleed * 2),
    heightMm: round2(part.envelopeHeightMm + bleed * 2),
    bleedPolygons: bleed > 0 ? [shifted(part.bleedOutline, bleed, bleed)] : [],
    cutPolygons: [shifted(part.cutOutline, bleed, bleed)],
    roundedRects: [
      {
        x: bleed + part.turnInMm + part.heightMm + part.safeMm,
        y: bleed + part.turnInMm + part.heightMm + part.safeMm,
        width: round2(part.lengthMm - part.safeMm * 2),
        height: round2(part.widthMm - part.safeMm * 2),
        radius: 0,
        layer: 'SAFE',
      },
    ],
    circles: [],
    creases: part.creases.map((crease) => ({
      from: { x: round2(crease.from.x + bleed), y: round2(crease.from.y + bleed) },
      to: { x: round2(crease.to.x + bleed), y: round2(crease.to.y + bleed) },
    })),
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: part.dimensions.map((dimension) => ({
      ...dimension,
      from: { x: round2(dimension.from.x + bleed), y: round2(dimension.from.y + bleed) },
      to: { x: round2(dimension.to.x + bleed), y: round2(dimension.to.y + bleed) },
    })),
    labels: part.panels.map((panel) => ({
      x: round2(bleed + panel.x + panel.widthMm / 2),
      y: round2(bleed + panel.y + panel.heightMm / 2),
      text: panel.code.toUpperCase(),
    })),
    paths: [],
    guides: [],
  }
}

function rigidCoreSheet(
  part: RigidBoxPart,
  boardThicknessMm: number,
): DielineSheet {
  const L = part.lengthMm
  const W = part.widthMm
  const H = part.heightMm
  const flatW = round2(L + 2 * H)
  const flatH = round2(W + 2 * H)
  const cut = [
    { x: H, y: 0 },
    { x: H + L, y: 0 },
    { x: H + L, y: H },
    { x: flatW, y: H },
    { x: flatW, y: H + W },
    { x: H + L, y: H + W },
    { x: H + L, y: flatH },
    { x: H, y: flatH },
    { x: H, y: H + W },
    { x: 0, y: H + W },
    { x: 0, y: H },
    { x: H, y: H },
  ]
  return {
    partCode: part.part === 'lid' ? 'LID_CORE' : 'BASE_CORE',
    partName: part.part === 'lid' ? '天盖灰板芯（V槽预览）' : '地盒灰板芯（V槽预览）',
    widthMm: flatW,
    heightMm: flatH,
    bleedPolygons: [],
    cutPolygons: [cut],
    roundedRects: [],
    circles: [],
    creases: [
      { from: { x: H, y: H }, to: { x: H + L, y: H } },
      { from: { x: H, y: H + W }, to: { x: H + L, y: H + W } },
      { from: { x: H, y: H }, to: { x: H, y: H + W } },
      { from: { x: H + L, y: H }, to: { x: H + L, y: H + W } },
    ],
    perforations: [],
    glueAreas: [],
    nicks: [],
    dimensions: [
      {
        from: { x: 0, y: -10 },
        to: { x: flatW, y: -10 },
        label: `${flatW} core W`,
        orientation: 'horizontal',
      },
      {
        from: { x: flatW + 10, y: 0 },
        to: { x: flatW + 10, y: flatH },
        label: `${flatH} core H`,
        orientation: 'vertical',
      },
    ],
    labels: [
      {
        x: flatW / 2,
        y: flatH / 2,
        text: `${part.part.toUpperCase()} CORE ${L}x${W}x${H} T${boardThicknessMm}`,
      },
    ],
    paths: [],
    guides: [
      { from: { x: H - boardThicknessMm, y: H }, to: { x: H - boardThicknessMm, y: H + W } },
      {
        from: { x: H + L + boardThicknessMm, y: H },
        to: { x: H + L + boardThicknessMm, y: H + W },
      },
    ],
  }
}

export function rigidBoxToDocument(rigid: RigidBoxDieline): DielineDocument {
  const sheets = [
    rigidWrapSheet(rigid.lid),
    rigidWrapSheet(rigid.base),
    rigidCoreSheet(rigid.lid, rigid.boardThicknessMm),
    rigidCoreSheet(rigid.base, rigid.boardThicknessMm),
  ]
  return {
    templateId: 'rigid',
    titleZh: '天地盒',
    titleEn: 'Rigid Lid & Base Box',
    fileBase: `rigid-box-${rigid.lid.lengthMm}x${rigid.lid.widthMm}x${rigid.lid.heightMm}-dieline`,
    finishedSizeLabel: `天盖 ${rigid.lid.lengthMm}×${rigid.lid.widthMm}×${rigid.lid.heightMm} mm`,
    flatSizeLabel: `包纸 ${rigid.lid.envelopeWidthMm}×${rigid.lid.envelopeHeightMm} / ${rigid.base.envelopeWidthMm}×${rigid.base.envelopeHeightMm} mm`,
    netAreaM2: round2(
      sheets.reduce(
        (sum, sheet) =>
          sum + sheet.cutPolygons.reduce((partSum, poly) => partSum + polygonAreaM2(poly), 0),
        0,
      ),
    ),
    sheets,
    warnings: [
      ...rigid.warnings,
      '已增加天盖/地盒灰板芯与 V 槽位置预览；槽宽、槽深和芯板切口仍须待工厂工艺确认。',
    ],
    meta: [
      {
        label: '天盖尺寸',
        value: `${rigid.lid.lengthMm} × ${rigid.lid.widthMm} × ${rigid.lid.heightMm} mm`,
      },
      {
        label: '地盒尺寸',
        value: `${rigid.base.lengthMm} × ${rigid.base.widthMm} × ${rigid.base.heightMm} mm`,
      },
      { label: '灰板厚 / 单边间隙', value: `${rigid.boardThicknessMm} / ${rigid.clearancePerSideMm} mm` },
      { label: '部件', value: '天盖包纸、地盒包纸、天盖灰板芯、地盒灰板芯' },
    ],
    preview3d: null,
  }
}

export function coreCrossSheet(input: {
  partCode: string
  partName: string
  lengthMm: number
  widthMm: number
  heightMm: number
  boardThicknessMm: number
}): DielineSheet {
  const part: RigidBoxPart = {
    part: 'base',
    lengthMm: input.lengthMm,
    widthMm: input.widthMm,
    heightMm: input.heightMm,
    turnInMm: 0,
    tabMm: 0,
    bleedMm: 0,
    safeMm: 3,
    envelopeWidthMm: input.lengthMm + input.heightMm * 2,
    envelopeHeightMm: input.widthMm + input.heightMm * 2,
    panels: [],
    cutOutline: rectPolygon(0, 0, input.lengthMm, input.widthMm),
    bleedOutline: [],
    creases: [],
    dimensions: [],
    warnings: [],
  }
  const sheet = rigidCoreSheet(part, input.boardThicknessMm)
  return { ...sheet, partCode: input.partCode, partName: input.partName }
}
