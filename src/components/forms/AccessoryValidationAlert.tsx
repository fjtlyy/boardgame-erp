'use client'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'

/** 将 react-hook-form / Zod resolver 的错误树展开为可读列表 */
export function collectReactHookFormErrors(errors: unknown): string[] {
  const lines: string[] = []

  function walk(node: unknown, pathParts: string[]) {
    if (node === null || node === undefined) return
    if (typeof node !== 'object') return
    const obj = node as Record<string, unknown>
    const msg = obj.message
    if (typeof msg === 'string' && msg.trim()) {
      const p = pathParts.filter(Boolean).join('.')
      lines.push(p ? `${p}: ${msg}` : msg)
      return
    }
    for (const key of Object.keys(obj)) {
      if (key === 'message' || key === 'ref' || key === 'type') continue
      walk(obj[key], [...pathParts, key])
    }
  }

  walk(errors, [])
  return lines.length ? lines : ['存在校验错误，请检查表单中标红的必填项与格式。']
}

export function formatServerAccessoryErrors(
  errors: ReadonlyArray<{ path: string[]; message: string }>,
): string[] {
  return errors.map((e) => `${e.path.length ? e.path.join('.') : '（根）'}: ${e.message}`)
}

export function AccessoryValidationAlert({
  open,
  title = '无法保存',
  messages,
  onClose,
}: {
  open: boolean
  title?: string
  messages: string[]
  onClose: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogScrollBody className="space-y-2 text-sm">
          <p className="text-muted-foreground">请填写正确值后重试：</p>
          <ul className="list-disc space-y-1.5 pl-5">
            {messages.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </DialogScrollBody>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            我知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
