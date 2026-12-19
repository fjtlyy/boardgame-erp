import { normalizeProductName } from './product-identity'
import { parseCardSizeMm } from './paper-order-card-link'

/**
 * 订纸工单手动关联订单（纯逻辑）。
 *
 * 存量订纸工单大量未关联订单（order_id 为空）。手动关联只补关联指针，
 * 不静默改数量/金额/纸规；建议排序只做提示，必须人工确认才落库。
 * 排序口径与订纸历史匹配一致：同一游戏名优先，其次尺寸+数量一致，
 * 再同客户；规格不一致醒目警告，提示重新生成候选核对。
 */

export type PaperLinkPaperFacts = {
  plateName: string | null
  productName: string | null
  customerId: string | null
  customerName: string | null
  cardsPerSet: number | null
  orderSets: number | null
  /** 工单裁切尺寸文本（可能是卡牌尺寸，也可能是纸规大尺寸） */
  cutSize: string | null
  cardSnapshot: Record<string, unknown>
}

export type PaperLinkTargetComponent = {
  orderId: string
  orderCode: string
  orderStatus: string
  customerId: string | null
  customerName: string | null
  orderLineId: string
  productId: string | null
  productName: string | null
  componentId: string
  alias: string | null
  sets: number
  cardsPerSet: number
  sizeMm: string | null
  cardBackMode: string | null
  /** 该部件已有未取消订纸工单编号（防重复占用） */
  existingPaperOrderCode: string | null
  existingPaperOrderId: string | null
}

export type PaperLinkSuggestion = PaperLinkTargetComponent & {
  score: number
  reasons: string[]
  warnings: string[]
}

function snapshotNumber(
  snapshot: Record<string, unknown>,
  key: string,
): number | null {
  const v = Number(snapshot[key])
  return Number.isFinite(v) && v > 0 ? v : null
}

