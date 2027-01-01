/**
 * 单套预估体积（订单详情「商品明细」口径，2027-01-01 用户拍板）。
 *
 * - 默认只按盒子外尺寸：商品内每个盒子 L×W×H × 盒子单套用量，多盒体积相加；
 *   不含塑封膜与外箱分摊（外箱体积走报关口径，不混）。
 * - 无盒（或用户想改口径）时可指定本商品内一个或多个配件：各配件外尺寸
 *   体积相加（不是长宽高相加），每项再乘该配件单套用量。
 * - 也可直接输入长×宽×高（mm）作为单套体积。
 * - 缺三维尺寸的盒子/指定配件不猜、不把部分和当全量：返回 null 并在
 *   missing 里点名，请补录规格或改指定/手输。
 * 指定/手输的持久化在 erp.order_product_volume_settings（迁移 0076），
 * 本模块只做纯计算。
 */

import { resolveComponentKind } from './component-kind'
import {
  componentExtensionValue,
  parseSize3Mm,
  type WeightComponentInput,
} from './unit-weight'

export type VolumeComponentInput = WeightComponentInput & {
  id: string
  productGroup?: string | null
}

/** 用户对某商品的体积口径指定；null = 自动（按盒外尺寸） */
export type ProductVolumeSetting =
  | { mode: 'components'; componentIds: string[] }
  | { mode: 'manual'; lengthMm: number; widthMm: number; heightMm: number }

export type VolumeLine = {
  label: string
  /** 外尺寸文案，如「297×210×70mm」 */
  sizeText: string
  perSetQty: number
  volumeCm3: number
}

export type UnitVolumeEstimate = {
  /** 单套体积 cm³（保留 1 位小数）；算不出/不完整时为 null，不拿部分和冒充 */
  volumeCm3: number | null
  liters: number | null
  source: 'box' | 'components' | 'manual' | null
  lines: VolumeLine[]
  /** 缺三维尺寸或无盒等原因说明，界面原样提示 */
  missing: string[]
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function positive(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

function perSetQuantity(item: VolumeComponentInput): number {
  return positive(item.values?.quantity) ?? positive(item.quantity) ?? 1
}

function labelOf(item: VolumeComponentInput): string {
  const kind = resolveComponentKind(item)
  return item.alias?.trim() || textOf(item.values?.alias) || textOf(item.values?.kindLabel) || kind.kindLabel
}

/** 配件三维外尺寸（mm）：outerSizeMm → sizeMm → 扩展属性外尺寸/尺寸。 */
export function componentOuterSizeMm(
  item: VolumeComponentInput,
): { l: number; w: number; h: number } | null {
  const values = item.values ?? {}
  return (
    parseSize3Mm(textOf(values.outerSizeMm)) ??
    parseSize3Mm(textOf(values.sizeMm)) ??
    parseSize3Mm(componentExtensionValue(values, /outerSize|外尺寸|成品尺寸/i)) ??
    parseSize3Mm(componentExtensionValue(values, /sizeMm|尺寸/i))
  )
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function finish(
  source: UnitVolumeEstimate['source'],
  lines: VolumeLine[],
  missing: string[],
): UnitVolumeEstimate {
  if (missing.length > 0 || lines.length === 0) {
    return { volumeCm3: null, liters: null, source: null, lines, missing }
  }
  const total = lines.reduce((sum, line) => sum + line.volumeCm3, 0)
  const volumeCm3 = round1(total)
  return {
    volumeCm3,
    liters: Math.round((volumeCm3 / 1000) * 100) / 100,
    source,
    lines: lines.map((line) => ({ ...line, volumeCm3: round1(line.volumeCm3) })),
    missing,
  }
}

function lineFor(item: VolumeComponentInput): VolumeLine | string {
  const size = componentOuterSizeMm(item)
  const label = labelOf(item)
  if (!size) return `${label}：缺三维外尺寸，体积未计入，请补录规格或改指定/手输`
  const qty = perSetQuantity(item)
  return {
    label,
    sizeText: `${size.l}×${size.w}×${size.h}mm`,
    perSetQty: qty,
    volumeCm3: ((size.l * size.w * size.h) / 1000) * qty,
  }
}

/**
 * 估某商品单套体积。items 必须是该商品组内的配件（调用方按 productGroup
 * 过滤，同名两组不串）；setting 为用户指定/手输，null 时自动按盒外尺寸。
 */
export function estimateUnitVolume(
  items: VolumeComponentInput[],
  setting: ProductVolumeSetting | null,
): UnitVolumeEstimate {
  if (setting?.mode === 'manual') {
    const { lengthMm: l, widthMm: w, heightMm: h } = setting
    if (!(l > 0 && w > 0 && h > 0)) {
      return {
        volumeCm3: null,
        liters: null,
        source: null,
        lines: [],
        missing: ['手输尺寸不完整：长、宽、高都要大于 0'],
      }
    }
    return finish('manual', [
      { label: '手输尺寸', sizeText: `${l}×${w}×${h}mm`, perSetQty: 1, volumeCm3: (l * w * h) / 1000 },
    ], [])
  }

  if (setting?.mode === 'components') {
    const byId = new Map(items.map((it) => [it.id, it]))
    const lines: VolumeLine[] = []
    const missing: string[] = []
    for (const id of setting.componentIds) {
      const item = byId.get(id)
      if (!item) {
        missing.push('指定的配件已不在本商品内，请重新指定')
        continue
      }
      const line = lineFor(item)
      if (typeof line === 'string') missing.push(line)
      else lines.push(line)
    }
    if (setting.componentIds.length === 0) {
      missing.push('未指定配件：请选择一个或多个配件，或直接输入长宽高')
    }
    return finish('components', lines, missing)
  }

  // 自动：只按盒子外尺寸
  const boxes = items.filter((it) => resolveComponentKind(it).kindCode === 'box')
  if (boxes.length === 0) {
    return {
      volumeCm3: null,
      liters: null,
      source: null,
      lines: [],
      missing: ['本商品无盒子：可指定配件尺寸相加，或直接输入长宽高'],
    }
  }
  const lines: VolumeLine[] = []
  const missing: string[] = []
  for (const box of boxes) {
    const line = lineFor(box)
    if (typeof line === 'string') {
      missing.push(line.replace('缺三维外尺寸', '缺盒外尺寸'))
    } else {
      lines.push(line)
    }
  }
  return finish('box', lines, missing)
}

/** 体积来源标注（界面口径说明） */
export function volumeSourceLabel(source: UnitVolumeEstimate['source']): string {
  switch (source) {
    case 'box':
      return '只按盒外尺寸，不含塑封/外箱'
    case 'components':
      return '按指定配件外尺寸体积相加（各配件体积×单套用量后相加）'
    case 'manual':
      return '按手输长×宽×高'
    default:
      return ''
  }
}
