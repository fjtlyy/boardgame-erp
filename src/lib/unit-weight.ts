/**
 * 单盒重量估算（装箱装托 / 发货 / 报关净重的估算口径）。
 *
 * 按订单部件逐项估：卡牌 尺寸×张数×克重；盒子 展开面积×灰板克重+表纸；
 * 说明书 展开尺寸×克重；棋盘/板块按面积×板材克重；骰子/棋子等配件按
 * 类型默认单重（ACCESSORY_DEFAULT_WEIGHT_G 集中配置，可改）。
 *
 * 规格缺失时套用与一句话建单相同的默认值（白卡盒 300g / 卡牌 300g 铜版 /
 * 说明书 128g 铜版，见 SMART_MATERIAL_DEFAULTS），每项标注依据与是否默认；
 * 估不出的部件进 missing 清单提示补录，不静默当 0。
 * 估算误差约 ±10%，装箱留余量；有实样称重时用实际重量覆盖（见
 * resolveUnitWeightG），报关净重以实称为准。
 */

import { resolveComponentKind, type ComponentKindCode } from './component-kind'
import { SMART_MATERIAL_DEFAULTS } from './smart-order-entry'

export type WeightComponentInput = {
  id?: string
  type: string
  kindCode?: string | null
  alias?: string | null
  productName?: string | null
  /** 商品组 id；无分组散件为 null（按组估重时散件自成一组） */
  productGroup?: string | null
  /** 每套数量（部件级）；values.quantity 优先 */
  quantity?: number | null
  values?: Record<string, unknown> | null
}

export type WeightLine = {
  label: string
  kindCode: ComponentKindCode
  grams: number
  /** 计算依据，如「127×127mm × 50 张 × 300g」 */
  basis: string
  /** 是否套用了默认规格（克重/单重等），界面标注「默认值，请核对」 */
  usedDefault: boolean
}

export type UnitWeightEstimate = {
  /** 单盒估重（克），四舍五入到克；无任何可估部件时为 null */
  totalG: number | null
  lines: WeightLine[]
  /** 估不出的部件说明，提示补录规格或填实际重量 */
  missing: string[]
  /** 是否有任一项用了默认规格 */
  usedDefault: boolean
}

/** 配件默认单重（克/件），集中配置可改；有尺寸规格的棋盘/板块优先按面积算。 */
export const ACCESSORY_DEFAULT_WEIGHT_G: Partial<Record<ComponentKindCode, number>> = {
  dice: 5,
  pawn: 3,
  token: 2,
  coin: 4,
  miniature: 15,
  standee: 5,
  tile: 8,
  sticker: 2,
  bag: 5,
  screen: 60,
  insert: 30,
  scorepad: 40,
  board: 200,
  custom: 10,
}

/** 灰板厚度(mm) → 克重(g/m²) 近似：2.0mm ≈ 1400g，1.5mm ≈ 1050g。 */
export const GREYBOARD_GSM_PER_MM = 700
/** 天地盒/抽屉盒表纸默认克重（铜版纸） */
export const WRAP_PAPER_DEFAULT_GSM = 157
/** 棋盘/板块板材默认克重（灰板裱纸近似） */
export const BOARD_DEFAULT_GSM = 1200

function positive(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** values.extensions 叶子（说明书尺寸/纸张常存这里）：{id,name,value} 扁平收集。 */
function extensionLeaves(values: Record<string, unknown>): Array<{ id: string; name: string; value: string }> {
  const out: Array<{ id: string; name: string; value: string }> = []
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const n = node as Record<string, unknown>
      const value = n.value
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        out.push({ id: textOf(n.id), name: textOf(n.name), value: String(value).trim() })
      }
      walk(n.children)
    }
  }
  walk(values.extensions)
  return out
}

export function componentExtensionValue(values: Record<string, unknown>, idOrName: RegExp): string {
  const hit = extensionLeaves(values).find((leaf) => idOrName.test(leaf.id) || idOrName.test(leaf.name))
  return hit?.value ?? ''
}

/** 解析二维尺寸「127x127」「127×127mm」→ mm；三维取前两维。 */
export function parseSize2Mm(raw: string): { l: number; w: number } | null {
  const m = raw.replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i)
  if (!m) return null
  const l = Number(m[1])
  const w = Number(m[2])
  return l > 0 && w > 0 ? { l, w } : null
}

