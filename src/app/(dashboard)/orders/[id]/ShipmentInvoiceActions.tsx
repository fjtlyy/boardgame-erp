'use client'

import { useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'

type SupplierLite = { id: string; code: string; name: string }

export function ShipmentInvoiceActions({ shipmentId }: { shipmentId: string }) {
  const [suppliers, setSuppliers] = useState<SupplierLite[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    async function run() {
      try {
        setErr(null)
        const r = await fetch(`/api/shipments/${shipmentId}/invoice-suppliers`, { cache: 'no-store' })
        const j = (await r.json()) as { suppliers: SupplierLite[] }
        if (!alive) return
        setSuppliers(Array.isArray(j.suppliers) ? j.suppliers : [])
      } catch (e) {
        if (!alive) return
        setErr((e as Error).message)
        setSuppliers([])
      }
    }
    run()
    return () => {
      alive = false
    }
  }, [shipmentId])

  const has = useMemo(() => (suppliers ?? []).length > 0, [suppliers])

  if (suppliers === null) {
    return (
      <Button size="sm" variant="outline" disabled>
        开票样式…
      </Button>
    )
  }

  if (!has) {
    return (
      <Button size="sm" variant="outline" disabled title={err ?? '该批次未识别到供应商（需先拆单分配）'}>
        开票样式（无供应商）
      </Button>
    )
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {suppliers.map((s) => (
        <Button key={s.id} size="sm" variant="outline" asChild>
          <a href={`/api/shipments/${shipmentId}/invoice?format=docx&supplierId=${s.id}`}>
            开票样式（{s.name}）
          </a>
        </Button>
      ))}
    </div>
  )
}

