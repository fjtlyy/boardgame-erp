'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Download, Loader2, Printer, RefreshCw, Save } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  computePacking,
  computeTotals,
  missingFields,
  validateDocuments,
  validateTotals,
  type CustomsHeader,
  type CustomsLine,
} from '@/lib/customs-declaration'
import type { CustomsDeclarationView } from '@/server/customs-declarations'

import { ContractAttachments } from './ContractAttachments'

type Props = {
  shipmentId: string
  initialView: CustomsDeclarationView | null
  isAdmin: boolean
}

type HeaderField = {
  key: keyof CustomsHeader
  label: string
  span?: string
  type?: 'text' | 'date' | 'money' | 'checkbox'
  group: string
}

const HEADER_FIELDS: HeaderField[] = [
  // 编号与日期
  { key: 'contractNo', label: '合同协议号', group: '编号与日期' },
  { key: 'invoiceNo', label: '发票号（订单号-I-序）', group: '编号与日期' },
  { key: 'packingNo', label: '装箱单号（订单号-P-序）', group: '编号与日期' },
  { key: 'documentDate', label: '单证日期', type: 'date', group: '编号与日期' },
  { key: 'contractDate', label: '合同签订时间', type: 'date', group: '编号与日期' },
  { key: 'arrivalDate', label: '到达日期（不迟于）', type: 'date', group: '编号与日期' },
  // 卖方 / 代理 / 买方
  { key: 'sellerName', label: '卖方（生产销售单位）', group: '卖方 / 出口代理人 / 买方' },
  { key: 'sellerAddress', label: '卖方地址', span: 'md:col-span-2', group: '卖方 / 出口代理人 / 买方' },
  { key: 'sellerUscc', label: '卖方统一社会信用代码', group: '卖方 / 出口代理人 / 买方' },
  { key: 'sellerCustomsCode', label: '卖方海关编码', group: '卖方 / 出口代理人 / 买方' },
  { key: 'sellerPhone', label: '卖方电话', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentName', label: '出口代理人（境内发货人）', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentNameEn', label: '出口代理人英文名', span: 'md:col-span-2', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentAddress', label: '出口代理人地址', span: 'md:col-span-2', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentAddressEn', label: '出口代理人英文地址', span: 'md:col-span-2', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentUscc', label: '代理人统一社会信用代码', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentCustomsCode', label: '代理人海关编码', group: '卖方 / 出口代理人 / 买方' },
  { key: 'agentPhone', label: '代理人电话', group: '卖方 / 出口代理人 / 买方' },
  { key: 'overseasConsignee', label: '境外收货人（买方）', group: '卖方 / 出口代理人 / 买方' },
  { key: 'consigneeAddress', label: '收货人地址', span: 'md:col-span-2', group: '卖方 / 出口代理人 / 买方' },
  { key: 'buyerPhone', label: '买方电话', group: '卖方 / 出口代理人 / 买方' },
  // 运输与口岸
  { key: 'exitCustoms', label: '出境关别', group: '运输与口岸' },
  { key: 'departurePort', label: '离境口岸', group: '运输与口岸' },
  { key: 'transportMode', label: '运输方式', group: '运输与口岸' },
  { key: 'transportTool', label: '运输工具名称及航次号', group: '运输与口岸' },
  { key: 'billNo', label: '提运单号', group: '运输与口岸' },
  { key: 'licenseNo', label: '许可证号', group: '运输与口岸' },
  { key: 'tradeCountry', label: '贸易国（地区）', group: '运输与口岸' },
  { key: 'destinationCountry', label: '运抵国（地区）/ 目的地', group: '运输与口岸' },
  { key: 'destinationPort', label: '指运港', group: '运输与口岸' },
  // 贸易与费用
  { key: 'tradeMode', label: '贸易方式（监管方式）', group: '贸易、费用与包装' },
  { key: 'exemptionNature', label: '征免性质', group: '贸易、费用与包装' },
  { key: 'incoterm', label: '成交方式', group: '贸易、费用与包装' },
  { key: 'currency', label: '币制', group: '贸易、费用与包装' },
  { key: 'freightCents', label: '运费', type: 'money', group: '贸易、费用与包装' },
  { key: 'insuranceCents', label: '保费', type: 'money', group: '贸易、费用与包装' },
  { key: 'miscCents', label: '杂费', type: 'money', group: '贸易、费用与包装' },
  { key: 'paymentTerms', label: '结汇方式', group: '贸易、费用与包装' },
  { key: 'transportMethod', label: '运输方法（合同）', group: '贸易、费用与包装' },
  { key: 'packagingType', label: '运输包装种类', group: '贸易、费用与包装' },
  { key: 'otherPackaging', label: '其他包装种类', group: '贸易、费用与包装' },
  { key: 'marks', label: '标记唛码及备注', span: 'md:col-span-2', group: '贸易、费用与包装' },
  { key: 'attachedDocuments', label: '随附单证及编号', group: '贸易、费用与包装' },
  { key: 'customsContactName', label: '报关联系人', group: '贸易、费用与包装' },
  { key: 'customsContactPhone', label: '报关联系电话', group: '贸易、费用与包装' },
  { key: 'specialRelationship', label: '特殊关系确认', type: 'checkbox', group: '贸易、费用与包装' },
  { key: 'priceImpact', label: '价格影响确认', type: 'checkbox', group: '贸易、费用与包装' },
  { key: 'royaltyPayment', label: '支付特许权使用费确认', type: 'checkbox', group: '贸易、费用与包装' },
  { key: 'remark', label: '备注', span: 'md:col-span-2', group: '贸易、费用与包装' },
]