/** 解析三维尺寸「137x137x35」→ mm。 */
export function parseSize3Mm(raw: string): { l: number; w: number; h: number } | null {
  const m = raw
    .replace(/,/g, '.')
    .match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i)
  if (!m) return null
  const [l, w, h] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return l > 0 && w > 0 && h > 0 ? { l, w, h } : null
}

/** 从纸张文案解析克重：「300g铜版纸」「300克」「128gsm」；灰板厚度「2.0灰板」另走 parseGreyboardGsm。 */
export function parsePaperGsm(raw: string): number | null {
  const m = raw.match(/(\d{2,4}(?:\.\d+)?)\s*(?:g|克|gsm)/i)
  if (!m) return null
  const gsm = Number(m[1])
  return gsm >= 30 && gsm <= 3000 ? gsm : null
}

/** 灰板克重：先认「1200g灰板」，再认厚度「2.0灰板 / 2mm灰板」×700。 */
export function parseGreyboardGsm(raw: string): number | null {
  const byGsm = parsePaperGsm(raw)
  if (byGsm && byGsm >= 500) return byGsm
  const m = raw.match(/(\d+(?:\.\d+)?)\s*(?:mm)?\s*灰板/i)
  if (m) {
    const mm = Number(m[1])
    if (mm > 0 && mm <= 5) return Math.round(mm * GREYBOARD_GSM_PER_MM)
  }
  return byGsm
}

function areaM2(lMm: number, wMm: number): number {
  return (lMm / 1000) * (wMm / 1000)
}

function perSetQuantity(item: WeightComponentInput): number {
  return positive(item.values?.quantity) ?? positive(item.quantity) ?? 1
}

function labelOf(item: WeightComponentInput, kindLabel: string): string {
  return item.alias?.trim() || textOf(item.values?.alias) || textOf(item.values?.kindLabel) || kindLabel
}

/**
 * 盒子展开面积（m²，灰板芯 + 表纸分开）。
 * 天地盒：盖+底各一块 (L+2H)×(W+2H)；抽屉盒：外套+内盒近似同天地盒；
 * 磁吸盒：整张展开近似 2×天地盖；白卡/插盒：单张展开 (2L+2W)×(H+W) 量级，
 * 用表面积×1.15 折边近似。表纸面积 = 灰板面积×1.25（包边）。
 */
export function boxBlankAreaM2(
  size: { l: number; w: number; h: number },
  boxType: string,
): { coreM2: number; wrapM2: number; rigid: boolean } {
  const { l, w, h } = size
  const rigid = /天地|抽屉|磁吸|rigid|drawer|magnetic/i.test(boxType)
  if (rigid) {
    const lidBase = 2 * areaM2(l + 2 * h, w + 2 * h)
    const coreM2 = /磁吸|magnetic/i.test(boxType) ? lidBase * 1.1 : lidBase
    return { coreM2, wrapM2: coreM2 * 1.25, rigid }
  }
  const surfaceM2 = 2 * (areaM2(l, w) + areaM2(l, h) + areaM2(w, h))
  return { coreM2: surfaceM2 * 1.15, wrapM2: 0, rigid }
}

function estimateBox(item: WeightComponentInput, label: string): WeightLine | string {
  const values = item.values ?? {}
  const size =
    parseSize3Mm(textOf(values.outerSizeMm)) ??
    parseSize3Mm(componentExtensionValue(values, /outerSize|外尺寸|成品尺寸/i))
  if (!size) return `${label}：缺盒子外尺寸，无法估重，请补录`
  const boxType = textOf(values.boxType) || componentExtensionValue(values, /boxType|盒型/i)
  const { coreM2, wrapM2, rigid } = boxBlankAreaM2(size, boxType)
  const qty = perSetQuantity(item)
  const outerPaper = textOf(values.outerPaper)
  const innerCardboard = textOf(values.innerCardboard)
  const paperWeight = positive(values.paperWeight)
  let usedDefault = false
  let grams: number
  let basis: string
  if (rigid) {
    const coreGsm =
      parseGreyboardGsm(innerCardboard) ??
      parseGreyboardGsm(outerPaper) ??
      (paperWeight && paperWeight >= 500 ? paperWeight : null)
    const wrapGsm = parsePaperGsm(outerPaper)
    const core = coreGsm ?? 1200
    const wrap = wrapGsm && wrapGsm < 500 ? wrapGsm : WRAP_PAPER_DEFAULT_GSM
    if (!coreGsm || !(wrapGsm && wrapGsm < 500)) usedDefault = true
    grams = (coreM2 * core + wrapM2 * wrap) * qty
    basis = `${boxType || '天地盒'} ${size.l}×${size.w}×${size.h}mm 展开 ${(coreM2 * 10000).toFixed(0)}cm²×灰板${core}g + 表纸${wrap}g${qty > 1 ? ` × ${qty}` : ''}`
  } else {
    const specifiedGsm = paperWeight ?? parsePaperGsm(outerPaper)
    const useGsm = specifiedGsm ?? SMART_MATERIAL_DEFAULTS.boxWhiteCard.paperWeight
    if (!specifiedGsm) usedDefault = true
    grams = coreM2 * useGsm * qty
    basis = `${boxType || '白卡盒'} ${size.l}×${size.w}×${size.h}mm 展开 ${(coreM2 * 10000).toFixed(0)}cm²×${useGsm}g${qty > 1 ? ` × ${qty}` : ''}`
  }
  return { label, kindCode: 'box', grams, basis, usedDefault }
}

