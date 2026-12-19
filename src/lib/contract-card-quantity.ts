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

export type CardDeckSpec = { label: string; cardsPerSet: number }

/** 本行范围内逐副牌组张数；任一牌组用量缺失则返回空，不编造。 */
export function cardDecksForScope(scopeComponents: readonly CardComponentLike[]): CardDeckSpec[] {
  const decks: CardDeckSpec[] = []
  for (const card of scopeComponents.filter(isCardComponent)) {
    const qty = componentPerSetQty(card)
    if (qty === null) return []
    const label =
      card.alias?.trim() ||
      (typeof card.values?.alias === 'string' && card.values.alias.trim()
        ? card.values.alias.trim()
        : '卡牌')
    decks.push({ label, cardsPerSet: qty })
  }
  return decks
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function specAlreadyHasDeck(spec: string, deck: CardDeckSpec): boolean {
  const qty = escapeRegExp(formatCardQuantity(deck.cardsPerSet))
  return new RegExp(`${escapeRegExp(deck.label)}\\s*[:：]?\\s*${qty}\\s*张`).test(spec)
}

/** 逐牌组规格文字，只记每副/每套张数，不写合计与总张数。例：主牌组：54张；扩展牌：10张 */
export function formatCardDecksSpec(decks: readonly CardDeckSpec[]): string {
  return decks.map((d) => `${d.label}：${formatCardQuantity(d.cardsPerSet)}张`).join('；')
}

/**
 * 把逐牌组张数注入已有规格文字：已有同牌组同张数不重复；
 * 只有合计/总张数时补逐组；无牌组明细但知每套总张数时写「卡牌：N张/套」。
 */
export function injectCardQuantityIntoSpec(
  spec: string,
  decks: readonly CardDeckSpec[],
  cardsPerSet?: number | null,
): string {
  const base = spec.trim()
  if (decks.length > 0) {
    const missing = decks.filter((d) => !specAlreadyHasDeck(base, d))
    if (missing.length === 0) return base
    // 规格已写牌组名（如「主牌组：尺寸…」）时把张数插到牌组名后，不重复牌组名
    let inserted = base
    const stillMissing: CardDeckSpec[] = []
    for (const d of missing) {
      const re = new RegExp(`(${escapeRegExp(d.label)}\s*[:：])`)
      if (re.test(inserted)) {
        inserted = inserted.replace(re, `$1${formatCardQuantity(d.cardsPerSet)}张；`)
      } else {
        stillMissing.push(d)
      }
    }
    if (stillMissing.length === 0) return inserted
    const addition = formatCardDecksSpec(decks)
    // 已有部分牌组时只补缺失牌组，避免整段重复
    const addText =
      stillMissing.length === decks.length
        ? addition
        : [
            ...stillMissing.map((d) => `${d.label}：${formatCardQuantity(d.cardsPerSet)}张`),
          ].join('；')
    return [inserted, addText].filter(Boolean).join('；')
  }
  if (cardsPerSet !== null && cardsPerSet !== undefined && Number.isFinite(cardsPerSet) && cardsPerSet > 0) {
    if (new RegExp(`(?:卡牌|牌组|合计)[^；;\\n]{0,20}${escapeRegExp(formatCardQuantity(cardsPerSet))}\\s*张`).test(base)) {
      return base
    }
    return [base, `卡牌：${formatCardQuantity(cardsPerSet)}张/套`].filter(Boolean).join('；')
  }
  return base
}

/**
 * 单个部件规格行：卡牌部件把张数放在别名后、尺寸前，
 * 并去掉规格里原有的「数量：54 / 54张」段，避免重复。
 * 例：主牌组：54张；尺寸：63x88；纸张克重：300g
 */
export function componentSpecWithCardQuantity(
  alias: string,
  spec: string,
  component: CardComponentLike,
): string {
  const cleanAlias = alias.trim() || '卡牌'
  let body = spec.trim()
  if (body === '—') body = ''
  if (!isCardComponent(component)) return body ? `${cleanAlias}：${body}` : cleanAlias
  const qty = componentPerSetQty(component)
  if (qty === null) return body ? `${cleanAlias}：${body}` : cleanAlias
  const qtyText = formatCardQuantity(qty)
  body = body
    .split(/[；;]/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !new RegExp(`^(?:数量|张数|卡牌数量)\\s*[:：]\\s*${escapeRegExp(qtyText)}(?:\\s*张(?:/套)?)?$`).test(s) &&
        s !== `${qtyText}张` &&
        s !== `${qtyText}张/套`,
    )
    .join('；')
  return `${cleanAlias}：${qtyText}张${body ? `；${body}` : ''}`
}
