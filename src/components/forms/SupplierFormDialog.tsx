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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { createSupplier, updateSupplier } from '@/server/suppliers'
import {
  SUPPLIER_CATEGORIES,
  SUPPLIER_CATEGORY_LABEL,
  type Supplier,
  type SupplierCategory,
} from '@/server/supplier-meta'

import { StarRating } from './StarRating'
import { TagInput } from './TagInput'

const CAPABILITY_SUGGESTIONS = [
  '卡牌印刷', '彩盒', '天地盖', '抽屉盒', '磁吸盒', '插盒',
  '烫金', '烫银', '局部UV', '光膜', '哑膜',
  '圆角', '压凹凸', '激光雕刻',
  '吸塑', 'EVA', 'PVC', 'PET', '海绵',
  '铁盒', '铝盒', '木盒',
  '塑封', '热缩', '组装', '打包',
]

export function SupplierFormDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial?: Supplier
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!initial
  const [code, setCode] = useState(initial?.code ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [category, setCategory] = useState<SupplierCategory>(initial?.category ?? 'printing')
  const [taxRegistrationNo, setTaxRegistrationNo] = useState(initial?.taxRegistrationNo ?? '')
  const [contactPerson, setContactPerson] = useState(initial?.contactPerson ?? '')
  const [phone, setPhone] = useState(initial?.phone ?? '')
  const [email, setEmail] = useState(initial?.email ?? '')
  const [country, setCountry] = useState(initial?.country ?? '')
  const [capabilities, setCapabilities] = useState<string[]>(initial?.capabilities ?? [])
  const [rating, setRating] = useState<number | null>(initial?.rating ?? null)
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
        category,
        taxRegistrationNo: taxRegistrationNo.trim() || null,
        contactPerson: contactPerson.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        country: country.trim() || null,
        capabilities: capabilities.length ? capabilities : null,
        rating: rating ?? null,
        notes: notes.trim() || null,
      }
      const r = isEdit
        ? await updateSupplier({ id: initial!.id, ...payload })
        : await createSupplier(payload)
      if (!r.ok) {
        toast.error(isEdit ? '更新失败' : '创建失败', {
          description: r.errors.slice(0, 3).map((e) => `· ${e.path.join('.')}: ${e.message}`).join('\n'),
        })
        return
      }
      toast.success(isEdit ? `供应商已更新：${r.supplier.code}` : `供应商已创建：${r.supplier.code}`)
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
          <DialogTitle>{isEdit ? `编辑供应商 · ${initial!.code}` : '新建供应商'}</DialogTitle>
          <DialogDescription>能力标签用于推荐拆单分配；评级影响默认排序</DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="space-y-4">
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">编码 <span className="text-destructive">*</span></Label>
              <Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={64} placeholder="SUP-XXX-XX" />
            </div>
            <div className="col-span-6 md:col-span-5 space-y-1.5">
              <Label className="text-xs">名称 <span className="text-destructive">*</span></Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
            </div>
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">类目 <span className="text-destructive">*</span></Label>
              <Select value={category} onValueChange={(v) => setCategory(v as SupplierCategory)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUPPLIER_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {SUPPLIER_CATEGORY_LABEL[c]}
                      <span className="text-xs text-muted-foreground ml-2">{c}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">联系人</Label>
              <Input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} maxLength={100} />
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">税务登记号（选填）</Label>
              <Input
                value={taxRegistrationNo}
                onChange={(e) => setTaxRegistrationNo(e.target.value)}
                maxLength={100}
                placeholder="纳税人识别号/税号"
              />
            </div>
            <div className="col-span-6 md:col-span-3 space-y-1.5">
              <Label className="text-xs">电话</Label>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} />
            </div>
            <div className="col-span-6 md:col-span-4 space-y-1.5">
              <Label className="text-xs">邮箱</Label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
            </div>
            <div className="col-span-6 md:col-span-2 space-y-1.5">
              <Label className="text-xs">国家</Label>
              <Input value={country} onChange={(e) => setCountry(e.target.value)} maxLength={100} placeholder="CN" />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">能力标签</Label>
              <TagInput
                value={capabilities}
                onChange={setCapabilities}
                placeholder="回车 / 逗号 添加；建议从下拉里选"
                suggestions={CAPABILITY_SUGGESTIONS}
              />
            </div>
            <div className="col-span-12 md:col-span-6 space-y-1.5">
              <Label className="text-xs">评级</Label>
              <div className="flex items-center gap-3 h-9">
                <StarRating value={rating} onChange={setRating} />
                <span className="text-xs text-muted-foreground">
                  {rating ? `${rating} 星` : '未评级（点击设置；再次点击同星可清除）'}
                </span>
              </div>
            </div>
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
            {isEdit ? '保存修改' : '创建供应商'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