function estimateCard(item: WeightComponentInput, label: string): WeightLine | string {
  const values = item.values ?? {}
  const size = parseSize2Mm(textOf(values.sizeMm)) ?? parseSize2Mm(componentExtensionValue(values, /sizeMm|尺寸/i))
  if (!size) return `${label}：缺卡牌尺寸，无法估重，请补录`
  const count = perSetQuantity(item)
  const gsm =
    positive(values.paperWeight) ?? parsePaperGsm(textOf(values.paperType)) ?? SMART_MATERIAL_DEFAULTS.card.paperWeight
  const usedDefault = !(positive(values.paperWeight) ?? parsePaperGsm(textOf(values.paperType)))
  return {
    label,
    kindCode: 'card',
    grams: areaM2(size.l, size.w) * gsm * count,
    basis: `${size.l}×${size.w}mm × ${count} 张 × ${gsm}g`,
    usedDefault,
  }
}

function estimateManual(item: WeightComponentInput, label: string): WeightLine | string {
  const values = item.values ?? {}
  const sizeText = textOf(values.sizeMm) || componentExtensionValue(values, /sizeMm|尺寸/i)
  const size = parseSize2Mm(sizeText)
  if (!size) return `${label}：缺说明书尺寸，无法估重，请补录`
  const qty = perSetQuantity(item)
  const paperType = textOf(values.paperType) || componentExtensionValue(values, /paperType|纸张/i)
  const gsm =
    positive(values.paperWeight) ?? parsePaperGsm(paperType) ?? SMART_MATERIAL_DEFAULTS.manual.paperWeight
  const usedDefault = !(positive(values.paperWeight) ?? parsePaperGsm(paperType))
  return {
    label,
    kindCode: 'manual',
    grams: areaM2(size.l, size.w) * gsm * qty,
    basis: `${size.l}×${size.w}mm × ${gsm}g${qty > 1 ? ` × ${qty}` : ''}`,
    usedDefault,
  }
}

function estimateBoardLike(
  item: WeightComponentInput,
  label: string,
  kindCode: ComponentKindCode,
): WeightLine | string {
  const values = item.values ?? {}
  const size =
    parseSize2Mm(textOf(values.sizeMm)) ??
    parseSize2Mm(textOf(values.outerSizeMm)) ??
    parseSize2Mm(componentExtensionValue(values, /sizeMm|尺寸/i))
  const qty = perSetQuantity(item)
  if (!size) {
    const fallback = ACCESSORY_DEFAULT_WEIGHT_G[kindCode]
    if (!fallback) return `${label}：缺尺寸，无法估重，请补录`
    return {
      label,
      kindCode,
      grams: fallback * qty,
      basis: `默认单重 ${fallback}g × ${qty}`,
      usedDefault: true,
    }
  }
  const gsm =
    parseGreyboardGsm(textOf(values.innerCardboard)) ??
    positive(values.paperWeight) ??
    parsePaperGsm(textOf(values.paperType)) ??
    BOARD_DEFAULT_GSM
  const usedDefault = !(
    parseGreyboardGsm(textOf(values.innerCardboard)) ??
    positive(values.paperWeight) ??
    parsePaperGsm(textOf(values.paperType))
  )
  return {
    label,
    kindCode,
    grams: areaM2(size.l, size.w) * gsm * qty,
    basis: `${size.l}×${size.w}mm × ${gsm}g${qty > 1 ? ` × ${qty}` : ''}`,
    usedDefault,
  }
}

