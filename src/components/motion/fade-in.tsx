'use client'

import { motion } from 'motion/react'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/**
 * 控制台模块入场：淡入 + 轻微上移（transform/opacity only）。
 * delay 用于模块间克制 stagger（建议 ≤0.3s 封顶）；数字本身不做计数动画。
 * prefers-reduced-motion 由外层 MotionConfig reducedMotion="user" 处理：
 * 自动去掉位移、只保留淡入。打印时强制不透明、无位移。
 */
export function FadeIn({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode
  delay?: number
  className?: string
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay, ease: [0.22, 1, 0.36, 1] }}
      className={cn('print:opacity-100 print:[transform:none]', className)}
    >
      {children}
    </motion.div>
  )
}

/**
 * 页面切换淡入：以 pathname 为 key，换页时新页面淡入上移。
 * 同页 router.refresh() / 锚点跳转 pathname 不变，不重播、不丢 AI 对话与输入。
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  return (
    <motion.div
      key={pathname}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      className="print:opacity-100 print:[transform:none]"
    >
      {children}
    </motion.div>
  )
}
