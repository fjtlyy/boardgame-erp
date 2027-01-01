'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  formatDeviationPct,
  validateActualUnitWeightG,
  weightDeviationPct,
} from '@/lib/product-inspection'
import {
  designateOrderProductPhoto,
  saveOrderProductInspection,
  uploadInspectionPhoto,
  type InspectionHistoryEntry,
  type InspectionRecord,
  type PhotoDesignation,
  type ProductSamplePhotoInfo,
} from '@/server/order-product-detail'

export type InspectionPhoto = {
  id: string
  fileName: string
  version: number
  isCurrent: boolean
  createdAt: string
  uploadedByName: string | null
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return ''
  return iso.slice(0, 16).replace('T', ' ')
}

/**
 * 商品明细每商品「验货录入」：录单套实测重量（显示与预估偏差，保存双存
 * 本订单验货记录 + 写穿商品库）、上传实际照片（sample_photo 版本链）、
 * 指定一张为样品照片（订单级 + 商品库级双存，旧照不删，取消回退自动选图）。
 */
export function InspectionEditor({
  orderId,
  productGroup,
  productLabel,
  estimatedG,
  inspection,
  history,
  photos,
  orderDesignation,
  productDesignation,
  migrated,
  terminalReason,
}: {
  orderId: string
  productGroup: string
  productLabel: string
  estimatedG: number | null
  inspection: InspectionRecord | null
  history: InspectionHistoryEntry[]
  photos: InspectionPhoto[]
  orderDesignation: PhotoDesignation | null
  productDesignation: ProductSamplePhotoInfo | null
  migrated: boolean
  /** 已合并/已取消时非空：按钮禁用并说明去保留单 */
  terminalReason: string | null
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [gramsText, setGramsText] = useState(
    inspection ? String(inspection.actualUnitWeightG) : '',
  )
  const [note, setNote] = useState(inspection?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [designatingId, setDesignatingId] = useState<string | null>(null)
  const [designateAfterUpload, setDesignateAfterUpload] = useState(true)
  const fileInputRef = useRef<HTMLInputElement>(null)

  if (!migrated) {
    return (
      <p className="text-xs text-amber-600 dark:text-amber-400">
        验货表未迁移（0077），部署迁移后可录实测重量与指定样品照片；当前预估照常显示。
      </p>
    )
  }
  if (terminalReason) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled>
          验货录入
        </Button>
        <span className="text-xs text-muted-foreground">{terminalReason}</span>
        {inspection && (
          <span className="text-xs text-muted-foreground">
            已录实测 {inspection.actualUnitWeightG.toLocaleString()} g/套（
            {inspection.inspectedByName ?? '未知'} · {fmtTime(inspection.inspectedAt)}）
          </span>
        )}
      </div>
    )
  }

  const grams = Number(gramsText)
  const liveDeviation =
    gramsText.trim() && Number.isFinite(grams) && grams > 0
      ? weightDeviationPct(grams, estimatedG)
      : null
  const designatedFileId = orderDesignation?.fileId ?? productDesignation?.fileId ?? null

  async function saveWeight() {
    const validated = validateActualUnitWeightG(grams)
    if (!validated.ok) {
      toast.error(validated.message)
      return
    }
    setSaving(true)
    try {
      const r = await saveOrderProductInspection({
        orderId,
        productGroup,
        actualUnitWeightG: validated.grams,
        note: note.trim() || null,
      })
      if (!r.ok) {
        toast.error(r.message)
        return
      }
      toast.success(
        `「${productLabel}」验货实测已保存：${r.actualUnitWeightG.toLocaleString()} g/套` +
          (r.deviationPct !== null ? `（${formatDeviationPct(r.deviationPct)}）` : '') +
          (r.productLibraryUpdated
            ? '；已写穿商品库，后续订单/装箱自动用实测'
            : '；无商品名，只存本订单，未写商品库'),
      )
      router.refresh()
    } finally {
      setSaving(false)
    }
  }

  async function onUpload(file: File) {
    setUploading(true)
    try {
      const form = new FormData()
      form.set('orderId', orderId)
      form.set('productGroup', productGroup)
      form.set('file', file)
      const r = await uploadInspectionPhoto(form)
      if (!r.ok) {
        toast.error(r.message)
        return
      }
      toast.success(
        r.duplicate
          ? `照片「${r.fileName}」与现有 v${r.version} 内容相同，未重复保存`
          : `验货实际照片「${r.fileName}」已保存（v${r.version}，旧照片保留）`,
      )
      if (designateAfterUpload) {
        const d = await designateOrderProductPhoto({ orderId, productGroup, fileId: r.fileId })
        if (!d.ok) {
          toast.error(`照片已保存，但指定样品照片失败：${d.message}；可在下方照片列表里再点「指定为样品照片」`)
        } else {
          toast.success(
            `已指定「${r.fileName}」为「${productLabel}」样品照片，合同导出优先用这张` +
              (d.productLibraryUpdated ? '（商品库已同步）' : '（无商品名，只存本订单指定）'),
          )
        }
      }
      router.refresh()
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function designate(fileId: string | null) {
    setDesignatingId(fileId ?? '__cancel__')
    try {
      const r = await designateOrderProductPhoto({
        orderId,
        productGroup,
        fileId,
        clearProductFileId: fileId === null ? designatedFileId : null,
      })
      if (!r.ok) {
        toast.error(r.message)
        return
      }
      toast.success(
        fileId === null
          ? `「${productLabel}」已取消指定样品照片，合同回退自动选图（打样照最新、盒子优先）；旧照片未删`
          : `已指定为「${productLabel}」样品照片，合同导出优先用这张` +
              (r.productLibraryUpdated ? '（商品库已同步，后续订单合同也用）' : '（无商品名，只存本订单指定）'),
      )
      router.refresh()
    } finally {
      setDesignatingId(null)
    }
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => setOpen(true)}
        >
          {inspection ? '验货录入（改实测/照片）' : '验货录入'}
        </Button>
        {designatedFileId && (
          <span className="text-xs text-muted-foreground">
            已指定样品照片
            {orderDesignation
              ? `（${orderDesignation.designatedByName ?? '未知'} · ${fmtTime(orderDesignation.designatedAt)}）`
              : productDesignation
                ? `（商品库，${productDesignation.setByName ?? '未知'} · ${fmtTime(productDesignation.setAt)}）`
                : ''}
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="w-full space-y-4 rounded-md border bg-muted/30 p-3">
      <div className="space-y-2">
        <p className="text-sm font-medium">验货录入 · {productLabel}</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor={`insp-g-${productGroup}`} className="text-xs">
              单套实测重量（克，称一套成品）
            </Label>
            <Input
              id={`insp-g-${productGroup}`}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.1"
              className="w-36"
              placeholder={estimatedG ? `预估约 ${estimatedG}` : '如 712'}
              value={gramsText}
              onChange={(e) => setGramsText(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`insp-note-${productGroup}`} className="text-xs">
              备注（可选）
            </Label>
            <Input
              id={`insp-note-${productGroup}`}
              className="w-48"
              placeholder="如 首批验货抽称 3 套取均值"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <Button type="button" size="sm" disabled={saving} onClick={saveWeight}>
            {saving ? '保存中…' : inspection ? '保存实测（改）' : '保存实测'}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {estimatedG !== null
            ? `单套预估约 ${estimatedG.toLocaleString()} g`
            : '暂无预估（缺规格），实测保存后直接作为单套重量'}
          {liveDeviation !== null && `；当前填写 ${formatDeviationPct(liveDeviation)}`}
          。保存后双存：本订单验货记录（可改、查历史）+ 写穿商品库，后续订单/装箱自动用实测并标来源；报关不自动引用，仍手工核对。
        </p>
        {inspection && (
          <p className="text-xs text-muted-foreground">
            当前实测 {inspection.actualUnitWeightG.toLocaleString()} g/套
            {inspection.deviationPct !== null &&
              `（${formatDeviationPct(inspection.deviationPct)}）`}
            ，{inspection.inspectedByName ?? '未知'} 于 {fmtTime(inspection.inspectedAt)} 录入
            {inspection.note ? `；备注：${inspection.note}` : ''}
          </p>
        )}
        {history.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs text-primary hover:underline">
              实测历史（{history.length} 次）
            </summary>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {history.map((h, i) => (
                <li key={`${h.createdAt}-${i}`}>
                  {fmtTime(h.createdAt)} · {h.recordedByName ?? '未知'} ·{' '}
                  {h.actualUnitWeightG.toLocaleString()} g/套
                  {h.deviationPct !== null && `（${formatDeviationPct(h.deviationPct)}）`}
                  {h.note ? ` · ${h.note}` : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div className="space-y-2 border-t border-dashed pt-3">
        <p className="text-sm font-medium">商品实际照片（指定样品照片，合同直接使用）</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onUpload(f)
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? '上传中…' : '上传实际照片'}
          </Button>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox
              checked={designateAfterUpload}
              onCheckedChange={(c) => setDesignateAfterUpload(c === true)}
            />
            上传后指定为样品照片
          </label>
          <span className="text-xs text-muted-foreground">
            只收 JPG/PNG/WebP/GIF/BMP，单张 ≤50MB；存打样稿件类别并进版本链，旧照片不删。
          </span>
        </div>

        {photos.length === 0 && !productDesignation ? (
          <p className="text-xs text-muted-foreground">
            暂无实际照片。上传后指定一张，子合同 Word/Excel 导出优先用指定照；未指定时按打样照最新、盒子优先自动选，绝不用印刷稿填充。
          </p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {photos.map((photo) => {
              const isOrderDesignated = orderDesignation?.fileId === photo.id
              const isProductDesignated = productDesignation?.fileId === photo.id
              const isDesignated = isOrderDesignated || isProductDesignated
              return (
                <div
                  key={photo.id}
                  className={`w-36 space-y-1 rounded-md border p-2 ${isDesignated ? 'border-primary' : ''}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- 订单文件同源预览，与文件面板一致 */}
                  <img
                    src={`/api/order-files/${photo.id}/download`}
                    alt={photo.fileName}
                    className="h-24 w-full rounded object-cover"
                    loading="lazy"
                  />
                  <p className="break-all text-[11px] leading-tight">
                    {photo.fileName} <span className="text-muted-foreground">v{photo.version}{photo.isCurrent ? '' : '（旧版）'}</span>
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {photo.uploadedByName ?? '未知'} · {fmtTime(photo.createdAt)}
                  </p>
                  {isOrderDesignated && (
                    <p className="text-[11px] font-medium text-primary">
                      本订单指定样品照片（{orderDesignation?.designatedByName ?? '未知'} ·{' '}
                      {fmtTime(orderDesignation?.designatedAt)}）
                    </p>
                  )}
                  {isProductDesignated && !isOrderDesignated && (
                    <p className="text-[11px] font-medium text-primary">
                      商品库指定样品照片（{productDesignation?.setByName ?? '未知'} ·{' '}
                      {fmtTime(productDesignation?.setAt)}）
                    </p>
                  )}
                  {isDesignated ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 w-full px-2 text-xs"
                      disabled={designatingId !== null}
                      onClick={() => void designate(null)}
                    >
                      {designatingId === '__cancel__' ? '取消中…' : '取消指定（回退自动选图）'}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 w-full px-2 text-xs"
                      disabled={designatingId !== null}
                      onClick={() => void designate(photo.id)}
                    >
                      {designatingId === photo.id ? '指定中…' : '指定为样品照片'}
                    </Button>
                  )}
                </div>
              )
            })}
            {productDesignation &&
              !photos.some((p) => p.id === productDesignation.fileId) && (
                <div className="w-36 space-y-1 rounded-md border border-primary p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- 商品库指定照同源预览 */}
                  <img
                    src={`/api/order-files/${productDesignation.fileId}/download`}
                    alt={productDesignation.fileName ?? '商品库指定样品照片'}
                    className="h-24 w-full rounded object-cover"
                    loading="lazy"
                  />
                  <p className="break-all text-[11px] leading-tight">
                    {productDesignation.fileName ?? '（文件名未知）'}
                  </p>
                  <p className="text-[11px] font-medium text-primary">
                    商品库指定样品照片
                    {productDesignation.sourceOrderCode
                      ? `（来自订单 ${productDesignation.sourceOrderCode}）`
                      : ''}
                    （{productDesignation.setByName ?? '未知'} · {fmtTime(productDesignation.setAt)}）
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 w-full px-2 text-xs"
                    disabled={designatingId !== null}
                    onClick={() => void designate(null)}
                  >
                    {designatingId === '__cancel__' ? '取消中…' : '取消指定（回退自动选图）'}
                  </Button>
                </div>
              )}
          </div>
        )}
      </div>

      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
        收起验货录入
      </Button>
    </div>
  )
}
