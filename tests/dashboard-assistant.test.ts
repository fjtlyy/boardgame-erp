import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  assistantPermissionDenial,
  classifyIntent,
  intentFromLlm,
  parseOrderQueryFilter,
  parseRelativeDateRange,
} from '@/lib/dashboard-assistant'

const TODAY = '2026-12-16'

describe('控制台助手意图分类（规则优先）', () => {
  it('一句话建单：数量+套数识别为 create_order', () => {
    const r = classifyIntent('给示例客户做 5000 套卡牌，63×88mm，下月交货', TODAY)
    expect(r.intent).toBe('create_order')
  })

  it('查上个月未发货订单：query_orders 带日期范围与未发完', () => {
    const r = classifyIntent('查一下上个月未发货的订单', TODAY)
    expect(r.intent).toBe('query_orders')
    expect(r.orderFilter?.unshipped).toBe(true)
    expect(r.orderFilter?.createdFrom).toBe('2026-11-01')
    expect(r.orderFilter?.createdTo).toBe('2026-11-30')
  })

  it('客户游戏名进度查询：关键词保留客户/游戏名', () => {
    const r = classifyIntent('示例客户的星际卡牌订单到哪一步了', TODAY)
    expect(r.intent).toBe('query_orders')
    expect(r.orderFilter?.keyword).toContain('示例客户')
    expect(r.orderFilter?.keyword).toContain('星际卡牌')
  })

  it('财务/退税/发票/交期/导航分类', () => {
    expect(classifyIntent('逾期应收有多少', TODAY).intent).toBe('finance_query')
    expect(classifyIntent('逾期应收有多少', TODAY).financeKind).toBe('receivable')
    expect(classifyIntent('这个月利润多少', TODAY).financeKind).toBe('profit')
    expect(classifyIntent('退税待申报还有多少', TODAY).intent).toBe('tax_rebate_query')
    expect(classifyIntent('进项发票待确认有几张', TODAY).intent).toBe('invoice_query')
    expect(classifyIntent('交期临近的有哪些', TODAY).intent).toBe('delivery_query')
    const nav = classifyIntent('打开进项发票', TODAY)
    expect(nav.intent).toBe('navigate')
    expect(nav.navHref).toBe('/incoming-invoices')
    expect(classifyIntent('新建客户', TODAY).navHref).toBe('/customers')
  })

  it('无法识别返回 unknown，不瞎答', () => {
    expect(classifyIntent('今天天气怎么样', TODAY).intent).toBe('unknown')
    expect(classifyIntent('', TODAY).intent).toBe('unknown')
  })

  it('追问合并上一轮筛选', () => {
    const first = classifyIntent('查一下示例客户的订单', TODAY)
    const follow = classifyIntent('其中未发货的', TODAY, {
      lastOrderFilter: first.orderFilter,
    })
    expect(follow.intent).toBe('query_orders')
    expect(follow.followUp).toBe(true)
    expect(follow.orderFilter?.unshipped).toBe(true)
    expect(follow.orderFilter?.keyword).toContain('示例客户')
  })
})

describe('查询筛选生成', () => {
  it('状态/逾期/临近/部分发货关键词', () => {
    expect(parseOrderQueryFilter('生产中的订单', TODAY).statuses).toContain('in_production')
    const overdue = parseOrderQueryFilter('哪些订单出货逾期了', TODAY)
    expect(overdue.deliveryOverdue).toBe(true)
    expect(overdue.unshipped).toBe(true)
    expect(parseOrderQueryFilter('临近出货的订单', TODAY).deliveryDueSoon).toBe(true)
    expect(parseOrderQueryFilter('部分发货的订单', TODAY).partialUnfinished).toBe(true)
  })

  it('相对日期：本月/最近天数/今年', () => {
    expect(parseRelativeDateRange('本月订单', TODAY)).toEqual({
      from: '2026-12-01',
      to: TODAY,
      label: '本月创建',
    })
    expect(parseRelativeDateRange('最近 30 天', TODAY)?.from).toBe('2026-11-17')
    expect(parseRelativeDateRange('今年的订单', TODAY)?.from).toBe('2026-01-01')
  })
})

describe('权限隔离', () => {
  it('员工问利润/应收/退税被拒，管理员放行', () => {
    expect(assistantPermissionDenial('finance_query', 'profit', false)).toContain('仅管理员')
    expect(assistantPermissionDenial('finance_query', 'receivable', false)).toContain('仅管理员')
    expect(assistantPermissionDenial('tax_rebate_query', null, false)).toContain('仅管理员')
    expect(assistantPermissionDenial('finance_query', 'profit', true)).toBeNull()
    expect(assistantPermissionDenial('query_orders', null, false)).toBeNull()
    expect(assistantPermissionDenial('invoice_query', null, false)).toBeNull()
  })
})

describe('LLM 意图输出校验（防编造）', () => {
  it('合法分类转 IntentResult，关键词须在原文出现', () => {
    const r = intentFromLlm(
      { intent: 'query_orders', keyword: '星际卡牌' },
      '帮我看看星际卡牌那批货',
      TODAY,
    )
    expect(r?.intent).toBe('query_orders')
    expect(r?.orderFilter?.keyword).toBe('星际卡牌')
  })

  it('模型编造的关键词被丢弃，非法输出返回 null', () => {
    const r = intentFromLlm(
      { intent: 'query_orders', keyword: '不存在的客户' },
      '帮我看看那批货',
      TODAY,
    )
    expect(r?.orderFilter?.keyword).not.toBe('不存在的客户')
    expect(intentFromLlm({ intent: 'drop_table' }, 'x', TODAY)).toBeNull()
    expect(intentFromLlm('not json object', 'x', TODAY)).toBeNull()
  })

  it('导航目标必须在白名单内', () => {
    const r = intentFromLlm({ intent: 'navigate', navLabel: '外部网站' }, '打开外部网站', TODAY)
    expect(r).toBeNull()
  })
})

describe('写操作只出草稿（静态核查）', () => {
  it('助手服务端不直接写订单/发票，只调用解析与只读查询', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/server/dashboard-assistant.ts'),
      'utf8',
    )
    expect(src).not.toMatch(/INSERT INTO|UPDATE erp\.|DELETE FROM/)
    expect(src).toContain('parseSmartOrderEntry')
    expect(src).toContain('assistantPermissionDenial')
  })

  it('API 路由要求登录', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/app/api/dashboard-assistant/route.ts'),
      'utf8',
    )
    expect(src).toContain('getCurrentUser')
    expect(src).toContain('401')
  })
})
