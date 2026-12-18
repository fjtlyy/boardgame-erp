import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { summarizeByParty, type OpenItem } from '@/lib/ar-ap'
import {
  mindmapPageNotice,
  normalizePagination,
  paginationMeta,
  sumCents,
} from '@/lib/pagination'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const ordersServer = read('src/server/orders.ts')
const ordersPage = read('src/app/(dashboard)/orders/page.tsx')
const smartServer = read('src/server/smart-order-entry.ts')
const arApServer = read('src/server/ar-ap.ts')
const orderFilesServer = read('src/server/order-files.ts')
const migration = read('db/migrations/0052_performance_indexes.sql')

describe('订单服务端分页', () => {
  it('页码/页大小归一：非法回默认，超上限截到 100', () => {
    expect(normalizePagination('3', '50')).toEqual({ page: 3, pageSize: 50, offset: 100 })
    expect(normalizePagination('abc', '0')).toEqual({ page: 1, pageSize: 50, offset: 0 })
    expect(normalizePagination(-2, 9999)).toEqual({ page: 1, pageSize: 100, offset: 0 })
    expect(normalizePagination(null, null)).toEqual({ page: 1, pageSize: 50, offset: 0 })
  })

  it('总数元数据：末页、空结果、超页回末页', () => {
    expect(paginationMeta(123, 3, 50)).toEqual({
      page: 3, pageSize: 50, totalPages: 3, from: 101, to: 123,
    })
    expect(paginationMeta(0, 1, 50)).toEqual({
      page: 1, pageSize: 50, totalPages: 1, from: 0, to: 0,
    })
    expect(paginationMeta(123, 99, 50).page).toBe(3)
  })

  it('导图只显示当前页时明确提示，不静默截断', () => {
    expect(mindmapPageNotice(123, 50)).toContain('共 123 个订单')
    expect(mindmapPageNotice(50, 50)).toBeNull()
    expect(mindmapPageNotice(0, 0)).toBeNull()
  })

  it('服务端分页同筛选计数+稳定排序，页面保留筛选翻页', () => {
    expect(ordersServer).toContain('export async function listOrdersPage')
    expect(ordersServer).toContain('COUNT(*)::text AS total FROM erp.v_order_summary o')
    expect(ordersServer).toContain('ORDER BY created_at DESC, id DESC')
    expect(ordersServer).toContain('LIMIT $')
    expect(ordersPage).toContain('listOrdersPage(filter')
    expect(ordersPage).toContain('pageHref')
    expect(ordersPage).toContain('上一页')
    expect(ordersPage).toContain('下一页')
  })
})

describe('AI 历史定向查询', () => {
  it('不再固定拉最近 500 单完整 BOM', () => {
    expect(smartServer).not.toContain('LIMIT 500')
    expect(smartServer).not.toContain('最近 500 单')
  })

  it('按归一化商品名定向查，同客户限定，旧商品不被截断漏掉', () => {
    expect(smartServer).toContain('erp.normalize_product_name(it->>\'productName\')')
    expect(smartServer).toContain('names: [name, ...aliasTargetNames]')
    expect(smartServer).toContain('fetchHistoryCandidates(input.customerId, { keyword })')
  })
})

describe('AR/AP 全量聚合对账', () => {
  it('不再 LIMIT 1001/501 截断单据与收付款', () => {
    expect(arApServer).not.toContain('LIMIT 1001')
    expect(arApServer).not.toContain('LIMIT 501')
    expect(arApServer).not.toContain('slice(0, 1000)')
    expect(arApServer).not.toContain('arApTruncationWarnings')
  })

  it('汇总与 DB 聚合对账，不一致才告警', () => {
    expect(arApServer).toContain("SELECT 'order' AS kind")
    expect(arApServer).toContain('应收汇总与数据库聚合不一致')
    expect(arApServer).toContain('应付（子合同）汇总与数据库聚合不一致')
  })

  it('超过 1000 条明细汇总仍算全（合成对账）', () => {
    const items: OpenItem[] = Array.from({ length: 1500 }, (_, i) => ({
      kind: 'order',
      id: `o-${i}`,
      code: `ORD-${i}`,
      title: '合成订单',
      partyId: 'cust-a',
      partyName: '合成客户',
      currency: 'USD',
      totalCents: 100,
      allocatedCents: 30,
      balanceCents: 70,
      baseDate: null,
      dueDate: null,
      overdueDays: null,
      bucket: 'unknown',
      status: 'confirmed',
      basis: '订单总金额全额',
      warnings: [],
    }))
    const summary = summarizeByParty(items)
    expect(summary).toHaveLength(1)
    expect(summary[0].itemCount).toBe(1500)
    expect(summary[0].totalCents).toBe(sumCents(items.map((i) => i.totalCents)))
    expect(summary[0].totalCents).toBe(150_000)
    expect(summary[0].balanceCents).toBe(105_000)
  })
})

describe('缺文件批量化与索引', () => {
  it('候选订单文件一次批量查，不再逐单 N+1', () => {
    const start = orderFilesServer.indexOf('export async function listMissingFileOrders')
    const end = orderFilesServer.indexOf('export async function missingForOrder', start)
    const body = orderFilesServer.slice(start, end)
    expect(body).toContain('order_id = ANY($1)')
    expect(body).not.toContain('missingComponentLabelsForOrder(row.id')
    expect(body).toContain('if (!fileRows) return []')
  })

  it('迁移 0052 索引幂等且覆盖分页/聚合/批量查路径', () => {
    for (const idx of [
      'idx_orders_created_id',
      'idx_orders_customer_created',
      'idx_orders_status_created',
      'idx_sub_contracts_supplier_created',
      'idx_incoming_invoices_supplier_date',
      'idx_payments_paid_created',
      'idx_order_files_order_current_category',
      'idx_products_customer_active_used',
    ]) {
      expect(migration).toContain(`CREATE INDEX IF NOT EXISTS ${idx}`)
    }
    expect(migration).not.toContain('0034')
  })
})
