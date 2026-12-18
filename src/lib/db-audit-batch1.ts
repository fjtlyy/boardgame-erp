import { z } from 'zod'

/**
 * 数据库审计第 1 批（确定性缺陷 + 财务一致性）的纯校验函数。
 * 服务端编排在各 server 模块，判定口径集中在此便于回归测试。
 */

// ─── 订纸工单编号 ────────────────────────────────────────────────────────────

/**
 * 当日下一个序号：按数值取最大后缀 +1。
 * 旧实现 ORDER BY code DESC 文本排序，-9 > -10，第 10 张起稳定撞唯一键。
 */
export function nextPaperOrderSeq(existingCodes: string[], datePrefix: string): number {
  let max = 0
  const re = new RegExp(`^${datePrefix}-(\\d+)$`)
  for (const code of existingCodes) {
    const m = code.match(re)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return max + 1
}

// ─── AI 幂等：载荷绑定 + 租约 ────────────────────────────────────────────────

/** pending 租约时长：超过视为执行进程已崩溃，可原子回收重试。 */
export const AI_ACTION_LEASE_MS = 10 * 60 * 1000

export function isAiLeaseExpired(
  row: { leaseExpiresAt: string | Date | null; createdAt: string | Date },
  now: Date = new Date(),
): boolean {
  if (row.leaseExpiresAt) return new Date(row.leaseExpiresAt).getTime() <= now.getTime()
  // 0047 前的旧 pending 无租约列值：按创建时间超时回收，避免永久卡死
  return new Date(row.createdAt).getTime() + AI_ACTION_LEASE_MS <= now.getTime()
}

// ─── 订单金额下调 vs 已核销 ──────────────────────────────────────────────────

export function orderAmountBelowAllocatedError(input: {
  newTotalAmount: number | null
  allocatedCents: number
  currency: string
  newCurrency: string
}): string | null {
  if (input.allocatedCents <= 0) return null
  const allocated = (input.allocatedCents / 100).toFixed(2)
  if (input.newCurrency !== input.currency) {
    return `订单已核销 ${input.currency} ${allocated}，不能变更币种（请先处理核销记录）`
  }
  if (input.newTotalAmount === null) {
    return `订单已核销 ${input.currency} ${allocated}，不能清空订单金额`
  }
  if (Math.round(input.newTotalAmount * 100) < input.allocatedCents) {
    return (
      `订单金额不能低于已核销金额：已核销 ${input.currency} ${allocated}，` +
      `新金额 ${input.newTotalAmount.toFixed(2)} 将产生负应收（请先处理核销记录）`
    )
  }
  return null
}

// ─── AR/AP 截断警告 ──────────────────────────────────────────────────────────

export function arApTruncationWarnings(
  counts: { orders: number; subContracts: number; invoices: number; payments: number },
  docLimit: number,
  paymentLimit: number,
): string[] {
  const warnings: string[] = []
  const doc = (label: string, n: number) => {
    if (n > docLimit) {
      warnings.push(
        `${label}超过 ${docLimit} 条，本页仅统计最近 ${docLimit} 条，更早的${label}未计入，应收/应付可能少算，请联系管理员分批核对`,
      )
    }
  }
  doc('订单', counts.orders)
  doc('子合同', counts.subContracts)
  doc('进项发票', counts.invoices)
  if (counts.payments > paymentLimit) {
    warnings.push(
      `收付款记录超过 ${paymentLimit} 条，本页仅列最近 ${paymentLimit} 条，更早的记录未显示（核销汇总不受影响）`,
    )
  }
  return warnings
}

// ─── 币种 / 税号归一化 ───────────────────────────────────────────────────────

export function normalizeCurrencyCode(value: string | null | undefined): string | null {
  const v = (value ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(v) ? v : null
}

export function normalizeTaxRegistrationNo(value: string | null | undefined): string | null {
  const v = (value ?? '').replace(/[\s-]/g, '').toUpperCase()
  return v === '' ? null : v
}

// ─── 商品组内一致性 ──────────────────────────────────────────────────────────

export function validateProductGroupConsistency(
  items: Array<{
    productGroup?: string | null
    productName?: string | null
    productSets?: number | null
  }>,
): string[] {
  const errors: string[] = []
  const groups = new Map<string, { names: Set<string>; sets: Set<number> }>()
  for (const it of items) {
    const group = it.productGroup?.trim()
    if (!group) continue
    const bucket = groups.get(group) ?? { names: new Set(), sets: new Set() }
    const name = it.productName?.trim()
    if (name) bucket.names.add(name)
    if (typeof it.productSets === 'number') bucket.sets.add(it.productSets)
    groups.set(group, bucket)
  }
  for (const [group, bucket] of groups) {
    if (bucket.names.size > 1) {
      errors.push(`商品组 ${group} 内商品名不一致：${[...bucket.names].join(' / ')}，同一商品的配件须使用同一商品名`)
    }
    if (bucket.sets.size > 1) {
      errors.push(`商品组 ${group} 内套数不一致：${[...bucket.sets].join(' / ')}，同一商品的配件须使用同一套数`)
    }
  }
  return errors
}

/** 币种入参：归一化大写 + 三位字母校验，与 DB CHECK 同口径。 */
export const currencyCodeSchema = z
  .string()
  .trim()
  .transform((v) => normalizeCurrencyCode(v) ?? v)
  .refine((v) => /^[A-Z]{3}$/.test(v), '币种须为三位字母代码（如 USD）')
