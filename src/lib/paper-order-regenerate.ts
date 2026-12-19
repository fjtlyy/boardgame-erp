/**
 * 订纸草稿按新规则重新生成：差异与异常判定（纯函数，可单测）。
 *
 * 背景：规则升级（如历史只带尺寸）不改变订单卡牌规格指纹，
 * 已生成草稿不会自动更新。重新生成必须先预览新旧差异，
 * 手工改过的草稿确认后才覆盖，已确认/已下单不原地修改。
 */

export const PAPER_GENERATION_RULE_VERSION = '2026-12-20.2-production-spoilage'

export type PaperDraftSummary = {
  frontPlates: number | null
  backPlates: number | null
  productionWasteSheets?: number | null
  debugSheets: number | null
  totalSheets: number | null
  estimatedCostCents: number | null
  source: string | null
}

export type PaperRegenerateDecision =
  | { allowed: true; needsManualConfirm: boolean }
  | { allowed: false; reason: string }

export function paperRegenerateDecision(input: {
  status: string
  source: string
  orderId: string | null
  componentId: string | null
}): PaperRegenerateDecision {
  if (!input.orderId || !input.componentId) {
    return {
      allowed: false,
      reason: '工单尚未关联订单卡牌部件，请先手动关联订单再重新生成',
    }
  }
  if (input.status === 'confirmed') {
    return {
      allowed: false,
      reason: '已确认工单不能原地重新生成，请先退回草稿，或新建工单；当前工单已标过期提示核对',
    }
  }
  if (input.status === 'ordered') {
    return {
      allowed: false,
      reason: '已下单工单不能原地重新生成，请新建工单处理；当前工单已标过期提示核对',
    }
  }
  if (input.status !== 'draft') {
    return {
      allowed: false,
      reason: `状态为 ${input.status} 的工单不能重新生成，仅草稿待确认可以`,
    }
  }
  return { allowed: true, needsManualConfirm: input.source === 'manual' }
}

function fmtInt(v: number | null): string {
  return v === null ? '—' : v.toLocaleString('zh-CN')
}

function fmtYuan(cents: number | null): string {
  return cents === null
    ? '价格待确认'
    : `¥${(cents / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
}

export function diffPaperDraftSummary(
  before: PaperDraftSummary,
  after: PaperDraftSummary,
): { changed: boolean; changes: string[] } {
  const changes: string[] = []
  const push = (label: string, b: string, a: string) => {
    if (b !== a) changes.push(`${label} ${b} → ${a}`)
  }
  push('正面版数', fmtInt(before.frontPlates), fmtInt(after.frontPlates))
  push('背面版数', fmtInt(before.backPlates), fmtInt(after.backPlates))
  push('生产放数', `${fmtInt(before.productionWasteSheets ?? null)} 张`, `${fmtInt(after.productionWasteSheets ?? null)} 张`)
  push('调机数量', `${fmtInt(before.debugSheets)} 张`, `${fmtInt(after.debugSheets)} 张`)
  push('订纸总数量', `${fmtInt(before.totalSheets)} 张`, `${fmtInt(after.totalSheets)} 张`)
  push('估算成本', fmtYuan(before.estimatedCostCents), fmtYuan(after.estimatedCostCents))
  return { changed: changes.length > 0, changes }
}

/**
 * 明显异常草稿标记：版数离谱、调机数量超过印刷数量、成本量级异常。
 * 只做醒目提示，不自动改数，最终以重新生成预览差异为准。
 */
export function paperDraftAnomalyReasons(input: {
  frontPlates: number | null
  backPlates: number | null
  productionWasteSheets?: number | null
  debugSheets: number | null
  goodSheets: number | null
  totalSheets: number | null
  estimatedCostCents: number | null
  cardsPerSet: number | null
}): string[] {
  const reasons: string[] = []
  const plates = (input.frontPlates ?? 0) + (input.backPlates ?? 0)
  if (plates >= 50) reasons.push(`版数异常：共 ${plates} 版`)
  if (
    input.cardsPerSet !== null &&
    input.cardsPerSet > 20 &&
    input.frontPlates !== null &&
    input.frontPlates >= input.cardsPerSet
  ) {
    reasons.push(
      `正面版数 ${input.frontPlates} 不小于每套张数 ${input.cardsPerSet}，疑似历史版数带错`,
    )
  }
  if (
    input.debugSheets !== null &&
    input.goodSheets !== null &&
    input.goodSheets > 0 &&
    input.debugSheets > input.goodSheets
  ) {
    reasons.push(
      `调机数量 ${input.debugSheets.toLocaleString('zh-CN')} 张超过印刷数量 ${input.goodSheets.toLocaleString('zh-CN')} 张`,
    )
  }
  if (input.estimatedCostCents !== null && input.estimatedCostCents >= 50_000_000) {
    reasons.push(
      `估算成本量级异常：${fmtYuan(input.estimatedCostCents)}`,
    )
  }
  return reasons
}