/** 按部件清单估单盒重量（每套口径）。 */
export function estimateUnitWeight(items: WeightComponentInput[]): UnitWeightEstimate {
  const lines: WeightLine[] = []
  const missing: string[] = []
  for (const item of items) {
    const kind = resolveComponentKind(item)
    const label = labelOf(item, kind.kindLabel)
    let result: WeightLine | string
    switch (kind.kindCode) {
      case 'box':
        result = estimateBox(item, label)
        break
      case 'card':
        result = estimateCard(item, label)
        break
      case 'manual':
        result = estimateManual(item, label)
        break
      case 'board':
      case 'tile':
      case 'screen':
        result = estimateBoardLike(item, label, kind.kindCode)
        break
      default: {
        const qty = perSetQuantity(item)
        const declared =
          positive(item.values?.unitWeightG) ??
          positive(item.values?.weightG) ??
          parsePaperGsm(componentExtensionValue(item.values ?? {}, /单重|重量/i))
        const fallback = ACCESSORY_DEFAULT_WEIGHT_G[kind.kindCode] ?? ACCESSORY_DEFAULT_WEIGHT_G.custom!
        const per = declared ?? fallback
        result = {
          label,
          kindCode: kind.kindCode,
          grams: per * qty,
          basis: declared ? `单重 ${per}g × ${qty}` : `默认单重 ${per}g × ${qty}`,
          usedDefault: !declared,
        }
      }
    }
    if (typeof result === 'string') missing.push(result)
    else lines.push(result)
  }
  const total = lines.reduce((sum, line) => sum + line.grams, 0)
  return {
    totalG: lines.length > 0 ? Math.round(total) : null,
    lines: lines.map((line) => ({ ...line, grams: Math.round(line.grams * 10) / 10 })),
    missing,
    usedDefault: lines.some((line) => line.usedDefault),
  }
}

/**
 * 订单内某商品的单盒估重：取同 productName 的部件；无 productName 的部件
 * 只在订单只有一个商品时计入，避免多商品串重。
 */
export function estimateOrderProductWeight(
  items: WeightComponentInput[],
  productName: string | null | undefined,
): UnitWeightEstimate {
  const names = new Set(items.map((i) => i.productName?.trim()).filter(Boolean))
  const target = productName?.trim() || null
  const scoped = items.filter((item) => {
    const name = item.productName?.trim() || null
    if (target) return name === target || (name === null && names.size <= 1)
    return name === null || names.size <= 1
  })
  return estimateUnitWeight(scoped)
}

/**
 * 商品组键：有 productGroup 用组 id，无分组散件自成一组
 * （与订单行投影 buildOrderProjection 同一约定）。
 */
export function productGroupKeyOf(item: { id?: string; productGroup?: string | null }): string {
  const group = item.productGroup?.trim()
  return group || `__solo__:${item.id ?? ''}`
}

/**
 * 按 productGroup 估某商品单套重量（订单详情「商品明细」口径）。
 * 与 estimateOrderProductWeight 的区别：按组 id 精确过滤，同名两个商品组
 * （合并保留两行等）不串重；无名散件只算自己那一件。
 */
export function estimateProductGroupWeight(
  items: WeightComponentInput[],
  productGroupKey: string,
): UnitWeightEstimate {
  return estimateUnitWeight(items.filter((item) => productGroupKeyOf(item) === productGroupKey))
}

/** 实际重量优先于估算；返回最终单盒重与来源标注。 */
export function resolveUnitWeightG(input: {
  actualG?: number | null
  estimate: UnitWeightEstimate
}): { grams: number | null; source: 'actual' | 'estimate' | null; label: string } {
  const actual = positive(input.actualG)
  if (actual) return { grams: Math.round(actual), source: 'actual', label: '实际重量（实称）' }
  if (input.estimate.totalG != null) {
    return { grams: input.estimate.totalG, source: 'estimate', label: '估算重量（±10%，请核对）' }
  }
  return { grams: null, source: null, label: '未估出，请补录规格或填实际重量' }
}

/** 单箱净重（kg）= 每箱套数 × 单盒重；装箱/发货/报关共用同一口径。 */
export function cartonNetKgFromUnit(perCarton: number, unitWeightG: number | null | undefined): number | null {
  const unit = positive(unitWeightG)
  if (!unit || !(perCarton > 0)) return null
  return Math.round(((perCarton * unit) / 1000) * 1000) / 1000
}
