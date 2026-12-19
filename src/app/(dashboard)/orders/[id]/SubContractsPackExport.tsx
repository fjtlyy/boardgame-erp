'use client'

import { useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'

import { Button } from '@/components/ui/button'

/** 订单下多个子订单多选打包下载 Excel（汇总表 + 每子订单一表）。 */
export function SubContractsPackExport({
  orderId,
  subs,
}: {
  orderId: string
  subs: Array<{ id: string; code: string }>
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(subs.map((s) => s.id)))
  if (subs.length === 0) return null
  const allSelected = selected.size === subs.length
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const href = `/api/orders/${orderId}/sub-contracts/export?ids=${subs
    .filter((s) => selected.has(s.id))
    .map((s) => s.id)
    .join(',')}`
  return (
    <div className="mb-3 rounded-md border border-dashed p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) =>
              setSelected(e.target.checked ? new Set(subs.map((s) => s.id)) : new Set())
            }
          />
          全选
        </label>
        <span className="text-xs text-muted-foreground">
          已选 {selected.size}/{subs.length} 个子订单
        </span>
        <Button variant="outline" size="sm" className="h-8 ml-auto" asChild={selected.size > 0} disabled={selected.size === 0}>
          {selected.size > 0 ? (
            <a href={href}>
              <FileSpreadsheet className="size-3.5" />
              打包下载Excel
            </a>
          ) : (
            <span>
              <FileSpreadsheet className="size-3.5" />
              打包下载Excel
            </span>
          )}
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {subs.map((s) => (
          <label key={s.id} className="flex items-center gap-1.5 text-xs font-mono">
            <input
              type="checkbox"
              checked={selected.has(s.id)}
              onChange={() => toggle(s.id)}
            />
            {s.code}
          </label>
        ))}
      </div>
    </div>
  )
}