const DOC_LINKS: Array<{ doc: string; label: string }> = [
  { doc: 'customs', label: '出口报关单' },
  { doc: 'invoice', label: 'INVOICE' },
  { doc: 'contract', label: 'CONTRACT' },
  { doc: 'entrustment', label: '代理报关委托书' },
  { doc: 'packing', label: 'PACKING LIST' },
  { doc: 'agency', label: '代理出口委托书' },
]

function numInput(
  value: number | null,
  onChange: (v: number | null) => void,
  opts?: { step?: string; disabled?: boolean; placeholder?: string },
) {
  return (
    <Input
      type="number"
      step={opts?.step ?? 'any'}
      value={value ?? ''}
      placeholder={opts?.placeholder}
      disabled={opts?.disabled}
      onChange={(e) => {
        const raw = e.target.value
        onChange(raw === '' ? null : Number(raw))
      }}
      className="h-8 text-right"
    />
  )
}

export function CustomsEditor({ shipmentId, initialView, isAdmin }: Props) {
  const router = useRouter()
  const [view, setView] = useState<CustomsDeclarationView | null>(initialView)
  const [header, setHeader] = useState<CustomsHeader | null>(initialView?.header ?? null)
  const [lines, setLines] = useState<CustomsLine[]>(initialView?.lines ?? [])
  const [saveAsDefault, setSaveAsDefault] = useState(false)
  const [busy, setBusy] = useState(false)

  const totals = useMemo(() => computeTotals(lines), [lines])
  const missing = useMemo(
    () => (header ? missingFields(header, lines) : []),
    [header, lines],
  )
  const warnings = useMemo(
    () =>
      header
        ? [...validateTotals(lines, totals), ...validateDocuments(header, lines)]
        : [],
    [header, lines, totals],
  )

  function applyView(next: CustomsDeclarationView) {
    setView(next)
    setHeader(next.header)
    setLines(next.lines)
  }

  async function generate(regenerate: boolean) {
    if (
      regenerate &&
      !window.confirm('重新生成会覆盖当前草稿的人工修正，确定继续？')
    ) {
      return
    }
    setBusy(true)
    try {
      const res = await fetch(
        `/api/shipments/${shipmentId}/customs/generate${regenerate ? '?regenerate=1' : ''}`,
        { method: 'POST' },
      )
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        toast.error(data?.error ?? '生成失败')
        return
      }
      applyView(data.view)
      toast.success(regenerate ? '已重新生成六单证数据' : '六单证数据已生成')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!header) return
    setBusy(true)
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/customs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ header, lines, saveAsDefault }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        toast.error(data?.error ?? '保存失败')
        return
      }
      if (data.view) applyView(data.view)
      toast.success('单证数据已保存，箱规已记入档案')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  function patchLine(index: number, patch: Partial<CustomsLine>, recalcPacking = false) {
    setLines((prev) =>
      prev.map((l, i) => {
        if (i !== index) return l
        const next = { ...l, ...patch }
        if (recalcPacking) {
          const packing = computePacking({
            quantity: next.quantity,
            setsPerCarton: next.setsPerCarton,
            cartonGrossKg: next.cartonGrossKg,
            cartonNetKg: next.cartonNetKg,
            cartonLengthCm: next.cartonLengthCm,
            cartonWidthCm: next.cartonWidthCm,
            cartonHeightCm: next.cartonHeightCm,
          })
          Object.assign(next, packing)
        }
        // 单价与总价联动：改总价自动算单价，改单价自动算总价
        if (patch.totalAmountCents !== undefined && next.quantity > 0) {
          next.unitPrice =
            next.totalAmountCents === null
              ? null
              : Math.round((next.totalAmountCents / 100 / next.quantity) * 10000) / 10000
        }
        // 卡牌数量联动：改套数或每套张数自动重算总张数；手动改总张数以手动为准
        if (
          (patch.quantity !== undefined || patch.cardsPerSet !== undefined) &&
          patch.cardTotal === undefined
        ) {
          next.cardTotal =
            next.cardsPerSet === null ? null : next.quantity * next.cardsPerSet
        }
        if (patch.unitPrice !== undefined) {
          next.totalAmountCents =
            next.unitPrice === null
              ? null
              : Math.round(next.unitPrice * next.quantity * 100)
        }
        return next
      }),
    )
  }

  if (!view || !header) {
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-4">
          <p className="text-sm text-muted-foreground">
            本批次尚未生成出口单证。生成时将自动汇总本批商品数量、按订单金额比例分摊金额，
            带入箱规档案计算箱数、毛重、净重与体积，一套数据生成报关单、INVOICE、CONTRACT、
            代理报关委托书、PACKING LIST、代理出口委托书六份单证；缺失项会列入待补清单。
          </p>
          {isAdmin ? (
            <Button onClick={() => generate(false)} disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              生成六单证数据
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">生成单证需要管理员权限。</p>
          )}
        </CardContent>
      </Card>
    )
  }

  const money = (cents: number | null) =>
    cents === null ? '待补' : (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={header.status === 'confirmed' ? 'default' : 'secondary'}>
          {header.status === 'confirmed' ? '已确认' : '草稿'}
        </Badge>
        <span className="text-sm text-muted-foreground">
          {view.meta.shipmentCode} · 订单 {view.meta.orderCode} · {view.meta.customerName}
          {view.meta.shipDate ? ` · 发货日 ${view.meta.shipDate}` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {isAdmin && (
            <>
              <Button variant="outline" size="sm" onClick={() => generate(true)} disabled={busy}>
                <RefreshCw className="size-4" /> 重新生成
              </Button>
              <Button size="sm" onClick={save} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存单证数据
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={`/api/shipments/${shipmentId}/customs/export`}>
                  <Download className="size-4" /> 导出 Excel
                </a>
              </Button>
            </>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/shipments/${shipmentId}/customs/print?doc=all`}>
              <Printer className="size-4" /> 一键打印全部六份
            </Link>
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">六份单证预览（同一套批次数据）</CardTitle>
          <CardDescription>
            数量、金额、毛净重、件数、体积在各单证间一致；打印页可另存为 PDF。编辑后请先保存再打印。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {DOC_LINKS.map((d) => (
            <Button key={d.doc} variant="outline" size="sm" asChild>
              <Link href={`/shipments/${shipmentId}/customs/print?doc=${d.doc}`}>{d.label}</Link>
            </Button>
          ))}
        </CardContent>
      </Card>

      <ContractAttachments shipmentId={shipmentId} isAdmin={isAdmin} />

      {(missing.length > 0 || warnings.length > 0) && (
        <Card className="border-amber-300">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">待补与警告</CardTitle>
          </CardHeader>
          <CardContent className="text-sm space-y-2">
            {missing.length > 0 && (
              <p>
                <strong>待补清单（{missing.length}）：</strong>
                {missing.join('；')}
              </p>
            )}
            {warnings.map((w, i) => (
              <p key={i} className="text-amber-700 dark:text-amber-400">⚠ {w}</p>
            ))}
            <p className="text-muted-foreground">
              HS 编码为系统建议或箱规档案值，申报前请以报关行确认为准。
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">单证单头（六份共用）</CardTitle>
          <CardDescription>{header.amountBasis ?? '金额口径未标注'}</CardDescription>
        </CardHeader>
        <CardContent>
          {Array.from(new Set(HEADER_FIELDS.map((f) => f.group))).map((group) => (
            <div key={group} className="mb-5">
              <h3 className="mb-2 text-sm font-medium">{group}</h3>
              <div className="grid gap-4 md:grid-cols-3">
                {HEADER_FIELDS.filter((f) => f.group === group).map((f) => (
                  <div key={f.key} className={`space-y-1.5 ${f.span ?? ''}`}>
                    <Label className="text-xs">
                      {f.label}
                      {f.type === 'money' ? `（${header.currency}）` : ''}
                    </Label>
                    {f.type === 'checkbox' ? (
                      <label className="flex h-9 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={Boolean(header[f.key])}
                          disabled={!isAdmin}
                          onChange={(e) =>
                            setHeader({ ...header, [f.key]: e.target.checked })
                          }
                        />
                        {header[f.key] ? '是' : '否'}
                      </label>
                    ) : f.type === 'money' ? (
                      numInput(
                        (header[f.key] as number | null) === null
                          ? null
                          : (header[f.key] as number) / 100,
                        (v) =>
                          setHeader({
                            ...header,
                            [f.key]: v === null ? null : Math.round(v * 100),
                          }),
                        { disabled: !isAdmin, step: '0.01' },
                      )
                    ) : (
                      <Input
                        type={f.type === 'date' ? 'date' : 'text'}
                        value={(header[f.key] as string | null) ?? ''}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setHeader({ ...header, [f.key]: e.target.value || null })
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label className="text-xs">状态</Label>
              <select
                className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm"
                value={header.status}
                disabled={!isAdmin}
                onChange={(e) =>
                  setHeader({ ...header, status: e.target.value as 'draft' | 'confirmed' })
                }
              >
                <option value="draft">草稿</option>
                <option value="confirmed">已确认</option>
              </select>
            </div>
          </div>
          {isAdmin && (
            <label className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={saveAsDefault}
                onChange={(e) => setSaveAsDefault(e.target.checked)}
              />
              保存时把卖方/出口代理人、贸易方式、成交方式、包装、结汇方式等记为出口单证设置，后续批次自动带入
            </label>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">商品明细与箱规</CardTitle>
          <CardDescription>
            数量与金额自动汇总/分摊，可手动覆盖；填每箱套数、单箱毛净重与箱尺寸后自动算箱数、尾箱、总毛净重与体积，保存后记入箱规档案。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {lines.map((l, i) => (
            <div key={i} className="rounded-md border p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{i + 1}. {l.itemName}</strong>
                <Badge variant="outline">{l.quantity} {l.unit}</Badge>
                {l.cartonCount !== null && (
                  <Badge variant="secondary">
                    {l.cartonCount} 箱{l.tailQuantity ? `（尾箱 ${l.tailQuantity} ${l.unit}）` : ''}
                  </Badge>
                )}
                <span className="text-xs text-muted-foreground">{l.source}</span>
              </div>
              <div className="grid gap-3 md:grid-cols-4">
                <div className="space-y-1">
                  <Label className="text-xs">商品编码（HS）</Label>
                  <Input
                    value={l.hsCode ?? ''}
                    disabled={!isAdmin}
                    onChange={(e) => patchLine(i, { hsCode: e.target.value || null })}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs">规格型号</Label>
                  <Input
                    value={l.spec ?? ''}
                    disabled={!isAdmin}
                    onChange={(e) => patchLine(i, { spec: e.target.value || null })}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">原产国（地区）/ 征免</Label>
                  <div className="flex gap-2">
                    <Input
                      value={l.originCountry ?? ''}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { originCountry: e.target.value || null })}
                      className="h-8"
                    />
                    <Input
                      value={l.exemption ?? ''}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { exemption: e.target.value || null })}
                      className="h-8"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">英文品名</Label>
                  <Input
                    value={l.englishName ?? ''}
                    disabled={!isAdmin}
                    onChange={(e) => patchLine(i, { englishName: e.target.value || null })}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">品牌</Label>
                  <Input
                    value={l.brand ?? ''}
                    disabled={!isAdmin}
                    onChange={(e) => patchLine(i, { brand: e.target.value || null })}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs">申报要素</Label>
                  <Input
                    value={l.declarationElements ?? ''}
                    disabled={!isAdmin}
                    onChange={(e) => patchLine(i, { declarationElements: e.target.value || null })}
                    className="h-8"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">法定数量 / 单位</Label>
                  <div className="flex gap-2">
                    {numInput(l.legalQuantity, (v) => patchLine(i, { legalQuantity: v }), { disabled: !isAdmin })}
                    <Input
                      value={l.legalUnit ?? ''}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { legalUnit: e.target.value || null })}
                      className="h-8 w-16"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">最终目的国 / 境内货源地</Label>
                  <div className="flex gap-2">
                    <Input
                      value={l.finalDestination ?? ''}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { finalDestination: e.target.value || null })}
                      className="h-8"
                    />
                    <Input
                      value={l.domesticSourcePlace ?? ''}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { domesticSourcePlace: e.target.value || null })}
                      className="h-8"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">数量 / 单位</Label>
                  <div className="flex gap-2">
                    {numInput(l.quantity, (v) => v !== null && patchLine(i, { quantity: v }, true), { disabled: !isAdmin })}
                    <Input
                      value={l.unit}
                      disabled={!isAdmin}
                      onChange={(e) => patchLine(i, { unit: e.target.value })}
                      className="h-8 w-16"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">卡牌数量（张/套）</Label>
                  {numInput(l.cardsPerSet, (v) => patchLine(i, { cardsPerSet: v }), { disabled: !isAdmin, step: '1' })}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">卡牌总数量（张）</Label>
                  {numInput(l.cardTotal, (v) => patchLine(i, { cardTotal: v }), { disabled: !isAdmin, step: '1' })}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">单价（{header.currency}）</Label>
                  {numInput(l.unitPrice, (v) => patchLine(i, { unitPrice: v }), { disabled: !isAdmin, step: '0.0001' })}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">总价（{header.currency}）</Label>
                  {numInput(
                    l.totalAmountCents === null ? null : l.totalAmountCents / 100,
                    (v) => patchLine(i, { totalAmountCents: v === null ? null : Math.round(v * 100) }),
                    { disabled: !isAdmin, step: '0.01' },
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">每箱套数</Label>
                  {numInput(l.setsPerCarton, (v) => patchLine(i, { setsPerCarton: v === null ? null : Math.round(v) }, true), { disabled: !isAdmin, step: '1' })}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">单箱毛重 / 净重（kg）</Label>
                  <div className="flex gap-2">
                    {numInput(l.cartonGrossKg, (v) => patchLine(i, { cartonGrossKg: v }, true), { disabled: !isAdmin, step: '0.001', placeholder: '毛重' })}
                    {numInput(l.cartonNetKg, (v) => patchLine(i, { cartonNetKg: v }, true), { disabled: !isAdmin, step: '0.001', placeholder: '净重' })}
                  </div>
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs">箱尺寸 长×宽×高（cm）</Label>
                  <div className="flex gap-2">
                    {numInput(l.cartonLengthCm, (v) => patchLine(i, { cartonLengthCm: v }, true), { disabled: !isAdmin, placeholder: '长' })}
                    {numInput(l.cartonWidthCm, (v) => patchLine(i, { cartonWidthCm: v }, true), { disabled: !isAdmin, placeholder: '宽' })}
                    {numInput(l.cartonHeightCm, (v) => patchLine(i, { cartonHeightCm: v }, true), { disabled: !isAdmin, placeholder: '高' })}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">箱数 / 尾箱数量（可覆盖）</Label>
                  <div className="flex gap-2">
                    {numInput(l.cartonCount, (v) => patchLine(i, { cartonCount: v === null ? null : Math.round(v) }), { disabled: !isAdmin, step: '1' })}
                    {numInput(l.tailQuantity, (v) => patchLine(i, { tailQuantity: v === null ? null : Math.round(v) }), { disabled: !isAdmin, step: '1' })}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">总毛重 / 总净重（kg，可覆盖）</Label>
                  <div className="flex gap-2">
                    {numInput(l.totalGrossKg, (v) => patchLine(i, { totalGrossKg: v }), { disabled: !isAdmin, step: '0.001' })}
                    {numInput(l.totalNetKg, (v) => patchLine(i, { totalNetKg: v }), { disabled: !isAdmin, step: '0.001' })}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">总体积（CBM，可覆盖）</Label>
                  {numInput(l.totalVolumeCbm, (v) => patchLine(i, { totalVolumeCbm: v }), { disabled: !isAdmin, step: '0.0001' })}
                </div>
              </div>
            </div>
          ))}

          <div className="grid gap-3 rounded-md bg-muted/50 p-4 text-sm md:grid-cols-5">
            <div>总价：<strong>{money(totals.totalAmountCents)} {header.currency}</strong></div>
            <div>件数（箱）：<strong>{totals.totalCartons ?? '待补'}</strong></div>
            <div>毛重：<strong>{totals.totalGrossKg ?? '待补'} kg</strong></div>
            <div>净重：<strong>{totals.totalNetKg ?? '待补'} kg</strong></div>
            <div>体积：<strong>{totals.totalVolumeCbm ?? '待补'} CBM</strong></div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
