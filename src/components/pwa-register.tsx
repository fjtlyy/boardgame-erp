'use client'

import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/**
 * PWA 注册 + 安装提示：注册 service worker（只缓存静态资源），
 * 浏览器给出安装机会时在底部显示“安装到手机桌面”条，可关闭。
 * 需 HTTPS 或 localhost，普通 HTTP 局域网地址不会触发安装/语音。
 */
export function PwaRegister() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // 注册失败（如非 HTTPS）不影响正常使用
      })
    }
    const onPrompt = (e: Event) => {
      e.preventDefault()
      setInstallEvent(e as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', onPrompt)
    return () => window.removeEventListener('beforeinstallprompt', onPrompt)
  }, [])

  if (!installEvent || dismissed) return null
  return (
    <div
      className="fixed inset-x-3 bottom-3 z-50 flex items-center gap-3 rounded-2xl border bg-card p-3 shadow-lg sm:left-auto sm:right-4 sm:w-80"
      style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
    >
      <p className="min-w-0 flex-1 text-sm">
        把桌游 ERP 安装到手机桌面，像 App 一样打开
      </p>
      <button
        type="button"
        className="flex shrink-0 items-center gap-1 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground"
        onClick={() => {
          void installEvent.prompt().then(() => installEvent.userChoice).then(() => {
            setInstallEvent(null)
          })
        }}
      >
        <Download className="size-4" /> 安装
      </button>
      <button
        type="button"
        aria-label="关闭安装提示"
        className="shrink-0 text-muted-foreground"
        onClick={() => setDismissed(true)}
      >
        <X className="size-4" />
      </button>
    </div>
  )
}
