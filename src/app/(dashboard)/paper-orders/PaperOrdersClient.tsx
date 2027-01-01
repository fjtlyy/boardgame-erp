'use client'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { Search } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from 'sonner'

import type { Customer } from '@/server/customers'
import {
  listUnlinkedPaperSuggestions,
  type UnlinkedPaperSuggestion,
} from '@/server/paper-order-manual-link'
import { PaperOrderManualLinkDialog } from './PaperOrderManualLinkDialog'
import {
  previewBatchRegeneratePaperDrafts,
  regeneratePaperDraftBatch,
} from '@/server/paper-order-actions'
import type { PaperRegeneratePreview } from '@/server/paper-order-generation'
import { Checkbox } from '@/components/ui/checkbox'
import type { PaperOrder } from '@/server/paper-orders'
import { PAPER_ORDER_SOURCE_LABELS, PAPER_ORDER_STATUS_LABELS, showPaperStaleBadge } from '@/lib/paper-order-card-link'

export function PaperOrdersClient({
  orders,
  customers,
  isAdmin,
  unlinkedCount,
  initialUnlinked,
  initialQ,
  initialField,
  initialCustomerId,
  initialStatus,
  initialSource,
  initialShowAll,
}: {
  orders: PaperOrder[]
  customers: Customer[]
  isAdmin: boolean
  unlinkedCount: number
  initialUnlinked?: boolean
  initialQ?: string
  initialField?: 'code' | 'plate_name' | 'order_date'
  initialCustomerId?: string
  initialStatus?: string
  initialSource?: string
  initialShowAll?: boolean
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [pending, startTransition] = useTransition()
  const [q, setQ] = useState(initialQ ?? '')
  const [field, setField] = useState<'code' | 'plate_name' | 'order_date'>(
    initialField ?? 'code',
  )
  const [customerId, setCustomerId] = useState(initialCustomerId ?? 'all')
  const [status, setStatus] = useState(initialStatus ?? 'all')
  const [source, setSource] = useState(initialSource ?? 'all')
  const [showAll, setShowAll] = useState(initialShowAll ?? false)
  const [linkTarget, setLinkTarget] = useState<PaperOrder | null>(null)
  const [linkSuggestion, setLinkSuggestion] = useState<UnlinkedPaperSuggestion['suggestion']>(null)
  const [suggestionItems, setSuggestionItems] = useState<UnlinkedPaperSuggestion[] | null>(null)
  const [batchItems, setBatchItems] = useState<
    Array<{ paperOrderId: string; preview?: PaperRegeneratePreview; error?: string }> | null
  >(null)
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set())
  const [batchConfirmManual, setBatchConfirmManual] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState(false)

  const unmatchedCount = useMemo(
    () => orders.filter((o) => !o.customerId).length,
    [orders],
  )

  function applySearch() {
    const params = new URLSearchParams(searchParams.toString())
    if (q.trim()) {
      params.set('q', q.trim())
      params.set('field', field)
    } else {
      params.delete('q')
      params.delete('field')
    }
    if (customerId && customerId !== 'all') params.set('customerId', customerId)
    else params.delete('customerId')
    if (status !== 'all') params.set('status', status)
    else params.delete('status')
    if (source !== 'all') params.set('source', source)
    else params.delete('source')
    if (initialUnlinked) params.set('unlinked', '1')
    if (showAll) params.set('showAll', '1')
    else params.delete('showAll')
    startTransition(() => {
      router.push(`/paper-orders?${params.toString()}`)
    })
  }

  return (
    <Card>
      <CardHeader className="space-y-4">
        <CardTitle className="text-base">
          工单列表
          <span className="ml-2 text-sm font-normal text-muted-foreground">
            {orders.length} 条
            {unmatchedCount > 0 && (
              <Badge variant="outline" className="ml-2">
                {unmatchedCount} 未关联客户
              </Badge>
            )}
            {isAdmin && unlinkedCount > 0 && (
              <Button
                size="sm"
                variant={initialUnlinked ? 'default' : 'destructive'}
                className="ml-2 h-7"
                onClick={() => {
                  const params = new URLSearchParams(searchParams.toString())
                  if (initialUnlinked) params.delete('unlinked')
                  else params.set('unlinked', '1')
                  startTransition(() => router.push(`/paper-orders?${params.toString()}`))
                }}
              >
                {unlinkedCount} 张未关联订单{initialUnlinked ? '（查看全部）' : '，点此筛选'}
              </Button>
            )}
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                className="ml-2 h-7"
                disabled={pending || batchBusy}
                onClick={async () => {
                  setBatchBusy(true)
                  try {
                    const r = await previewBatchRegeneratePaperDrafts()
                    if (!r.ok) { toast.error(r.error); return }
                    setBatchItems(r.items)
                    setBatchSelected(new Set(
                      r.items
                        .filter((i) => i.preview?.diffs.some((d) => d.changed) && !i.preview.manualEdited)
                        .map((i) => i.paperOrderId),
                    ))
                    setBatchConfirmManual(new Set())
                  } finally { setBatchBusy(false) }
                }}
              >
                批量刷新草稿预览
              </Button>
            )}
            {isAdmin && unlinkedCount > 0 && (
              <Button
                size="sm"
                variant="outline"
                className="ml-2 h-7"
                disabled={pending}
                onClick={async () => {
                  const r = await listUnlinkedPaperSuggestions()
                  if (!r.ok) { toast.error(r.error); return }
                  setSuggestionItems(r.items)
                }}
              >
                批量关联建议
              </Button>
            )}
          </span>
        </CardTitle>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label className="text-xs">查询方式</Label>
            <Select value={field} onValueChange={(v) => setField(v as typeof field)}>
              <SelectTrigger className="w-32 h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="code">编号</SelectItem>
                <SelectItem value="plate_name">版号</SelectItem>
                <SelectItem value="order_date">制单日期</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 flex-1 min-w-[200px]">
            <Label className="text-xs">关键词</Label>
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && applySearch()}
                placeholder={field === 'order_date' ? 'YYYY-MM-DD' : '搜索…'}
                className="pl-7 h-8"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">客户</Label>
            <Select value={customerId} onValueChange={setCustomerId}>
              <SelectTrigger className="w-44 h-8">
                <SelectValue placeholder="全部客户" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部客户</SelectItem>
                {customers.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">状态</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-32 h-8"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                {Object.entries(PAPER_ORDER_STATUS_LABELS).map(([v, l]) => (
                  <SelectItem key={v} value={v}>{l}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">来源</Label>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="w-36 h-8"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部来源</SelectItem>
                {Object.entries(PAPER_ORDER_SOURCE_LABELS).map(([v, l]) => (
                  <SelectItem key={v} value={v}>{l}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-1.5 pb-1.5 text-sm text-muted-foreground">
            <Checkbox
              checked={showAll}
              onCheckedChange={(v) => setShowAll(v === true)}
            />
            显示全部（含已取消）
          </label>
          <Button size="sm" onClick={applySearch} disabled={pending}>
            查询
          </Button>
        </div>
      </CardHeader>
      {batchItems !== null && (
        <CardContent className="space-y-2 border-b pb-4">
          <p className="text-sm font-medium">
            草稿批量刷新预览（按新规则重算，先看差异再确认；手工草稿默认不选）
            <Button size="sm" variant="ghost" className="ml-2 h-7" onClick={() => setBatchItems(null)}>收起</Button>
            <Button
              size="sm"
              className="ml-2 h-7"
              disabled={batchBusy || batchSelected.size === 0}
              onClick={async () => {
                setBatchBusy(true)
                try {
                  const r = await regeneratePaperDraftBatch({
                    paperOrderIds: [...batchSelected],
                    confirmManualIds: [...batchConfirmManual],
                  })
                  if (!r.ok) { toast.error(r.error); return }
                  const failed = r.results.filter((x) => !x.ok)
                  toast.success(`批量刷新完成：成功 ${r.succeeded} 张，失败 ${r.failed} 张`)
                  failed.forEach((f) => toast.error(f.error ?? '刷新失败'))
                  setBatchItems(null)
                  router.refresh()
                } finally { setBatchBusy(false) }
              }}
            >
              整批确认刷新已选 {batchSelected.size} 张
            </Button>
          </p>
          {batchItems.length === 0 && (
            <p className="text-sm text-muted-foreground">没有已关联订单的草稿待确认工单</p>
          )}
          {batchItems.map((item) => {
            const diff = item.preview?.diffs[0]
            const paper = orders.find((o) => o.id === item.paperOrderId)
            return (
              <div key={item.paperOrderId} className="border rounded-md p-3 text-sm space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Checkbox
                    checked={batchSelected.has(item.paperOrderId)}
                    disabled={!item.preview || !diff?.changed}
                    onCheckedChange={(v) =>
                      setBatchSelected((prev) => {
                        const next = new Set(prev)
                        if (v === true) next.add(item.paperOrderId)
                        else next.delete(item.paperOrderId)
                        return next
                      })
                    }
                  />
                  <Link href={`/paper-orders/${item.paperOrderId}`} className="underline font-mono text-xs">
                    {diff?.code ?? paper?.code ?? item.paperOrderId}
                  </Link>
                  <span>{diff?.productName ?? paper?.productName ?? ''}</span>
                  {diff?.anomalyReasons.map((r) => (
                    <Badge key={r} variant="destructive">{r}</Badge>
                  ))}
                  {item.preview?.manualEdited && <Badge variant="outline">手工改过</Badge>}
                </div>
                {item.error && <p className="text-xs text-destructive">{item.error}</p>}
                {item.preview?.warnings.map((w) => (
                  <p key={w} className="text-xs text-amber-600">{w}</p>
                ))}
                {diff && (diff.changed ? (
                  <p className="text-xs text-muted-foreground">{diff.changes.join('；')}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">新旧无差异</p>
                ))}
                {item.preview?.manualEdited && diff?.changed && (
                  <label className="flex items-center gap-2 text-xs">
                    <Checkbox
                      checked={batchConfirmManual.has(item.paperOrderId)}
                      onCheckedChange={(v) =>
                        setBatchConfirmManual((prev) => {
                          const next = new Set(prev)
                          if (v === true) {
                            next.add(item.paperOrderId)
                            setBatchSelected((sel) => new Set(sel).add(item.paperOrderId))
                          } else next.delete(item.paperOrderId)
                          return next
                        })
                      }
                    />
                    确认覆盖这张手工草稿
                  </label>
                )}
              </div>
            )
          })}
        </CardContent>
      )}
      {suggestionItems !== null && (
        <CardContent className="space-y-2 border-b pb-4">
          <p className="text-sm font-medium">
            未关联工单关联建议（逐条人工确认，不会批量自动关联）
            <Button size="sm" variant="ghost" className="ml-2 h-7" onClick={() => setSuggestionItems(null)}>收起</Button>
          </p>
          {suggestionItems.length === 0 && <p className="text-sm text-muted-foreground">没有未关联工单</p>}
          {suggestionItems.map((item) => (
            <div key={item.paperOrderId} className="flex flex-wrap items-center gap-2 border rounded-md p-3 text-sm">
              <Link href={`/paper-orders/${item.paperOrderId}`} className="underline font-mono text-xs">{item.paperOrderCode}</Link>
              <span>{item.plateName ?? ''}</span>
              <span className="text-muted-foreground">{item.customerName ?? '未关联客户'}</span>
              {item.suggestion ? (
                <>
                  <span>建议：{item.suggestion.orderCode} · {item.suggestion.productName ?? ''}（{item.suggestion.reasons.join('、') || '弱匹配'}）</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const paper = orders.find((o) => o.id === item.paperOrderId)
                      if (paper) { setLinkTarget(paper); setLinkSuggestion(item.suggestion) }
                      else router.push(`/paper-orders/${item.paperOrderId}`)
                    }}
                  >
                    核对并关联
                  </Button>
                </>
              ) : (
                <span className="text-muted-foreground">暂无可信建议，打开工单手动搜索</span>
              )}
            </div>
          ))}
        </CardContent>
      )}
      <CardContent>
        {orders.length === 0 ? (
          <div className="border border-dashed rounded-md py-16 text-center text-sm text-muted-foreground">
            暂无工单。新建订单会自动为每个卡牌部件生成草稿；历史订单在订单详情点「生成订纸工单」补生成；也可以<Link href="/paper-orders/new" className="underline">手工新建</Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>编号</TableHead>
                  <TableHead>版号</TableHead>
                  <TableHead>状态/来源</TableHead>
                  <TableHead>关联订单/产品</TableHead>
                  <TableHead>客户</TableHead>
                  <TableHead>纸张</TableHead>
                  <TableHead>备纸尺寸</TableHead>
                  <TableHead>裁切尺寸</TableHead>
                  <TableHead>开数</TableHead>
                  <TableHead>印刷数量</TableHead>
                  <TableHead>生产放数</TableHead>
                  <TableHead>调机数量</TableHead>
                  <TableHead>订纸总数量</TableHead>
                  <TableHead>交货期</TableHead>
                  <TableHead>制单日期</TableHead>
                  <TableHead>表面处理</TableHead>
                  {isAdmin && <TableHead>操作</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((o) => (
                  <TableRow
                    key={o.id}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => router.push(`/paper-orders/${o.id}`)}
                  >
                    <TableCell className="font-mono text-xs">{o.code}</TableCell>
                    <TableCell className="max-w-[140px] truncate" title={o.plateName ?? ''}>
                      {o.plateName ?? '—'}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      <Badge variant="outline">{PAPER_ORDER_STATUS_LABELS[o.status]}</Badge>{' '}
                      <span className="text-muted-foreground">{PAPER_ORDER_SOURCE_LABELS[o.source]}</span>
                      {showPaperStaleBadge(o.status, o.isStale) && <Badge variant="destructive" className="ml-1">过期</Badge>}
                    </TableCell>
                    <TableCell className="text-xs">
                      {o.cardLinks.length > 0
                        ? o.cardLinks
                            .map((l) => `${l.orderCode}${l.productName ? ` · ${l.productName}` : ''}`)
                            .join('；')
                        : o.productName ?? '未关联'}
                      {o.cardLinks.length > 1 && (
                        <Badge variant="outline" className="ml-1">
                          共 {o.cardLinks.length} 张卡
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      {o.customerName ? (
                        o.customerName
                      ) : (
                        <span className="text-muted-foreground text-xs">未匹配</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {o.paperName}
                      {o.paperWeightGsm ? ` ${o.paperWeightGsm}g` : ''}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{o.sheetSize ?? '—'}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">{o.cutSize ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.imposition ?? '待确认'}</TableCell>
                    <TableCell className="text-xs">{o.goodSheets?.toLocaleString() ?? o.printQuantity ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.productionWasteSheets?.toLocaleString() ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.debugSheets?.toLocaleString() ?? '—'}</TableCell>
                    <TableCell className="text-xs">{(o.totalSheets ?? o.paperTotal)?.toLocaleString() ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.deliveryDate ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.orderDate ?? '—'}</TableCell>
                    <TableCell className="text-xs">{o.surfaceTreatment ?? '—'}</TableCell>
                    {isAdmin && (
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        {o.status !== 'cancelled' && (
                          <Button
                            size="sm"
                            variant={o.orderId ? 'ghost' : 'outline'}
                            className="h-7 whitespace-nowrap"
                            onClick={() => { setLinkTarget(o); setLinkSuggestion(null) }}
                          >
                            {o.orderId ? '追加关联' : '手动关联订单'}
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {linkTarget && (
        <PaperOrderManualLinkDialog
          paperOrder={linkTarget}
          open={Boolean(linkTarget)}
          initialSuggestion={linkSuggestion}
          onOpenChange={(open) => { if (!open) { setLinkTarget(null); setLinkSuggestion(null) } }}
        />
      )}
    </Card>
  )
}
