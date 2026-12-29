'use client'

import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,border-color,box-shadow] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
        destructive:
          'bg-destructive text-white shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
        outline:
          'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50',
        secondary: 'bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        sm: 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

/**
 * 共享按钮：Motion 按压反馈（悬停微放大、按下缩放回弹，只动 transform）。
 * - 禁用/加载（disabled）时不做任何缩放，文字与状态照常显示，动画不遮挡、不延迟提交。
 * - prefers-reduced-motion 时不缩放。
 * - asChild（包 Link 等）走 CSS active 缩放，效果一致且不改变子元素结构。
 */
function Button({
  className,
  variant,
  size,
  asChild = false,
  disabled,
  ...props
}: React.ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const reduceMotion = useReducedMotion()
  const classes = cn(buttonVariants({ variant, size, className }))

  if (asChild) {
    return (
      <Slot
        data-slot="button"
        aria-disabled={disabled || undefined}
        className={cn(
          classes,
          'transition-[color,background-color,border-color,box-shadow,transform] duration-150',
          !disabled && 'motion-safe:active:scale-[0.97]',
          disabled && 'pointer-events-none opacity-50',
        )}
        {...props}
      />
    )
  }

  const animateScale = !reduceMotion && !disabled && variant !== 'link'
  return (
    <motion.button
      data-slot="button"
      className={classes}
      disabled={disabled}
      whileHover={animateScale ? { scale: 1.02 } : undefined}
      whileTap={animateScale ? { scale: 0.97 } : undefined}
      transition={{ type: 'spring', stiffness: 500, damping: 30, mass: 0.6 }}
      {...(props as HTMLMotionProps<'button'>)}
    />
  )
}

export { Button, buttonVariants }
