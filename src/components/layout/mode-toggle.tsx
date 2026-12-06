'use client'

import { Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'
import * as React from 'react'

import { Button } from '@/components/ui/button'

export function ModeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => {
    React.startTransition(() => setMounted(true))
  }, [])

  if (!mounted) {
    return (
      <Button variant="outline" size="icon" className="size-9 shrink-0" aria-label="主题">
        <Sun className="size-4 opacity-0" />
      </Button>
    )
  }

  const isDark = resolvedTheme === 'dark'
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-9 shrink-0"
      aria-label={isDark ? '切换为浅色' : '切换为深色'}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
    >
      {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </Button>
  )
}
