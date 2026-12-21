'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { mergeDiffChecklist, SOURCE_LABELS, type AnnotationRect, type FileAnnotation } from '@/lib/file-annotations'
import {
  COMPARE_DEFAULT_VIEW,
  panCompareBy,
  pinchCompare,
  screenToContent,
  zoomCompareAt,
  type CompareView,
} from '@/lib/compare-zoom'
import { containPageBox, paneToPagePoint, resolvePanePage } from '@/lib/compare-sharp'
import { PdfSharpPage, type SharpPageMeta } from './PdfSharpPage'
import type { OrderFileRow } from '@/server/order-files'

type Data = { version: number; previous: { id: string; version: number } | null; annotations: FileAnnotation[] }
// move=拖动平移/滚轮双指缩放（左右同步）；annotate=框选批注；pdf=放行内嵌查看器翻页（重置缩放，批注框隐藏对齐）
type InteractMode = 'move' | 'annotate' | 'pdf'

export function VersionAnnotationDialog({ file, isAdmin, previousVersion, label }: { file: OrderFileRow; isAdmin: boolean; previousVersion?: number | null; label?: string }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Data | null>(null)
  const [mode, setMode] = useState<'side' | 'overlay'>('side')
  const [opacity, setOpacity] = useState(0.5)
  const [interact, setInteract] = useState<InteractMode>('move')
  const [view, setView] = useState<CompareView>(COMPARE_DEFAULT_VIEW)
  const [draft, setDraft] = useState<AnnotationRect | null>(null)
  const [page, setPage] = useState(1)
  const [body, setBody] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [layersOff, setLayersOff] = useState<Set<string>>(new Set())
  const [metaPrev, setMetaPrev] = useState<SharpPageMeta | null>(null)
  const [metaCurr, setMetaCurr] = useState<SharpPageMeta | null>(null)
  const sameMeta = (a: SharpPageMeta | null, b: SharpPageMeta) =>
    !!a && a.status === b.status && a.numPages === b.numPages && a.aspect === b.aspect
    && a.actualPage === b.actualPage && a.capped === b.capped
  const onMetaPrev = useCallback((m: SharpPageMeta) => setMetaPrev((prev) => (sameMeta(prev, m) ? prev : m)), [])
  const onMetaCurr = useCallback((m: SharpPageMeta) => setMetaCurr((prev) => (sameMeta(prev, m) ? prev : m)), [])

  const load = useCallback(async () => {
    const r = await fetch(`/api/order-files/${file.id}/annotations`)
    const d = await r.json().catch(() => null)
    if (r.ok && d?.ok) setData(d)
    else toast.error(d?.error ?? '批注加载失败')
  }, [file.id])

  const checklist = mergeDiffChecklist(file.diffSummary, data?.annotations ?? [], file.version)
  const layers = (file.diffSummary ?? []).filter((d) => d.kind === 'layers')
  // 批注框只显示当前页的（坐标为页面坐标 0~1）；清单仍列全部，点击跳页
  const rects = checklist.filter((i) => i.rect && i.page === page)
  const totalPages = Math.max(metaCurr?.numPages ?? 0, metaPrev?.numPages ?? 0) || null
  const prevClamped = data?.previous ? resolvePanePage(page, metaPrev?.numPages).clamped : false
  const currClamped = resolvePanePage(page, metaCurr?.numPages).clamped
  const sharpFallback = interact !== 'pdf'
    && (metaCurr?.status === 'fallback' || (!!data?.previous && metaPrev?.status === 'fallback'))
  const sharpCapped = metaCurr?.capped || metaPrev?.capped

  async function save() {
    if (!draft) { toast.error('先在右侧稿件上框选/点选位置'); return }
    const r = await fetch(`/api/order-files/${file.id}/annotations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page, rect: draft, body }) })
    const d = await r.json().catch(() => null)
    if (!r.ok || !d?.ok) { toast.error(d?.error ?? '保存失败'); return }
    toast.success('手动批注已保存（与自动差异同一清单）')
    setBody(''); setDraft(null); setInteract('move'); await load()
  }
  async function toggle(id: string, resolved: boolean) {
    const r = await fetch(`/api/order-files/${file.id}/annotations`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ annotationId: id, resolved }) })
    const d = await r.json().catch(() => null)
    if (!r.ok || !d?.ok) { toast.error(d?.error ?? '操作失败'); return }
    await load()
  }

  const setInteractMode = (m: InteractMode) => {
    setInteract(m)
    if (m === 'pdf') setView(COMPARE_DEFAULT_VIEW)
  }

  return (
    <>
      <Button size="sm" variant={previousVersion != null ? 'default' : 'outline'} onClick={() => { setOpen(true); void load() }}>{label ?? '版本批注'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-6xl sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle>{previousVersion != null ? `新旧版本对比 v${previousVersion}→v${file.version}` : '版本批注'} · {file.fileName}</DialogTitle>
            <DialogDescription>蓝框=AI 自动识别的更改处，黄框=人工框选批注，同一清单；批注绑定本版本对，下一版（v{file.version + 1}）对照是否已改。AI 识别不出时手动框选位置写说明。客户确认生产版时本版批注留档。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button size="sm" variant={mode === 'side' ? 'default' : 'outline'} onClick={() => setMode('side')}>左右对照</Button>
            <Button size="sm" variant={mode === 'overlay' ? 'default' : 'outline'} onClick={() => setMode('overlay')}>叠加对照</Button>
            {mode === 'overlay' && <label>新版透明度 <input type="range" min={0.1} max={0.9} step={0.1} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} /></label>}
            <span className="mx-1 h-4 w-px bg-border" />
            <Button size="sm" variant={interact === 'move' ? 'default' : 'outline'} onClick={() => setInteractMode('move')}>移动查看</Button>
            {isAdmin && <Button size="sm" variant={interact === 'annotate' ? 'default' : 'outline'} onClick={() => setInteractMode('annotate')}>{interact === 'annotate' ? '正在框选（拖动或点选）' : '手动框选批注'}</Button>}
            <Button size="sm" variant={interact === 'pdf' ? 'default' : 'outline'} onClick={() => setInteractMode('pdf')}>查看器模式（翻页）</Button>
            <span className="mx-1 h-4 w-px bg-border" />
            <Button size="sm" variant="outline" disabled={interact === 'pdf'} onClick={() => setView((v) => zoomCompareAt(v, { x: 0.5, y: 0.5 }, 1 / 1.4))}>－ 缩小</Button>
            <span className="w-12 text-center tabular-nums">{Math.round(view.scale * 100)}%</span>
            <Button size="sm" variant="outline" disabled={interact === 'pdf'} onClick={() => setView((v) => zoomCompareAt(v, { x: 0.5, y: 0.5 }, 1.4))}>＋ 放大</Button>
            <Button size="sm" variant="outline" disabled={interact === 'pdf'} onClick={() => setView(COMPARE_DEFAULT_VIEW)}>重置</Button>
            <span className="text-muted-foreground">
              {interact === 'move' && '拖动移动 · 滚轮/双指缩放，左右同步看同一局部'}
              {interact === 'annotate' && '在本版上拖动框选（放大后框选坐标自动换算）· 双指缩放 · 拖上一版可移动'}
              {interact === 'pdf' && '内嵌查看器可翻页缩放，批注框暂时隐藏；切回移动查看恢复'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</Button>
            <label>第 <input type="number" min={1} value={page} onChange={(e) => setPage(Math.max(1, Number(e.target.value) || 1))} className="w-14 rounded border px-1 py-0.5" /> 页{totalPages ? ` / 共 ${totalPages} 页` : ''}</label>
            <Button size="sm" variant="outline" disabled={!!totalPages && page >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页</Button>
            <span className="text-muted-foreground">左右同步翻页，只高清渲染当前页；放大停稳后按倍率重绘，不失真</span>
            {prevClamped && <span className="text-amber-600">上一版共 {metaPrev?.numPages} 页，不足当前页，显示其最后一页</span>}
            {currClamped && <span className="text-amber-600">本版共 {metaCurr?.numPages} 页，不足当前页，显示其最后一页</span>}
            {sharpFallback && <span className="text-amber-600">该文件无法高清渲染（可能非 PDF 兼容），已回退内嵌预览，放大可能模糊</span>}
            {sharpCapped && <span className="text-amber-600">已达画布像素上限，当前倍率清晰度封顶</span>}
          </div>
          {mode === 'side'
            ? (
              <div className="flex gap-3">
                {data?.previous
                  ? <ComparePane label={`上一版 v${data.previous.version}`} annotatable={false} interact={interact} view={view} onView={setView} rects={rects} selected={selected} onSelect={setSelected} draft={null} onDraft={setDraft} aspect={metaPrev?.status === 'ready' ? metaPrev.aspect : null}>
                      {interact === 'pdf' || metaPrev?.status === 'fallback'
                        ? <iframe src={`/api/order-files/${data.previous.id}/download`} title={`上一版 v${data.previous.version}`} className={`h-full w-full ${interact === 'pdf' ? '' : 'pointer-events-none'}`} />
                        : <PdfSharpPage fileId={data.previous.id} page={page} viewScale={view.scale} onMeta={onMetaPrev} />}
                    </ComparePane>
                  : <div className="flex-1 rounded border p-4 text-xs text-muted-foreground">无上一版可对照</div>}
                <ComparePane label={`本版 v${file.version}`} annotatable interact={interact} view={view} onView={setView} rects={rects} selected={selected} onSelect={setSelected} draft={draft} onDraft={setDraft} aspect={metaCurr?.status === 'ready' ? metaCurr.aspect : null}>
                  {interact === 'pdf' || metaCurr?.status === 'fallback'
                    ? <iframe src={`/api/order-files/${file.id}/download`} title={`本版 v${file.version}`} className={`h-full w-full ${interact === 'pdf' ? '' : 'pointer-events-none'}`} />
                    : <PdfSharpPage fileId={file.id} page={page} viewScale={view.scale} onMeta={onMetaCurr} />}
                </ComparePane>
              </div>
            )
            : (
              <ComparePane label={`叠加：上一版${data?.previous ? ` v${data.previous.version}` : ''} + 本版 v${file.version}`} annotatable interact={interact} view={view} onView={setView} rects={rects} selected={selected} onSelect={setSelected} draft={draft} onDraft={setDraft} aspect={metaCurr?.status === 'ready' ? metaCurr.aspect : null}>
                {data?.previous && (interact === 'pdf' || metaPrev?.status === 'fallback'
                  ? <iframe src={`/api/order-files/${data.previous.id}/download`} title="上一版叠加" className={`absolute inset-0 h-full w-full ${interact === 'pdf' ? '' : 'pointer-events-none'}`} />
                  : <PdfSharpPage fileId={data.previous.id} page={page} viewScale={view.scale} onMeta={onMetaPrev} />)}
                {interact === 'pdf' || metaCurr?.status === 'fallback'
                  ? <iframe src={`/api/order-files/${file.id}/download`} title="本版叠加" className={`absolute inset-0 h-full w-full bg-white ${interact === 'pdf' ? '' : 'pointer-events-none'}`} style={{ opacity: data?.previous ? opacity : 1 }} />
                  : <PdfSharpPage fileId={file.id} page={page} viewScale={view.scale} onMeta={onMetaCurr} style={{ opacity: data?.previous ? opacity : 1 }} />}
              </ComparePane>
            )}
          {layers.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs"><span className="font-medium">图层（OCG）：</span>
              {layers.map((l, i) => <label key={i} className="flex items-center gap-1"><input type="checkbox" checked={!layersOff.has(l.detail)} onChange={(e) => setLayersOff((prev) => { const n = new Set(prev); if (e.target.checked) n.delete(l.detail); else n.add(l.detail); return n })} />{l.detail}</label>)}
              <span className="text-muted-foreground">内嵌查看器不支持按图层渲染，开关为查看记录；图层增删已进差异清单</span>
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <ul className="max-h-44 space-y-1 overflow-auto text-xs">
              {checklist.length === 0 && <li className="text-muted-foreground">暂无差异与批注。AI 识别不出时点「手动框选批注」。</li>}
              {checklist.map((i) => (
                <li key={i.key} className={`rounded border px-2 py-1 ${selected === i.key ? 'border-red-500' : ''}`}>
                  <button type="button" className="text-left" onClick={() => { setSelected(i.key); setPage(i.page) }}>
                    <b>[{SOURCE_LABELS[i.source]}]</b> {i.label} · 第{i.page}页{i.rect ? ' · 已框选' : ' · 无坐标'}：{i.detail}
                    {i.status === 'resolved' ? '（已解决）' : i.status === 'open' ? '（未解决）' : ''}{i.archived ? '（确认留档）' : ''}
                  </button>
                  {isAdmin && i.annotationId && <Button size="sm" variant="ghost" onClick={() => void toggle(i.annotationId!, i.status !== 'resolved')}>{i.status === 'resolved' ? '重开' : '标记已解决'}</Button>}
                </li>
              ))}
            </ul>
            {isAdmin && (
              <div className="space-y-2 text-xs">
                <label>页码 <input type="number" min={1} value={page} onChange={(e) => setPage(Number(e.target.value))} className="w-16 rounded border px-1 py-0.5" /></label>
                <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="哪里修改了？如：条码由 690… 改为 691…，AI 未识别，手动记录" className="h-20 w-full rounded border p-2" />
                <Button size="sm" disabled={!draft || !body.trim()} onClick={() => void save()}>保存手动批注{draft ? '（已框选）' : '（先框选位置）'}</Button>
              </div>
            )}
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>关闭</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

type ChecklistItem = ReturnType<typeof mergeDiffChecklist>[number]

/**
 * 单个对照窗格：变换层包住高清画布（或回退内嵌 PDF）与批注框一起缩放平移。
 * 左右窗格与叠加窗格共用父级同一份 view，缩放/移动天然同步；
 * 缩放停稳后 PdfSharpPage 按倍率重绘当前页，变换层只做过程预览。
 * 批注坐标为页面坐标，批注层定位在页面 contain 盒上（aspect 未知时整窗格，
 * 兼容旧整窗格坐标）；查看器模式放行内嵌翻页。
 */
function ComparePane({ label, annotatable, interact, view, onView, rects, selected, onSelect, draft, onDraft, aspect, children }: {
  label: string
  annotatable: boolean
  interact: InteractMode
  view: CompareView
  onView: (updater: (v: CompareView) => CompareView) => void
  rects: ChecklistItem[]
  selected: string | null
  onSelect: (key: string) => void
  draft: AnnotationRect | null
  onDraft: (draft: AnnotationRect | null) => void
  aspect: number | null
  children: React.ReactNode
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const [paneSize, setPaneSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setPaneSize((prev) => (Math.abs(prev.w - r.width) > 1 || Math.abs(prev.h - r.height) > 1 ? { w: r.width, h: r.height } : prev))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const pageBox = containPageBox(paneSize.w, paneSize.h, aspect)
  // 窗格坐标 → 页面坐标：先逆变换层，再逆页面 contain 盒
  const toPagePoint = (el: HTMLElement, clientX: number, clientY: number) =>
    paneToPagePoint(pageBox, screenToContent(view, panePoint(el, clientX, clientY)))
  const dragStart = useRef<{ x: number; y: number } | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const movedPx = useRef(0)
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
  const panePoint = (el: HTMLElement, clientX: number, clientY: number) => {
    const b = el.getBoundingClientRect()
    return { x: (clientX - b.left) / b.width, y: (clientY - b.top) / b.height }
  }
  // 滚轮以鼠标为中心缩放；非 passive 监听才能 preventDefault 挡住弹窗滚动
  const wheelRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || el.dataset.wheelBound) return
    el.dataset.wheelBound = '1'
    el.addEventListener('wheel', (e: WheelEvent) => {
      e.preventDefault()
      const b = el.getBoundingClientRect()
      const point = { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }
      onView((v) => zoomCompareAt(v, point, Math.exp(-e.deltaY * 0.0015)))
    }, { passive: false })
  }, [onView])

  function handleDown(e: React.PointerEvent<HTMLDivElement>) {
    if (interact === 'pdf') return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    movedPx.current = 0
    if (interact === 'annotate' && annotatable && pointers.current.size === 1) {
      const c = toPagePoint(e.currentTarget, e.clientX, e.clientY)
      dragStart.current = { x: clamp01(c.x), y: clamp01(c.y) }
      onDraft({ ...dragStart.current, w: 0.01, h: 0.01 })
    }
  }
  function handleMove(e: React.PointerEvent<HTMLDivElement>) {
    if (interact === 'pdf' || !pointers.current.has(e.pointerId)) return
    const el = e.currentTarget
    const prev = [...pointers.current.entries()]
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const now = [...pointers.current.entries()]
    if (now.length >= 2 && prev.length >= 2) {
      // 双指捏合缩放 + 中心平移（框选模式下双指也缩放，并取消未完成框选）
      dragStart.current = null
      const measure = (pts: [number, { x: number; y: number }][]) => {
        const a = pts[0][1]; const b = pts[1][1]
        return { point: panePoint(el, (a.x + b.x) / 2, (a.y + b.y) / 2), dist: Math.hypot(a.x - b.x, a.y - b.y) }
      }
      const before = measure(prev); const after = measure(now)
      onView((v) => pinchCompare(v, before.point, before.dist, after.point, after.dist))
      movedPx.current += 10
      return
    }
    const before = prev.find(([id]) => id === e.pointerId)?.[1]
    if (!before) return
    const dx = e.clientX - before.x; const dy = e.clientY - before.y
    movedPx.current += Math.abs(dx) + Math.abs(dy)
    if (interact === 'annotate' && annotatable && dragStart.current) {
      const c = toPagePoint(el, e.clientX, e.clientY)
      const cx = clamp01(c.x); const cy = clamp01(c.y)
      onDraft({
        x: Math.min(dragStart.current.x, cx),
        y: Math.min(dragStart.current.y, cy),
        w: Math.abs(cx - dragStart.current.x) || 0.01,
        h: Math.abs(cy - dragStart.current.y) || 0.01,
      })
    } else if (interact === 'move' || (interact === 'annotate' && !annotatable)) {
      const b = el.getBoundingClientRect()
      onView((v) => panCompareBy(v, { x: dx / b.width, y: dy / b.height }))
    }
  }
  function handleEnd(e: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0) dragStart.current = null
  }

  const transform = interact === 'pdf'
    ? undefined
    : `translate(${view.ox * 100}%, ${view.oy * 100}%) scale(${view.scale})`
  return (
    <div className="min-w-0 flex-1">
      <p className="mb-1 text-xs font-medium">{label}</p>
      <div ref={(el) => { paneRef.current = el; wheelRef(el) }}
        className="relative h-[52vh] touch-none select-none overflow-hidden rounded border bg-white"
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleEnd}
        onPointerCancel={handleEnd}>
        <div className="absolute inset-0 origin-top-left" style={{ transform }}>
          {children}
          {/* 批注框在变换层内百分比定位，随缩放平移自动跟随 */}
          <div className={`absolute ${interact === 'pdf' ? 'pointer-events-none opacity-0' : ''} ${interact === 'annotate' && annotatable ? 'cursor-crosshair' : interact === 'move' ? 'cursor-grab active:cursor-grabbing' : ''}`}
            style={{ left: `${pageBox.x * 100}%`, top: `${pageBox.y * 100}%`, width: `${pageBox.w * 100}%`, height: `${pageBox.h * 100}%` }}>
            {rects.map((i) => (
              <button key={i.key} type="button" title={`${SOURCE_LABELS[i.source]}：${i.label}`}
                onClick={() => { if (movedPx.current > 4) return; onSelect(i.key) }}
                className={`absolute border-2 ${i.source === 'manual' ? 'border-amber-500 bg-amber-400/20' : 'border-sky-500 bg-sky-400/20'} ${selected === i.key ? 'ring-2 ring-red-500' : ''}`}
                style={{ left: `${i.rect!.x * 100}%`, top: `${i.rect!.y * 100}%`, width: `${Math.max(i.rect!.w * 100, 2)}%`, height: `${Math.max(i.rect!.h * 100, 2)}%` }} />
            ))}
            {draft && annotatable && (
              <div className="absolute border-2 border-red-500 bg-red-400/20"
                style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.w * 100}%`, height: `${draft.h * 100}%` }} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
