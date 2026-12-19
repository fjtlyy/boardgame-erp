import { resolveComponentKind } from './component-kind'

/**
 * 合同明细卡牌数量口径（子合同 / 出口 CONTRACT / 订单发票合同共用）：
 * - cardsPerSet：本行范围内卡牌部件每套张数之和（多副牌组相加）；
 * - cardTotal：套数 × cardsPerSet；实际分配/发货张数已知时优先用实际张数，
 *   避免套数向下取整把余数张数吞掉；
 * - 本行范围内无卡牌部件时两项均为 null，合同上显示「—」，不借其他游戏/未拆分部件的卡牌数。
 */

export type ContractCardQuantity = {
  cardsPerSet: number | null
  cardTotal: number | null
}

export const NO_CARD_QUANTITY: ContractCardQuantity = { cardsPerSet: null, cardTotal: null }

export type CardComponentLike = {
  id?: string
  type?: string | null
  kindCode?: string | null
  alias?: string | null
  quantity?: number | null
  values?: Record<string, unknown> | null
}

export function isCardComponent(component: CardComponentLike): boolean {
  return (
    resolveComponentKind({
      type: component.type,
      kindCode: component.kindCode,
      alias: component.alias,
      values: component.values,
    }).kindCode === 'card'
  )
}

/** 单个部件每套用量：values.quantity 优先，其次顶层 quantity；非法返回 null */
export function componentPerSetQty(component: CardComponentLike): number | null {
  const fromValues = component.values?.quantity
  const raw =
    typeof fromValues === 'number'
      ? fromValues
      : typeof component.quantity === 'number'
        ? component.quantity
        : null
  return raw !== null && Number.isFinite(raw) && raw > 0 ? raw : null
}

/**
 * 按本行范围部件计算卡牌数量。
 * @param scopeComponents 本行实际包含的部件（整套=该游戏全部部件，部分拆分=本行部件）
 * @param sets 本行套数
 * @param actualCardPieces 本行范围内卡牌实际分配/发货张数（已知时优先）
 */
export function cardQuantityForScope(
  scopeComponents: readonly CardComponentLike[],
  sets: number,
  actualCardPieces?: number | null,
): ContractCardQuantity {
  const cards = scopeComponents.filter(isCardComponent)
  if (cards.length === 0) return { ...NO_CARD_QUANTITY }
  let perSet = 0
  for (const card of cards) {
    const qty = componentPerSetQty(card)
    if (qty === null) return { ...NO_CARD_QUANTITY }
    perSet += qty
  }
  if (perSet <= 0) return { ...NO_CARD_QUANTITY }
  const total =
    actualCardPieces !== null &&
    actualCardPieces !== undefined &&
    Number.isFinite(actualCardPieces) &&
    actualCardPieces > 0
      ? actualCardPieces
      : Number.isFinite(sets) && sets > 0
        ? sets * perSet
        : null
  return { cardsPerSet: perSet, cardTotal: total }
}

export function formatCardQuantity(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
}
