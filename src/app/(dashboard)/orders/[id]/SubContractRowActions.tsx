'use client'

import { useState } from 'react'
import { FileSpreadsheet, FileText, Pencil, Printer } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { ComponentAllocation, SubContractRow } from '@/server/orders'
import type { Supplier } from '@/server/supplier-meta'

import type { ComponentRef } from './OrderActions'
import { SubContractEditDialog } from './SubContractEditDialog'

export function SubContractRowActions({
  orderId,
  sub,
  allocations,
  componentRefs,
  suppliers,
}: {
  orderId: string
  sub: SubContractRow
  allocations: ComponentAllocation[]
  componentRefs: Record<string, ComponentRef>
  suppliers: Supplier[]
}) {
  const [editOpen, setEditOpen] = useState(false)
  // 拆单确认即已下发：草稿（存量）/已下发均可编辑，导出始终可用
  const canEdit = sub.status === 'draft' || sub.status === 'issued'

  return (
    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
      <Button variant="outline" size="sm" className="h-8" asChild>
        <a href={`/api/sub-contracts/${sub.id}/export?format=docx`}>
          <FileText className="size-3.5" />
          Word
        </a>
      </Button>
      <Button variant="outline" size="sm" className="h-8" asChild>
        <a href={`/api/sub-contracts/${sub.id}/export?format=xlsx`}>
          <FileSpreadsheet className="size-3.5" />
          Excel
        </a>
      </Button>
      <Button variant="outline" size="sm" className="h-8" asChild>
        <a href={`/sub-contracts/${sub.id}/print`} target="_blank" rel="noreferrer">
          <Printer className="size-3.5" />
          打印 / PDF
        </a>
      </Button>
      {canEdit && (
        <>
          <Button type="button" variant="secondary" size="sm" className="h-8" onClick={() => setEditOpen(true)}>
            <Pencil className="size-3.5" />
            编辑
          </Button>
          {editOpen && (
            <SubContractEditDialog
              orderId={orderId}
              sub={sub}
              allocations={allocations}
              componentRefs={componentRefs}
              suppliers={suppliers}
              onClose={() => setEditOpen(false)}
            />
          )}
        </>
      )}
    </div>
  )
}
