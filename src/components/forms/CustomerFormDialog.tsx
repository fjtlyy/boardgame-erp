'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  createCustomer,
  updateCustomer,
  type Customer,
} from '@/server/customers'

import { AddressFields, type AddressShape } from './AddressFields'

export function CustomerFormDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial?: Customer
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!initial
  const [code, setCode] = useState(initial?.code ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [contactPerson, setContactPerson] = useState(initial?.contactPerson ?? '')
  const [phone, setPhone] = useState(initial?.phone ?? '')
  const [email, setEmail] = useState(initial?.email ?? '')
  const [country, setCountry] = useState(initial?.country ?? '')
  const [billing, setBilling] = useState<AddressShape>(
    (initial?.billingAddress as AddressShape) ?? {},
  )
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [submitting, setSubmitting] = useState(false)

  const canSubmit = code.trim() && name.trim() && !submitting

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const payload = {
        code: code.trim(),
        name: name.trim(),
        contactPerson: contactPerson.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        country: country.trim() || null,
        billingAddress: stripEmpty(billing),
        notes: notes.trim() || null,
      }
      const r = isEdit
        ? await updateCustomer({ id: initial!.id, ...payload })
        : await createCustomer(payload)
      if (!r.ok) {
        toast.error(isEdit ? '更新失败' : '创建失败', {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      toast.success(isEdit ? `客户已更新：${r.customer.code}` : `客户已创建：${r.customer.code}`)
      onSaved()
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? `编辑客户 · ${initial!.code}` : '新建客户'}</DialogTitle>
          <DialogDescription>编码用于内部标识；账单地址会随订单一起作为冗余记录使用</DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="space-y-4">
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">客户编码 <span className="text-destructive">*</span></Label>
              <Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={64} placeholder="CUS-XXX" />
            </div>
            <div className="col-span-6 md:col-span-5 space-y-1.5">
              <Label className="text-xs">客户名 <span className="text-destructive">*</span></Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
            </div>
            <div className="col-span-6 md:col-span-2 space-y-1.5">
              <Label className="text-xs">国家</Label>
              <Input value={country} onChange={(e) => setCountry(e.target.value)} maxLength={100} placeholder="US/CN/JP" />
            </div>
            <div className="col-span-6 md:col-span-2 space-y-1.5">
              <Label className="text-xs">联系人</Label>
              <Input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} maxLength={100} />
            </div>
            <div className="col-span-6 md:col-span-6 space-y-1.5">
              <Label className="text-xs">电话</Label>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} />
            </div>
            <div className="col-span-6 md:col-span-6 space-y-1.5">
              <Label className="text-xs">邮箱</Label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-medium text-muted-foreground">账单地址</h4>
            <AddressFields value={billing} onChange={setBilling} showRecipient={false} />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">备注</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
          </div>
        </DialogScrollBody>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            {isEdit ? '保存修改' : '创建客户'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function stripEmpty(obj: AddressShape): AddressShape {
  const out: AddressShape = {}
  ;(Object.keys(obj) as Array<keyof AddressShape>).forEach((k) => {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
  })
  return out
}
