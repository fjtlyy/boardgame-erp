'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'

import {
  PaperOrderForm,
  formValuesToInput,
  type PaperOrderFormValues,
} from '@/components/forms/PaperOrderForm'
import type { Customer } from '@/server/customers'
import { updatePaperOrder, type PaperOrder, type PaperType } from '@/server/paper-orders'

export function PaperOrderEditClient({
  order,
  customers,
  paperTypes,
}: {
  order: PaperOrder
  customers: Customer[]
  paperTypes: PaperType[]
}) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)

  async function handleSubmit(values: PaperOrderFormValues) {
    setSaving(true)
    try {
      const r = await updatePaperOrder({ id: order.id, ...formValuesToInput(values) })
      if (!r.ok) {
        toast.error('保存失败', { description: r.errors.map((x) => x.message).join('\n') })
        return
      }
      toast.success('工单已保存')
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  return (
    <PaperOrderForm
      mode="edit"
      code={order.code}
      initialOrder={order}
      customers={customers}
      paperTypes={paperTypes}
      saving={saving}
      onSubmit={handleSubmit}
      onCancel={() => router.push('/paper-orders')}
    />
  )
}