function snapshotString(
  snapshot: Record<string, unknown>,
  key: string,
): string | null {
  const v = snapshot[key]
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** 工单侧卡牌尺寸：快照优先，其次小尺寸 cut_size（大尺寸是纸规不冒充卡牌尺寸）。 */
export function paperFactsCardSize(
  paper: PaperLinkPaperFacts,
): { widthMm: number; heightMm: number; label: string } | null {
  const w = snapshotNumber(paper.cardSnapshot, 'cardWidthMm')
  const h = snapshotNumber(paper.cardSnapshot, 'cardHeightMm')
  if (w && h) return { widthMm: w, heightMm: h, label: `${w}×${h}` }
  const sizeMm = snapshotString(paper.cardSnapshot, 'sizeMm')
  if (sizeMm) {
    const parsed = parseCardSizeMm({ sizeMm })
    if (parsed) return parsed
  }
  if (paper.cutSize) {
    const parsed = parseCardSizeMm({ sizeMm: paper.cutSize })
    // 卡牌边长一般 ≤200mm；更大的 cut_size 是备纸/裁切纸规，不作卡牌尺寸
    if (parsed && parsed.widthMm <= 200 && parsed.heightMm <= 200) return parsed
  }
  return null
}

export function paperFactsCardsPerSet(paper: PaperLinkPaperFacts): number | null {
  return paper.cardsPerSet ?? snapshotNumber(paper.cardSnapshot, 'cardsPerSet')
}

export function paperFactsSets(paper: PaperLinkPaperFacts): number | null {
  return paper.orderSets ?? snapshotNumber(paper.cardSnapshot, 'sets')
}

function sameSize(
  a: { widthMm: number; heightMm: number } | null,
  b: { widthMm: number; heightMm: number } | null,
): boolean {
  if (!a || !b) return false
  return (
    (a.widthMm === b.widthMm && a.heightMm === b.heightMm) ||
    (a.widthMm === b.heightMm && a.heightMm === b.widthMm)
  )
}

/** 规格不一致警告（关联后不静默改数，提示重新生成候选核对）。 */
export function paperLinkSpecWarnings(
  paper: PaperLinkPaperFacts,
  target: PaperLinkTargetComponent,
): string[] {
  const warnings: string[] = []
  const paperCards = paperFactsCardsPerSet(paper)
  if (paperCards !== null && paperCards !== target.cardsPerSet) {
    warnings.push(
      `每套张数不一致（工单 ${paperCards} 张/套，订单 ${target.cardsPerSet} 张/套）`,
    )
  }
  const paperSize = paperFactsCardSize(paper)
  const targetSize = target.sizeMm
    ? parseCardSizeMm({ sizeMm: target.sizeMm })
    : null
  if (paperSize && targetSize && !sameSize(paperSize, targetSize)) {
    warnings.push(
      `卡牌尺寸不一致（工单 ${paperSize.label}mm，订单 ${targetSize.label}mm）`,
    )
  }
  const paperSets = paperFactsSets(paper)
  if (paperSets !== null && paperSets !== target.sets) {
    warnings.push(`套数不一致（工单 ${paperSets} 套，订单 ${target.sets} 套）`)
  }
  const paperBack = snapshotString(paper.cardSnapshot, 'cardBackMode')
  if (paperBack && target.cardBackMode && paperBack !== target.cardBackMode) {
    warnings.push('卡牌背面模式不一致（同一背面/不同背面不同）')
  }
  if (
    paper.customerId &&
    target.customerId &&
    paper.customerId !== target.customerId
  ) {
    warnings.push(
      `客户不一致（工单 ${paper.customerName ?? '未知'}，订单 ${target.customerName ?? '未知'}），关联后客户改为订单客户`,
    )
  }
  if (warnings.length > 0) {
    warnings.push('关联不会自动改数量/金额/纸规，请核对后重新生成候选')
  }
  return warnings
}

/** 建议评分：同游戏名 > 尺寸+数量一致 > 同客户；已占用部件降权但仍展示。 */
export function scorePaperLinkTarget(
  paper: PaperLinkPaperFacts,
  target: PaperLinkTargetComponent,
): PaperLinkSuggestion {
  let score = 0
  const reasons: string[] = []
  const gameNames = [paper.productName, paper.plateName]
    .filter((v): v is string => Boolean(v?.trim()))
    .map((v) => normalizeProductName(v))
  const targetName = target.productName
    ? normalizeProductName(target.productName)
    : null
  if (targetName && gameNames.some((g) => g === targetName)) {
    score += 100
    reasons.push('同一游戏名')
  } else if (
    targetName &&
    gameNames.some((g) => g.includes(targetName) || targetName.includes(g))
  ) {
    score += 60
    reasons.push('版名含游戏名')
  }
  const paperCards = paperFactsCardsPerSet(paper)
  const paperSize = paperFactsCardSize(paper)
  const targetSize = target.sizeMm
    ? parseCardSizeMm({ sizeMm: target.sizeMm })
    : null
  const sizeMatch = sameSize(paperSize, targetSize)
  const qtyMatch = paperCards !== null && paperCards === target.cardsPerSet
  if (sizeMatch && qtyMatch) {
    score += 50
    reasons.push('尺寸及数量一致')
  } else {
    if (sizeMatch) {
      score += 20
      reasons.push('尺寸一致')
    }
    if (qtyMatch) {
      score += 20
      reasons.push('每套张数一致')
    }
  }
  if (paper.customerId && paper.customerId === target.customerId) {
    score += 30
    reasons.push('同一客户')
  }
  const paperSets = paperFactsSets(paper)
  if (paperSets !== null && paperSets === target.sets) {
    score += 10
    reasons.push('套数一致')
  }
  if (target.existingPaperOrderCode) score -= 1000
  return {
    ...target,
    score,
    reasons,
    warnings: paperLinkSpecWarnings(paper, target),
  }
}

export function rankPaperLinkSuggestions(
  paper: PaperLinkPaperFacts,
  targets: PaperLinkTargetComponent[],
): PaperLinkSuggestion[] {
  return targets
    .map((t) => scorePaperLinkTarget(paper, t))
    .sort((a, b) => b.score - a.score || a.orderCode.localeCompare(b.orderCode))
}
