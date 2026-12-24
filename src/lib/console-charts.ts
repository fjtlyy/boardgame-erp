/**
 * 控制台经营图表纯逻辑（UI 升级第 2 批）。
 *
 * 口径（与订单列表默认口径一致，柱子点击可逐月对账）：
 * - 按订单「创建月」归属，月界按 Asia/Shanghai；
 * - 排除已取消（cancelled）与已合并（merged）订单，与列表默认隐藏一致；
 * - 套数 = v_order_summary.total_sets，发货套数 = shipped_sets
 *   （该月创建的订单至今累计已发货套数，按创建月归属，不是按发货批次日期）；
 * - 金额按币种分开汇总，仅管理员下发，staff 数据里不得出现金额字段。
 *
 * 本文件只做月份解析 / 补零聚合 / 活动描述，不碰 DB，可单测；
 * 服务端查询在 src/server/console-charts.ts。
 */

import {
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  AUDIT_SOURCE_LABELS,
  type AuditAction,
  type AuditEntityType,
  type AuditSource,
} from './entity-audit'

export type ConsoleChartMonth = {
  /** YYYY-MM（Asia/Shanghai 创建月） */
  month: string
  orderCount: number
  totalSets: number
  shippedSets: number
  /**
   * 金额合计（按币种分开，单位为币种主单位）。
   * 仅管理员数据带此字段；staff 必须为 undefined（服务端不下发）。
   */
  amountsByCurrency?: Record<string, number>
  /** 该月金额为空的订单数（仅管理员；金额图注提示，避免误读为 0 元订单） */
  missingAmountCount?: number
}

export type ConsoleChartAggregateRow = {
  month: string
  orderCount: number
  totalSets: number
  shippedSets: number
}

export type ConsoleChartAmountRow = {
  month: string
  currency: string
  amount: number
  missingAmountCount: number
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

/**
 * 严格解析创建月份参数（YYYY-MM）。不合法返回 null，
 * 调用方据此忽略该筛选，绝不把任意字符串拼进 SQL。
 */
export function parseCreatedMonth(
  value: string | null | undefined,
): { month: string; from: string; to: string } | null {
  if (!value) return null
  const m = MONTH_RE.exec(value.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  if (year < 2000 || year > 2100) return null
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const mm = String(month).padStart(2, '0')
  return {
    month: `${year}-${mm}`,
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  }
}

/** 某时刻在 Asia/Shanghai 的 YYYY-MM */
export function shanghaiMonthKey(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(at)
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  return `${year}-${month}`
}

/** 以当前上海月份为终点，向前 count 个月（含当月），升序返回 YYYY-MM 列表 */
export function recentMonthKeys(count: number, now: Date = new Date()): string[] {
  const [y, m] = shanghaiMonthKey(now).split('-').map(Number)
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1))
    keys.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
    )
  }
  return keys
}

/**
 * 把聚合行补齐到完整月份序列（无数据月份补零）。
 * isAdmin=false 时即使传入金额行也一律剔除，staff 结果不带任何金额字段。
 */
export function buildConsoleChartMonths(input: {
  monthKeys: string[]
  rows: ConsoleChartAggregateRow[]
  amountRows?: ConsoleChartAmountRow[]
  isAdmin: boolean
}): ConsoleChartMonth[] {
  const byMonth = new Map(input.rows.map((r) => [r.month, r]))
  const amounts = new Map<string, Record<string, number>>()
  const missing = new Map<string, number>()
  if (input.isAdmin) {
    for (const r of input.amountRows ?? []) {
      const cur = amounts.get(r.month) ?? {}
      cur[r.currency] = (cur[r.currency] ?? 0) + r.amount
      amounts.set(r.month, cur)
      missing.set(r.month, (missing.get(r.month) ?? 0) + r.missingAmountCount)
    }
  }
  return input.monthKeys.map((month) => {
    const row = byMonth.get(month)
    const base: ConsoleChartMonth = {
      month,
      orderCount: row?.orderCount ?? 0,
      totalSets: row?.totalSets ?? 0,
      shippedSets: row?.shippedSets ?? 0,
    }
    if (input.isAdmin) {
      base.amountsByCurrency = amounts.get(month) ?? {}
      base.missingAmountCount = missing.get(month) ?? 0
    }
    return base
  })
}

/** 图表中出现过的币种（按区间金额合计降序），staff 无金额时为空 */
export function chartCurrencies(months: ConsoleChartMonth[]): string[] {
  const totals = new Map<string, number>()
  for (const m of months) {
    for (const [cur, amt] of Object.entries(m.amountsByCurrency ?? {})) {
      totals.set(cur, (totals.get(cur) ?? 0) + amt)
    }
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([cur]) => cur)
}

/**
 * 订单是否计入图表/列表默认口径：已取消、已合并排除。
 * 与 buildOrderListWhere 默认谓词保持一致，单测锁定。
 */
export function countsInConsoleCharts(status: string): boolean {
  return status !== 'cancelled' && status !== 'merged'
}

/** 业务动态一行中文描述（只用实体/动作/操作人/来源，不含 before/after 敏感 diff） */
export function describeAuditActivity(input: {
  entityType: string
  entityLabel: string | null
  action: string
  actorName: string | null
  source: string
}): string {
  const entity =
    AUDIT_ENTITY_LABELS[input.entityType as AuditEntityType] ?? input.entityType
  const action =
    AUDIT_ACTION_LABELS[input.action as AuditAction] ?? input.action
  const source =
    AUDIT_SOURCE_LABELS[input.source as AuditSource] ?? input.source
  const label = input.entityLabel?.trim()
  const who = input.actorName?.trim() || '系统'
  const head = label ? `${entity}「${label}」` : entity
  return `${who} · ${action}${head}（${source}）`
}
