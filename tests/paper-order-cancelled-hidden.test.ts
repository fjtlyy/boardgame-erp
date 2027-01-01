import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  buildPaperOrderListWhere,
  wantsCancelledPaperOrders,
} from '@/lib/paper-order-list-filter'

/**
 * 已取消订纸工单默认隐藏（2027-01-01，与已取消订单同一口径）：
 * 列表默认排除已取消；勾选「显示全部（含已取消）」才显示；
 * 状态筛选明确选已取消时直接查到。计数/搜索与列表同口径，
 * 未关联计数原本已排除已取消；详情直链按 id 不受影响；
 * AI 查询默认排除、明确问已取消才返回。
 * WHERE 真实执行验证在隔离库（PGlite 合成数据）另行跑三口径。
 */
describe('订纸工单列表默认隐藏已取消', () => {
  it('默认（无筛选）排除已取消', () => {
    const { where, params } = buildPaperOrderListWhere()
    expect(where).toContain(`po.status <> 'cancelled'`)
    expect(params).toEqual([])
  })

  it('搜索/客户/来源筛选时仍默认排除已取消，参数不错位', () => {
    const { where, params } = buildPaperOrderListWhere({
      q: '版号甲',
      field: 'plate_name',
      source: 'manual',
    })
    expect(where).toContain(`po.plate_name ILIKE $1`)
    expect(where).toContain(`po.source = $2`)
    expect(where).toContain(`po.status <> 'cancelled'`)
    expect(params).toEqual(['%版号甲%', 'manual'])
  })

  it('勾选显示全部才显示已取消', () => {
    const { where } = buildPaperOrderListWhere({ showAll: true })
    expect(where).not.toContain('cancelled')
  })

  it('状态筛选明确选已取消时直接查已取消，不叠加排除', () => {
    const { where, params } = buildPaperOrderListWhere({ status: 'cancelled' })
    expect(where).toContain('po.status = $1')
    expect(where).not.toContain(`<> 'cancelled'`)
    expect(params).toEqual(['cancelled'])
  })

  it('状态筛选选其他状态时只查该状态', () => {
    const { where, params } = buildPaperOrderListWhere({ status: 'draft' })
    expect(where).toContain('po.status = $1')
    expect(params).toEqual(['draft'])
  })

  it('未关联筛选本身排除已取消（与未关联计数同口径），显示全部也不放行', () => {
    const { where } = buildPaperOrderListWhere({ unlinked: true, showAll: true })
    expect(where).toContain(`po.order_id IS NULL AND po.status <> 'cancelled'`)
  })

  it('按订单查（订单详情作废留痕走 showAll）默认仍排除已取消', () => {
    expect(buildPaperOrderListWhere({ orderId: 'x' }).where).toContain(
      `po.status <> 'cancelled'`,
    )
    expect(
      buildPaperOrderListWhere({ orderId: 'x', showAll: true }).where,
    ).not.toContain('cancelled')
  })
})

describe('AI 查询已取消口径', () => {
  it('明确问已取消才认，取消动作句不误判', () => {
    expect(wantsCancelledPaperOrders('查已取消的订纸工单')).toBe(true)
    expect(wantsCancelledPaperOrders('取消的订纸单有哪些')).toBe(true)
    expect(wantsCancelledPaperOrders('查一下最近的订纸工单')).toBe(false)
    expect(wantsCancelledPaperOrders('取消这张订纸工单')).toBe(false)
  })

  it('两条 AI 查询路径与 MCP 直查都接了明确问已取消', () => {
    const dash = readFileSync('src/server/dashboard-assistant.ts', 'utf8')
    const batch3 = readFileSync('src/server/ai-control-batch3.ts', 'utf8')
    const mcp = readFileSync('src/server/agent-mcp.ts', 'utf8')
    expect(dash).toContain('wantsCancelledPaperOrders')
    expect(batch3).toContain('wantsCancelledQuery')
    expect(mcp).toContain(`status ${'$'}{wantsCancelled ? "= 'cancelled'" : "<> 'cancelled'"}`)
  })
})

describe('页面与详情口径', () => {
  it('列表页有显示全部勾选并透传 showAll', () => {
    const page = readFileSync('src/app/(dashboard)/paper-orders/page.tsx', 'utf8')
    const client = readFileSync(
      'src/app/(dashboard)/paper-orders/PaperOrdersClient.tsx',
      'utf8',
    )
    expect(page).toContain("get('showAll')")
    expect(client).toContain('显示全部（含已取消）')
    expect(client).toContain("params.set('showAll', '1')")
  })

  it('详情直链按 id 查询不带状态排除，已取消工单仍可打开', () => {
    const server = readFileSync('src/server/paper-orders.ts', 'utf8')
    const detail = server.slice(server.indexOf('export async function getPaperOrder'))
    expect(detail.slice(0, detail.indexOf('export async function resolveCustomerByPlateName')))
      .not.toContain('cancelled')
  })

  it('订单详情保留作废留痕（showAll），未关联计数排除已取消', () => {
    const orderPage = readFileSync('src/app/(dashboard)/orders/[id]/page.tsx', 'utf8')
    expect(orderPage).toContain('listPaperOrders({ orderId: id, showAll: true })')
    const manualLink = readFileSync('src/server/paper-order-manual-link.ts', 'utf8')
    expect(manualLink).toContain(`po.order_id IS NULL AND po.status <> 'cancelled'`)
  })
})
