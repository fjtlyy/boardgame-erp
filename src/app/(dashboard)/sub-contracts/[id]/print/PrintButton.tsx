'use client'

import { useEffect } from 'react'

/** 打开打印联单页后自动弹出系统打印对话框（可另存为 PDF） */
export function PrintButton() {
  useEffect(() => {
    const t = window.setTimeout(() => window.print(), 300)
    return () => window.clearTimeout(t)
  }, [])
  return null
}
