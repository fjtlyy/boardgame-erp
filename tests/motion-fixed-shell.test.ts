import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Motion 动画 + 固定窗口布局回归（2026-12-29）：
 * - 整个 dashboard 固定一屏高，侧栏/顶栏不动，只有内容区内部滚动且不显示滚动条；
 * - 按钮 Motion 按压反馈，禁用/reduced-motion 时不缩放；
 * - import 只用 motion/react，不用旧包名 framer-motion。
 * 这里做源码结构扫描防回退；视觉效果靠部署后桌面/手机目视验收。
 */
const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('motion fixed shell', () => {
  it('package.json 有 motion 依赖且无 framer-motion 直接依赖', () => {
    const pkg = JSON.parse(read('package.json')) as {
      dependencies: Record<string, string>
    }
    expect(pkg.dependencies.motion).toBeTruthy()
    expect(pkg.dependencies['framer-motion']).toBeUndefined()
  })

  it('globals.css 定义 scrollbar-hidden（webkit + firefox + ie）', () => {
    const css = read('src/app/globals.css')
    expect(css).toContain('@utility scrollbar-hidden')
    expect(css).toContain('scrollbar-width: none')
    expect(css).toContain('&::-webkit-scrollbar')
  })

  it('dashboard shell 固定一屏、内容区内部滚动隐藏滚动条、打印恢复正常流', () => {
    const shell = read('src/components/layout/dashboard-shell.tsx')
    expect(shell).toContain('h-dvh')
    expect(shell).toContain('overflow-hidden')
    expect(shell).toContain('scrollbar-hidden')
    expect(shell).toContain('overflow-y-auto')
    expect(shell).toContain('print:overflow-visible')
    expect(shell).toContain('MotionConfig reducedMotion="user"')
    expect(shell).toContain('PageTransition')
  })

  it('侧栏导航内部滚动隐藏滚动条', () => {
    const sidebar = read('src/components/layout/app-sidebar.tsx')
    expect(sidebar).toContain('scrollbar-hidden')
    expect(sidebar).toContain('overflow-y-auto')
  })

  it('Button 用 motion/react 按压反馈，禁用与 reduced-motion 不缩放', () => {
    const button = read('src/components/ui/button.tsx')
    expect(button).toContain("from 'motion/react'")
    expect(button).not.toContain("from 'framer-motion'")
    expect(button).toContain('whileTap')
    expect(button).toContain('whileHover')
    expect(button).toContain('useReducedMotion')
    expect(button).toContain('!disabled')
  })

  it('FadeIn/PageTransition 只动 transform/opacity 且打印强制可见', () => {
    const fade = read('src/components/motion/fade-in.tsx')
    expect(fade).toContain("from 'motion/react'")
    expect(fade).toContain('print:opacity-100')
    expect(fade).toContain('usePathname')
  })

  it('回到顶部滚内容区而不是窗口（固定窗口下 window.scrollTo 无效）', () => {
    for (const p of [
      'src/app/(dashboard)/finance/FinanceClient.tsx',
      'src/app/(dashboard)/incoming-invoices/IncomingInvoicesClient.tsx',
      'src/app/(dashboard)/tax-rebates/TaxRebatesClient.tsx',
    ]) {
      const src = read(p)
      expect(src).toContain('scrollContentToTop()')
      expect(src).not.toContain('window.scrollTo')
    }
  })
})
