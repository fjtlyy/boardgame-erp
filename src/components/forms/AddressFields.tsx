'use client'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type AddressShape = {
  recipient?: string
  phone?: string
  country?: string
  state?: string
  city?: string
  line1?: string
  zip?: string
}

export function AddressFields({
  value,
  onChange,
  showRecipient = true,
}: {
  value: AddressShape
  onChange: (next: AddressShape) => void
  showRecipient?: boolean
}) {
  function set<K extends keyof AddressShape>(k: K, v: string) {
    onChange({ ...value, [k]: v })
  }
  return (
    <div className="grid grid-cols-12 gap-3">
      {showRecipient && (
        <>
          <div className="col-span-6 md:col-span-4 space-y-1.5">
            <Label className="text-xs">收件人</Label>
            <Input value={value.recipient ?? ''} onChange={(e) => set('recipient', e.target.value)} maxLength={200} />
          </div>
          <div className="col-span-6 md:col-span-4 space-y-1.5">
            <Label className="text-xs">电话</Label>
            <Input value={value.phone ?? ''} onChange={(e) => set('phone', e.target.value)} maxLength={50} />
          </div>
        </>
      )}
      <div className="col-span-6 md:col-span-2 space-y-1.5">
        <Label className="text-xs">国家</Label>
        <Input
          value={value.country ?? ''}
          onChange={(e) => set('country', e.target.value)}
          placeholder="US/CN/JP"
          maxLength={100}
        />
      </div>
      <div className="col-span-6 md:col-span-2 space-y-1.5">
        <Label className="text-xs">邮编</Label>
        <Input value={value.zip ?? ''} onChange={(e) => set('zip', e.target.value)} maxLength={50} />
      </div>
      <div className="col-span-6 md:col-span-3 space-y-1.5">
        <Label className="text-xs">省/州</Label>
        <Input value={value.state ?? ''} onChange={(e) => set('state', e.target.value)} maxLength={100} />
      </div>
      <div className="col-span-6 md:col-span-3 space-y-1.5">
        <Label className="text-xs">城市</Label>
        <Input value={value.city ?? ''} onChange={(e) => set('city', e.target.value)} maxLength={100} />
      </div>
      <div className="col-span-12 md:col-span-6 space-y-1.5">
        <Label className="text-xs">详细地址</Label>
        <Input value={value.line1 ?? ''} onChange={(e) => set('line1', e.target.value)} maxLength={300} />
      </div>
    </div>
  )
}
