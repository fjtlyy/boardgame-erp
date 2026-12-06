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
import { createPaperOrder, type PaperType } from '@/server/paper-orders'

export function NewPaperOrderForm({
  customers,
  paperTypes,
}: {
  customers: Customer[]
  paperTypes: PaperType[]
}) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)

  async function handleSubmit(values: PaperOrderFormValues) {
    setSaving(true)
    try {
      const r = await createPaperOrder(formValuesToInput(values))
      if (!r.ok) {
        toast.error('保存失败', { description: r.errors.map((x) => x.message).join('\n') })
        return
      }
      toast.success(`工单已创建：${r.paperOrder.code}`)
      router.push('/paper-orders')
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  return (
    <PaperOrderForm
      mode="create"
      customers={customers}
      paperTypes={paperTypes}
      saving={saving}
      onSubmit={handleSubmit}
      onCancel={() => router.back()}
    />
  )
}
