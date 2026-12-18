/** 服务端分页纯逻辑（数据库审计第 6 批）：页码归一、总数与导图上限提示。 */

export function normalizePagination(
  pageInput?: number | string | null,
  pageSizeInput?: number | string | null,
  opts: { defaultPageSize?: number; maxPageSize?: number } = {},
): { page: number; pageSize: number; offset: number } {
  const defaultPageSize = opts.defaultPageSize ?? 50
  const maxPageSize = opts.maxPageSize ?? 100
  const rawPage = typeof pageInput === 'string' ? Number(pageInput) : pageInput
  const rawSize = typeof pageSizeInput === 'string' ? Number(pageSizeInput) : pageSizeInput
  const page = Number.isFinite(rawPage) && (rawPage as number) >= 1 ? Math.floor(rawPage as number) : 1
  const pageSize =
    Number.isFinite(rawSize) && (rawSize as number) >= 1
      ? Math.min(maxPageSize, Math.floor(rawSize as number))
      : defaultPageSize
  return { page, pageSize, offset: (page - 1) * pageSize }
}

export function paginationMeta(
  total: number,
  page: number,
  pageSize: number,
): { page: number; pageSize: number; totalPages: number; from: number; to: number } {
  const safeTotal = Math.max(0, Math.floor(total))
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize))
  const safePage = Math.min(page, totalPages)
  return {
    page: safePage,
    pageSize,
    totalPages,
    from: safeTotal === 0 ? 0 : (safePage - 1) * pageSize + 1,
    to: Math.min(safeTotal, safePage * pageSize),
  }
}

/** 思维导图只展示当前页时给用户的明确提示，不静默截断。 */
export function mindmapPageNotice(total: number, shown: number): string | null {
  if (total <= shown) return null
  return `共 ${total} 个订单，导图与列表当前显示 ${shown} 个；翻页或加筛选查看其余订单`
}

/** AR/AP 汇总对账：分组合计应与明细合计一致（整数分）。 */
export function sumCents(values: readonly number[]): number {
  return values.reduce((s, v) => s + Math.round(v), 0)
}
