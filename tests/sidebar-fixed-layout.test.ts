import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = process.cwd()
const read = (p: string) => readFileSync(path.join(root, p), 'utf8')

describe('桌面端左栏固定、右侧独立滚动', () => {
  const shell = read('src/components/layout/dashboard-shell.tsx')
  const sidebar = read('src/components/layout/app-sidebar.tsx')

  it('外壳锁定视口高度，整页不再滚动', () => {
    expect(shell).toContain('flex h-dvh w-full overflow-hidden')
    expect(shell).not.toContain('min-h-screen')
  })

  it('桌面左栏 sticky 全高固定，小屏仍是抽屉', () => {
    expect(shell).toContain('md:sticky md:top-0 md:h-dvh')
    expect(shell).toContain('fixed inset-y-0 left-0')
    expect(shell).toContain('-translate-x-full md:translate-x-0')
    expect(shell).toContain('md:hidden')
  })

  it('右侧内容区独立滚动，顶栏保持在顶部', () => {
    expect(shell).toContain('min-h-0 flex-1 overflow-x-hidden overflow-y-auto')
    expect(shell).toContain('sticky top-0 z-30 flex h-14 shrink-0')
  })

  it('左栏菜单长时栏内滚动，品牌与账号区不被挤走', () => {
    expect(sidebar).toContain('min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto')
    expect(sidebar).toContain('mb-2 flex shrink-0')
    expect(sidebar).toContain('mt-auto shrink-0')
  })

  it('打印时恢复自然高度，不裁剪内容', () => {
    expect(shell).toContain('print:h-auto print:overflow-visible')
    expect(shell).toContain('print:static print:h-auto')
    expect(shell).toContain('print:overflow-visible')
  })
})

describe('收起/展开与精简模式（只显示图标）', () => {
  const shell = read('src/components/layout/dashboard-shell.tsx')
  const sidebar = read('src/components/layout/app-sidebar.tsx')

  it('左栏底部有明确收起/展开按钮，与顶栏共用同一状态', () => {
    expect(sidebar).toContain('收起侧栏（精简模式）')
    expect(sidebar).toContain("collapsed ? '展开侧栏'")
    expect(sidebar).toContain('onToggleCollapsed')
    expect(shell).toContain('onToggleCollapsed={toggleCollapsed}')
    expect(shell).toContain('aria-pressed={collapsed}')
  })

  it('精简模式桌面端收窄只留图标，悬停有文字提示', () => {
    expect(shell).toContain("collapsed ? 'w-60 md:w-[4.25rem]' : 'w-60'")
    expect(sidebar).toContain("collapsed && 'md:hidden'")
    expect(sidebar).toContain('title={collapsed ? item.label : undefined}')
    expect(sidebar).toContain('aria-label={item.label}')
  })

  it('当前页高亮在精简模式仍可辨', () => {
    expect(sidebar).toContain("aria-current={active ? 'page' : undefined}")
    expect(sidebar).toContain('shadow-[inset_2px_0_0_0_var(--sidebar-ring)]')
  })

  it('选择记住，刷新后保持', () => {
    expect(shell).toContain("localStorage.getItem(STORAGE_KEY)")
    expect(shell).toContain("localStorage.setItem(STORAGE_KEY, next ? '1' : '0')")
  })

  it('小屏抽屉不受精简模式影响，账号登出图标化可点', () => {
    expect(sidebar).not.toContain("collapsed && 'justify-center px-0'")
    expect(sidebar).toContain("collapsed && 'md:justify-center md:px-0'")
    expect(sidebar).toContain("aria-label={`登出 ${username ?? ''}`.trim()}")
    expect(sidebar).toContain('md:flex')
  })
})
