import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SectionCard } from '@/components/console/section-card'
import { StageBar } from '@/components/console/stage-bar'
import { EmptyState, ErrorState, NoPermissionState } from '@/components/console/states'
import { StatCard } from '@/components/console/stat-card'

describe('console StatCard', () => {
  it('renders value, hint and href verbatim', () => {
    const html = renderToStaticMarkup(
      createElement(StatCard, {
        label: '出货逾期',
        value: 3,
        hint: '出货口径：未发完且已过预计出货日',
        tone: 'destructive',
        href: '/orders?deliveryOverdue=1',
      }),
    )
    expect(html).toContain('href="/orders?deliveryOverdue=1"')
    expect(html).toContain('出货逾期')
    expect(html).toContain('>3<')
    expect(html).toContain('出货口径：未发完且已过预计出货日')
    expect(html).toContain('text-destructive')
  })

  it('zero value converges alert tone to neutral', () => {
    const html = renderToStaticMarkup(
      createElement(StatCard, { label: '已逾期', value: 0, tone: 'destructive' }),
    )
    expect(html).toContain('>0<')
    expect(html).not.toContain('text-destructive')
    expect(html).not.toContain('border-destructive')
  })

  it('null value renders empty state dash with empty hint', () => {
    const html = renderToStaticMarkup(
      createElement(StatCard, { label: '未收款', value: null, emptyHint: '暂无数据' }),
    )
    expect(html).toContain('—')
    expect(html).toContain('暂无数据')
  })
})

describe('console StageBar', () => {
  it('renders counts, share percent and hrefs', () => {
    const html = renderToStaticMarkup(
      createElement(StageBar, {
        ariaLabel: '订单流水线阶段',
        stages: [
          { key: 'a', label: '待确认', count: 1, href: '/orders?progressStage=a' },
          { key: 'b', label: '生产中', count: 3, href: '/orders?progressStage=b' },
        ],
      }),
    )
    expect(html).toContain('href="/orders?progressStage=a"')
    expect(html).toContain('25%')
    expect(html).toContain('75%')
  })

  it('all-zero stages show 0% instead of dividing by zero', () => {
    const html = renderToStaticMarkup(
      createElement(StageBar, {
        ariaLabel: '打样流水线阶段',
        stages: [{ key: 'a', label: '待打样', count: 0, href: '/sample-orders?stage=a' }],
      }),
    )
    expect(html).toContain('0%')
    expect(html).not.toContain('NaN')
  })

  it('empty stages render empty state', () => {
    const html = renderToStaticMarkup(
      createElement(StageBar, { ariaLabel: '阶段', stages: [] }),
    )
    expect(html).toContain('暂无阶段数据')
  })
})

describe('console SectionCard and states', () => {
  it('ready state renders children with title and subtitle', () => {
    const html = renderToStaticMarkup(
      createElement(
        SectionCard,
        { title: '经营异常监控', subtitle: '两组口径分开标注' },
        createElement('p', null, '内容'),
      ),
    )
    expect(html).toContain('经营异常监控')
    expect(html).toContain('两组口径分开标注')
    expect(html).toContain('内容')
  })

  it('empty/error/no-permission states replace children with clear copy', () => {
    const empty = renderToStaticMarkup(
      createElement(SectionCard, { title: '重点订单', state: 'empty' }, '不应出现'),
    )
    expect(empty).toContain('暂无数据')
    expect(empty).not.toContain('不应出现')

    const error = renderToStaticMarkup(createElement(ErrorState, {}))
    expect(error).toContain('暂时加载不出来')

    const denied = renderToStaticMarkup(createElement(NoPermissionState, {}))
    expect(denied).toContain('无权查看')

    const blank = renderToStaticMarkup(
      createElement(EmptyState, { title: '暂无需要处理的异常' }),
    )
    expect(blank).toContain('暂无需要处理的异常')
  })
})
