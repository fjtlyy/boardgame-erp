import { containsLikePattern } from './like-pattern'

/**
 * 订纸工单列表筛选口径（与已取消订单同一口径，2027-01-01 用户要求）：
 * 已取消工单默认不显示；勾选「显示全部（含已取消）」才显示；
 * 状态筛选明确选「已取消」时直接查已取消。数据不删、状态不改，
 * 详情直链（getPaperOrder 按 id）不受此筛选影响。
 *
 * 纯函数拼 WHERE，服务端列表与隔离库真实执行验证共用同一份，
 * 计数/搜索与列表同口径（列表条数即筛选后条数，无单独分页计数）。
 */
export type PaperOrderListFilter = {
  code?: string
  plateName?: string
  orderDate?: string
  customerId?: string
  q?: string
  field?: 'code' | 'plate_name' | 'order_date'
  orderId?: string
  productId?: string
  status?: string
  source?: string
  /** 只看未关联订单工单（本身已排除已取消，与未关联计数同口径） */
  unlinked?: boolean
  /** 显示全部（含已取消）；默认 false 时已取消工单不显示，除非状态筛选明确选了已取消 */
  showAll?: boolean
}

export function buildPaperOrderListWhere(filter?: PaperOrderListFilter): {
  where: string
  params: unknown[]
} {
  const conditions: string[] = []
  const params: unknown[] = []
  let n = 1

  if (filter?.customerId) {
    conditions.push(`po.customer_id = $${n++}`)
    params.push(filter.customerId)
  }
  if (filter?.orderDate) {
    conditions.push(`po.order_date = $${n++}::date`)
    params.push(filter.orderDate)
  }
  if (filter?.code?.trim()) {
    conditions.push(`po.code ILIKE $${n++} ESCAPE '\\'`)
    params.push(containsLikePattern(filter.code.trim()))
  }
  if (filter?.plateName?.trim()) {
    conditions.push(`po.plate_name ILIKE $${n++} ESCAPE '\\'`)
    params.push(containsLikePattern(filter.plateName.trim()))
  }
  if (filter?.q?.trim() && filter.field) {
    const q = filter.q.trim()
    if (filter.field === 'code') {
      conditions.push(`po.code ILIKE $${n++} ESCAPE '\\'`)
      params.push(containsLikePattern(q))
    } else if (filter.field === 'plate_name') {
      conditions.push(`po.plate_name ILIKE $${n++} ESCAPE '\\'`)
      params.push(containsLikePattern(q))
    } else if (filter.field === 'order_date') {
      conditions.push(`po.order_date = $${n++}::date`)
      params.push(q)
    }
  }

  if (filter?.orderId) { conditions.push(`po.order_id = $${n++}`); params.push(filter.orderId) }
  if (filter?.productId) { conditions.push(`po.product_id = $${n++}`); params.push(filter.productId) }
  if (filter?.status) { conditions.push(`po.status = $${n++}`); params.push(filter.status) }
  if (filter?.source) { conditions.push(`po.source = $${n++}`); params.push(filter.source) }
  if (filter?.unlinked) conditions.push(`po.order_id IS NULL AND po.status <> 'cancelled'`)
  // 默认隐藏已取消：勾选「显示全部」或状态筛选明确选已取消时才显示
  if (!filter?.showAll && filter?.status !== 'cancelled') {
    conditions.push(`po.status <> 'cancelled'`)
  }
  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  }
}

/**
 * AI 查询是否明确在问已取消工单（如「查已取消的订纸工单」「取消的订纸单有哪些」）。
 * 只认「已取消/取消的/作废的」这类状态描述，不把「取消这张订纸工单」
 * 这类动作句误判成查询；明确问已取消才返回已取消，默认排除。
 */
export function wantsCancelledPaperOrders(text: string): boolean {
  return /已取消|取消的|已作废|作废的/.test(text)
}
