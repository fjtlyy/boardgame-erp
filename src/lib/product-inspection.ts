/**
 * 验货录入纯逻辑（商品明细批2）：实测重量校验、偏差、规格指纹、
 * 合同选图优先级。不碰 DB，可单测；服务端在 order-product-detail.ts。
 */

import { auditValueHash } from './entity-audit'

/** 单套实测重量合理范围（克）：0.1g 起，上限 100kg/套，防把总重/箱重误填成单套 */
export const ACTUAL_UNIT_WEIGHT_MIN_G = 0.1
export const ACTUAL_UNIT_WEIGHT_MAX_G = 100_000

export function validateActualUnitWeightG(
  grams: number,
): { ok: true; grams: number } | { ok: false; message: string } {
  if (!Number.isFinite(grams) || grams <= 0) {
    return { ok: false, message: '单套实测重量请填大于 0 的克数（称一套成品的重量，不是整箱/整批总重）' }
  }
  if (grams < ACTUAL_UNIT_WEIGHT_MIN_G || grams > ACTUAL_UNIT_WEIGHT_MAX_G) {
    return {
      ok: false,
      message: `单套实测重量 ${grams}g 不在合理范围（${ACTUAL_UNIT_WEIGHT_MIN_G}–${ACTUAL_UNIT_WEIGHT_MAX_G.toLocaleString()}g/套），请确认没有把整箱或整批总重填成单套`,
    }
  }
  // 与 numeric(10,1) 对齐，保留一位小数
  return { ok: true, grams: Math.round(grams * 10) / 10 }
}

/** 实测相对预估的偏差百分比（一位小数）；无预估/预估非正时 null，不猜 */
export function weightDeviationPct(actualG: number, estimatedG: number | null | undefined): number | null {
  if (!Number.isFinite(actualG) || actualG <= 0) return null
  if (estimatedG === null || estimatedG === undefined || !Number.isFinite(estimatedG) || estimatedG <= 0) {
    return null
  }
  return Math.round(((actualG - estimatedG) / estimatedG) * 1000) / 10
}

export function formatDeviationPct(pct: number | null): string {
  if (pct === null) return '无预估可比'
  const sign = pct > 0 ? '+' : ''
  return `较预估 ${sign}${pct.toFixed(1)}%`
}

export type InspectionComponentLike = {
  id?: string
  type: string
  kindCode?: string | null
  alias?: string | null
  productGroup?: string | null
  productName?: string | null
  quantity?: number | null
  values?: Record<string, unknown> | null
}

/** 不影响单套重量的 values 键：改名/备注/图片/金额类变化不触发「实测可能过期」 */
const NON_SPEC_VALUE_KEY =
  /^(alias|sku|note|remark|backNote|kindLabel|amount|currency|price|cost|supplier|image|images|photo|url|externalSource)/i

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (NON_SPEC_VALUE_KEY.test(key)) continue
      const v = stableValue((value as Record<string, unknown>)[key])
      if (v !== undefined && v !== null && v !== '') out[key] = v
    }
    return out
  }
  if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ')
  return value
}

/**
 * 规格快照（可读、存验货行）：只留影响重量的部件规格，不含部件 id /
 * 商品组 / 套数 / 供应商——跨订单同规格指纹一致，规格改了指纹才变。
 */
export function productSpecSnapshot(
  items: readonly InspectionComponentLike[],
): Array<Record<string, unknown>> {
  const rows = items.map((it) => ({
    type: it.type,
    kindCode: it.kindCode ?? null,
    quantity:
      typeof it.values?.quantity === 'number'
        ? it.values.quantity
        : typeof it.quantity === 'number'
          ? it.quantity
          : null,
    values: stableValue(it.values ?? {}),
  }))
  rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return rows as Array<Record<string, unknown>>
}

export function productSpecFingerprint(items: readonly InspectionComponentLike[]): string {
  return auditValueHash(JSON.stringify(productSpecSnapshot(items)))
}

/** 实测是否可能过期：有指纹且与当前规格指纹不同；无指纹（旧实称）不误报 */
export function isActualWeightStale(
  measuredFingerprint: string | null | undefined,
  currentFingerprint: string | null | undefined,
): boolean {
  if (!measuredFingerprint || !currentFingerprint) return false
  return measuredFingerprint !== currentFingerprint
}

export type DesignatedPhotoSource = 'order' | 'product'

export const DESIGNATED_PHOTO_LABELS: Record<DesignatedPhotoSource, string> = {
  order: '指定样品照片（本订单指定）',
  product: '指定样品照片（商品库指定）',
}

/**
 * 合同选图优先级（纯排序）：本订单指定 > 商品库指定 > 自动选图
 * （sample_photo 最新、盒子>卡牌>说明书，由调用方已排好序传入）。
 * 印刷稿永不在候选里——调用方查询已排除 artwork，这里再挡一道：
 * category 为 artwork 的候选一律剔除，指定照也不例外（指定时服务端已拒）。
 */
export function orderContractImageCandidates<
  T extends { fileId: string | null; category?: string | null; designated?: DesignatedPhotoSource | null },
>(candidates: readonly T[]): T[] {
  const usable = candidates.filter((c) => c.category !== 'artwork')
  const rank = (c: T) => (c.designated === 'order' ? 0 : c.designated === 'product' ? 1 : 2)
  return usable
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c)
}
