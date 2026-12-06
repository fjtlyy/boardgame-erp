'use client'

import { useEffect } from 'react'

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('[ui-error]', error.digest ?? '(no digest)', error.message)
  }, [error])

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md space-y-4 text-center">
        <h1 className="text-2xl font-semibold">出错了</h1>
        <p className="text-muted-foreground">
          页面遇到一个未预期的错误，已记录到服务端日志。
          {error.digest ? (
            <span className="ml-1 text-xs">requestId={error.digest}</span>
          ) : null}
        </p>
        <button
          type="button"
          onClick={reset}
          className="rounded-md border px-4 py-2 text-sm hover:bg-muted"
        >
          重试
        </button>
      </div>
    </main>
  )
}
