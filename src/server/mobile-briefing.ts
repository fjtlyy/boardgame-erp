import 'server-only'

import { query } from '@/lib/db'

import { loadArApAlerts, todayShanghai } from './ar-ap'
import { requireUser } from './auth'
import { getDashboardData } from './dashboard'
import { loadTaxRebateAlerts } from './tax-rebate'

export type MobileBriefingItem = {
  key: string
  label: string
  count: number
  tone: 'danger' | 'warn' | 'info'
  prompt: string
}

export type MobileBriefing = {
  date: string
  items: MobileBriefingItem[]
}

/**
 * 手机端每日晨报聚合（只读）：
 * 按角色聚合出货逾期、临近出货、待确认发票、以及管理员专属的逾期应收/退税超期指标。
 * 每项子查询独立容错，确保未迁移部分模块时不阻塞 /m 首屏打开。
 */
export async function getMobileDailyBriefing(isAdmin: boolean): Promise<MobileBriefing> {
  await requireUser()
  const date = todayShanghai()
  const items: MobileBriefingItem[] = []

  const [dashRes, invRes, arApRes, taxRes] = await Promise.all([
    getDashboardData().catch(() => null),
    query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM erp.incoming_invoices WHERE status = 'pending' AND deleted_at IS NULL`,
    ).catch(() => null),
    isAdmin ? loadArApAlerts().catch(() => null) : Promise.resolve(null),
    isAdmin ? loadTaxRebateAlerts().catch(() => null) : Promise.resolve(null),
  ])

  if (dashRes) {
    const c = dashRes.board.counts
    if (c.overdueOrders > 0) {
      items.push({
        key: 'overdue_orders',
        label: `出货逾期 ${c.overdueOrders} 单`,
        count: c.overdueOrders,
        tone: 'danger',
        prompt: '哪些订单出货逾期了',
      })
    }
    if (c.dueSoonOrders > 0) {
      items.push({
        key: 'due_soon_orders',
        label: `临近出货 ${c.dueSoonOrders} 单`,
        count: c.dueSoonOrders,
        tone: 'warn',
        prompt: '临近出货的订单有哪些',
      })
    }
    if (c.overdueSubcontracts > 0) {
      items.push({
        key: 'overdue_subs',
        label: `子合同逾期 ${c.overdueSubcontracts} 个`,
        count: c.overdueSubcontracts,
        tone: 'danger',
        prompt: '交期情况',
      })
    }
  }

  const pendingInv = invRes?.rows[0]?.cnt ?? 0
  if (pendingInv > 0) {
    items.push({
      key: 'pending_invoices',
      label: `待确认发票 ${pendingInv} 张`,
      count: pendingInv,
      tone: 'info',
      prompt: '进项发票待确认有几张',
    })
  }

  if (isAdmin && arApRes && arApRes.overdueReceivableCount > 0) {
    items.push({
      key: 'overdue_receivable',
      label: `逾期应收 ${arApRes.overdueReceivableCount} 笔`,
      count: arApRes.overdueReceivableCount,
      tone: 'danger',
      prompt: '逾期应收有多少',
    })
  }

  if (isAdmin && taxRes && taxRes.overdueCount > 0) {
    items.push({
      key: 'overdue_tax',
      label: `退税超期 ${taxRes.overdueCount} 条`,
      count: taxRes.overdueCount,
      tone: 'warn',
      prompt: '退税待申报还有多少',
    })
  }

  return { date, items }
}
