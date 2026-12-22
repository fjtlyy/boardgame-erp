import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (p: string) => readFileSync(path.join(root, p), 'utf8')

describe('订单页手机端适配（390px 不溢出）', () => {
  const detail = read('src/app/(dashboard)/orders/[id]/page.tsx')
  const actions = read('src/app/(dashboard)/orders/[id]/OrderActions.tsx')
  const metro = read('src/app/(dashboard)/orders/[id]/OrderMetroProgress.tsx')
  const list = read('src/app/(dashboard)/orders/page.tsx')

  it('详情顶部纵向堆叠，操作按钮两列网格全可见', () => {
    expect(detail).toContain('flex flex-col gap-3 md:flex-row')
    expect(detail).toContain('grid w-full grid-cols-2 gap-2')
    expect(detail).toContain('[&>div]:col-span-2')
    expect(actions).toContain('flex w-full items-center gap-2 sm:w-auto')
    expect(actions).toContain('flex-1 sm:flex-none')
  })

  it('订单号不换行挤压，标题与客户行可断行', () => {
    expect(detail).toContain('font-mono whitespace-nowrap')
    expect(detail).toContain('break-words text-xl')
    expect(detail).toContain('break-all')
  })

  it('地铁图站宽足够、小字完整、横滑有提示且首尾不裁', () => {
    expect(metro).toContain('min-w-[900px] px-2')
    expect(metro).toContain('min-w-[100px] flex-1 snap-center')
    expect(metro).toContain('左右滑动查看全部 9 站')
    expect(metro).toContain('break-words')
    expect(metro).not.toContain('whitespace-nowrap')
  })

  it('统计卡片手机间距与字号适配', () => {
    expect(detail).toContain('grid grid-cols-2 gap-3 sm:gap-4')
    expect(detail).toContain('px-4 py-3 sm:px-6 sm:py-4')
    expect(detail).toContain('text-xl font-semibold tracking-tight sm:text-2xl')
  })

  it('列表页按钮/搜索/日期不溢出，表格横滑有提示', () => {
    expect(list).toContain('grid w-full grid-cols-2 gap-2')
    expect(list).toContain('w-full min-w-0 flex-1 sm:min-w-60')
    expect(list).toContain('min-w-0 flex-1 sm:w-36')
    expect(list).toContain('表格可左右滑动查看全部列')
    expect(list).toContain('min-w-[860px]')
    expect(detail).toContain('min-w-[640px]')
  })

  it('桌面端布局保留（md 横排、sm 按钮自适应宽）', () => {
    expect(detail).toContain('md:flex-row md:items-start md:justify-between')
    expect(detail).toContain('sm:flex sm:flex-wrap')
    expect(list).toContain('sm:flex-row sm:items-center sm:justify-between')
  })
})
