'use client'

import { Button } from '@/components/ui/button'
import type { OrderValidationResult } from '@/lib/order-validation'

/** AI 校验结果：红阻断、黄确认、绿通过；每项显示依据与建议值。 */
export function OrderValidationPanel({
  result,
  onConfirmSave,
  onBackToEdit,
}: {
  result: OrderValidationResult
  onConfirmSave: () => void
  onBackToEdit: () => void
}) {
  const tone =
    result.level === 'red'
      ? 'border-red-400 bg-red-50 dark:bg-red-950/30'
      : result.level === 'yellow'
        ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30'
        : 'border-green-400 bg-green-50 dark:bg-green-950/30'
  const icon = result.level === 'red' ? '🔴' : result.level === 'yellow' ? '🟡' : '🟢'
  return (
    <div className={`rounded-md border px-3 py-3 text-sm space-y-2 ${tone}`} role="alert">
      <p className="font-medium">{icon} AI 校验：{result.summary}</p>
      <ul className="space-y-1.5">
        {result.issues.map((i, idx) => (
          <li key={idx}>
            <span>{i.level === 'red' ? '🔴' : '🟡'} <b>{i.scope}</b>：{i.message}</span>
            <span className="block text-xs text-muted-foreground">
              依据（{i.source}）：{i.basis}
              {i.suggestion ? `；建议：${i.suggestion}` : ''}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex gap-2 pt-1">
        {result.level === 'yellow' && (
          <Button type="button" size="sm" onClick={onConfirmSave}>
            我已核对，确认无误并保存
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={onBackToEdit}>
          返回修改
        </Button>
      </div>
    </div>
  )
}
