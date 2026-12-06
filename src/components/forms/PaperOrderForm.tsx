'use client'

import { useCallback, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { Customer } from '@/server/customers'
import { resolveCustomerByPlateName, type PaperOrder, type PaperType } from '@/server/paper-orders'

const SURFACE_OPTIONS = [
  '扑克牌油',
  '卡牌亮油',
  '普通亮油',
  '普通哑油',
  '亮膜',
  '哑膜',
  '防刮膜',
]

export type PaperOrderFormValues = {
  plateName: string
  customerId: string
  frontPlates: string
  backPlates: string
  paperName: string
  paperWeightGsm: string
  sheetSize: string
  cutSize: string
  imposition: string
  printQuantity: string
  wasteQuantity: string
  colorCount: string
  deliveryDate: string
  surfaceTreatment: string
  referenceSample: string
  orderDate: string
  paperTotal: string
  thicknessNote: string
}

function orderToFormValues(o: PaperOrder): PaperOrderFormValues {
  return {
    plateName: o.plateName ?? '',
    customerId: o.customerId ?? '',
    frontPlates: o.frontPlates != null ? String(o.frontPlates) : '',
    backPlates: o.backPlates != null ? String(o.backPlates) : '',
    paperName: o.paperName ?? '铜版纸',
    paperWeightGsm: o.paperWeightGsm != null ? String(o.paperWeightGsm) : '',
    sheetSize: o.sheetSize ?? '',
    cutSize: o.cutSize ?? '',
    imposition: o.imposition != null ? String(o.imposition) : '',
    printQuantity: o.printQuantity ?? '',
    wasteQuantity: o.wasteQuantity ?? '',
    colorCount: o.colorCount != null ? String(o.colorCount) : '',
    deliveryDate: o.deliveryDate ?? '',
    surfaceTreatment: o.surfaceTreatment ?? '扑克牌油',
    referenceSample: o.referenceSample ?? '',
    orderDate: o.orderDate ?? new Date().toISOString().slice(0, 10),
    paperTotal: o.paperTotal != null ? String(o.paperTotal) : '',
    thicknessNote: o.thicknessNote ?? '',
  }
}

const createDefaults = (): PaperOrderFormValues => ({
  plateName: '',
  customerId: '',
  frontPlates: '2',
  backPlates: '1',
  paperName: '铜版纸',
  paperWeightGsm: '300',
  sheetSize: '',
  cutSize: '',
  imposition: '1',
  printQuantity: '',
  wasteQuantity: '',
  colorCount: '4',
  deliveryDate: '',
  surfaceTreatment: '扑克牌油',
  referenceSample: '',
  orderDate: new Date().toISOString().slice(0, 10),
  paperTotal: '',
  thicknessNote: '',
})

export function formValuesToInput(v: PaperOrderFormValues) {
  return {
    plateName: v.plateName,
    customerId: v.customerId,
    frontPlates: v.frontPlates ? Number(v.frontPlates) : null,
    backPlates: v.backPlates ? Number(v.backPlates) : null,
    paperName: v.paperName,
    paperWeightGsm: v.paperWeightGsm ? Number(v.paperWeightGsm) : null,
    sheetSize: v.sheetSize || null,
    cutSize: v.cutSize || null,
    imposition: v.imposition ? Number(v.imposition) : null,
    printQuantity: v.printQuantity || null,
    wasteQuantity: v.wasteQuantity || null,
    colorCount: v.colorCount ? Number(v.colorCount) : null,
    deliveryDate: v.deliveryDate || null,
    surfaceTreatment: v.surfaceTreatment || null,
    referenceSample: v.referenceSample || null,
    orderDate: v.orderDate || null,
    paperTotal: v.paperTotal ? Number(v.paperTotal) : null,
    thicknessNote: v.thicknessNote || null,
  }
}

export function PaperOrderForm({
  mode,
  code,
  initialOrder,
  customers,
  paperTypes,
  saving,
  onSubmit,
  onCancel,
}: {
  mode: 'create' | 'edit'
  code?: string
  initialOrder?: PaperOrder
  customers: Customer[]
  paperTypes: PaperType[]
  saving: boolean
  onSubmit: (values: PaperOrderFormValues) => void | Promise<void>
  onCancel: () => void
}) {
  const [values, setValues] = useState<PaperOrderFormValues>(() =>
    initialOrder ? orderToFormValues(initialOrder) : createDefaults(),
  )

  const paperNames = [...new Set(paperTypes.map((p) => p.name))]
  if (!paperNames.includes(values.paperName) && values.paperName) {
    paperNames.unshift(values.paperName)
  }

  const set = (key: keyof PaperOrderFormValues, val: string) =>
    setValues((prev) => ({ ...prev, [key]: val }))

  const onPlateBlur = useCallback(async () => {
    if (!values.plateName.trim()) return
    if (mode === 'create' && values.customerId) return
    const resolved = await resolveCustomerByPlateName(values.plateName)
    if (resolved.customerId && resolved.customerId !== values.customerId) {
      if (mode === 'edit' && values.customerId) {
        toast.info(`版号可匹配客户：${resolved.customerName}`, {
          description: '如需更换请手动选择客户',
        })
        return
      }
      setValues((prev) => ({ ...prev, customerId: resolved.customerId! }))
      toast.info(`已按版号匹配客户：${resolved.customerName}`)
    }
  }, [values.plateName, values.customerId, mode])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!values.customerId) {
      toast.error('请选择客户')
      return
    }
    await onSubmit(values)
  }

  return (
    <form onSubmit={handleSubmit}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">工单信息</CardTitle>
          {mode === 'edit' && code && (
            <p className="text-sm text-muted-foreground font-mono">编号：{code}</p>
          )}
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="plateName">版号 (CTP名称) *</Label>
            <Input
              id="plateName"
              required
              value={values.plateName}
              onChange={(e) => set('plateName', e.target.value)}
              onBlur={onPlateBlur}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>客户 *</Label>
            <Select value={values.customerId} onValueChange={(v) => set('customerId', v)}>
              <SelectTrigger>
                <SelectValue placeholder="选择客户" />
              </SelectTrigger>
              <SelectContent>
                {customers.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="frontPlates">正面印版数量</Label>
            <Input
              id="frontPlates"
              type="number"
              min={0}
              value={values.frontPlates}
              onChange={(e) => set('frontPlates', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="backPlates">背面印版数量</Label>
            <Input
              id="backPlates"
              type="number"
              min={0}
              value={values.backPlates}
              onChange={(e) => set('backPlates', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="paperName">纸张名称 *</Label>
            <Select value={values.paperName} onValueChange={(v) => set('paperName', v)}>
              <SelectTrigger id="paperName">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {paperNames.map((n) => (
                  <SelectItem key={n} value={n}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="paperWeightGsm">纸张克重</Label>
            <Input
              id="paperWeightGsm"
              value={values.paperWeightGsm}
              onChange={(e) => set('paperWeightGsm', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="sheetSize">备纸尺寸</Label>
            <Input
              id="sheetSize"
              placeholder="680×737"
              value={values.sheetSize}
              onChange={(e) => set('sheetSize', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cutSize">裁切尺寸</Label>
            <Input
              id="cutSize"
              placeholder="680×737"
              value={values.cutSize}
              onChange={(e) => set('cutSize', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="imposition">开数</Label>
            <Input
              id="imposition"
              type="number"
              min={1}
              value={values.imposition}
              onChange={(e) => set('imposition', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="printQuantity">印刷数量</Label>
            <Input
              id="printQuantity"
              placeholder="4230*2"
              value={values.printQuantity}
              onChange={(e) => set('printQuantity', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wasteQuantity">损耗</Label>
            <Input
              id="wasteQuantity"
              placeholder="550"
              value={values.wasteQuantity}
              onChange={(e) => set('wasteQuantity', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="colorCount">色数</Label>
            <Input
              id="colorCount"
              type="number"
              min={0}
              value={values.colorCount}
              onChange={(e) => set('colorCount', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="deliveryDate">交货期</Label>
            <Input
              id="deliveryDate"
              type="date"
              value={values.deliveryDate}
              onChange={(e) => set('deliveryDate', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="surfaceTreatment">表面处理</Label>
            <Select
              value={values.surfaceTreatment}
              onValueChange={(v) => set('surfaceTreatment', v)}
            >
              <SelectTrigger id="surfaceTreatment">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SURFACE_OPTIONS.map((o) => (
                  <SelectItem key={o} value={o}>
                    {o}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="referenceSample">参照样</Label>
            <Input
              id="referenceSample"
              value={values.referenceSample}
              onChange={(e) => set('referenceSample', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="orderDate">制单日期</Label>
            <Input
              id="orderDate"
              type="date"
              value={values.orderDate}
              onChange={(e) => set('orderDate', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="paperTotal">纸张总数</Label>
            <Input
              id="paperTotal"
              type="number"
              min={0}
              value={values.paperTotal}
              onChange={(e) => set('paperTotal', e.target.value)}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="thicknessNote">厚度</Label>
            <Input
              id="thicknessNote"
              placeholder="31丝 酋长"
              value={values.thicknessNote}
              onChange={(e) => set('thicknessNote', e.target.value)}
            />
          </div>
          <div className="sm:col-span-2 flex gap-2 pt-2">
            <Button type="submit" disabled={saving}>
              {saving ? '保存中…' : mode === 'create' ? '提交工单' : '保存修改'}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel}>
              取消
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  )
}
