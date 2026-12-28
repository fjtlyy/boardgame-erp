'use client'

import { useMemo, useRef, useState } from 'react'
import { Download, FileUp, GitMerge, History, RotateCcw, Trash2, Undo2, Upload } from 'lucide-react'
import { toast } from 'sonner'

import { FilePreviewButton } from '@/components/file-preview'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  ORDER_FILE_ACCEPT,
  ORDER_FILE_CATEGORIES,
  ORDER_FILE_CATEGORY_LABELS,
  formatFileSize,
  isPreviewableImage,
  summarizeVersionChain,
  visibleUploadCategories,
  type OrderFileCategory,
} from '@/lib/order-files'
import { buildOrderFileTree, type OrderFileScopeOption } from '@/lib/order-file-scope'
import type { OrderFileRow, PrintExemption } from '@/server/order-files'
import { PRINT_EXEMPTION_SOURCE_LABELS } from '@/lib/print-exemption'
import { VersionAnnotationDialog } from './VersionAnnotationDialog'

export type { OrderFileScopeOption }

type UploadTarget = (
  | { kind: 'component'; option: OrderFileScopeOption; category?: OrderFileCategory }
  | { kind: 'order'; category?: OrderFileCategory }
  | { kind: 'unassigned'; category?: OrderFileCategory }
  | { kind: 'new_version'; file: OrderFileRow; nextVersion: number; category: OrderFileCategory }
) & { targetFileId?: string; asNewFile?: boolean; targetName?: string; nextVersion?: number }

type ChainCandidate = {
  groupId: string; headId: string; fileName: string; category: OrderFileCategory
  componentId: string | null; maxVersion: number; nextVersion: number
  currentVersion: number | null; latestDraftVersion: number | null; latestAt: string
}

const REQUIRED_ARTWORK_ONLY: OrderFileCategory[] = ['artwork']

export function OrderFilesPanel({
  orderId,
  initialFiles,
  initialExemptions,
  isAdmin,
  missing,
  requiredCategories,
  settingsPersisted,
  scopeOptions,
}: {
  orderId: string
  initialFiles: OrderFileRow[]
  /** 已确认「无需印刷稿件」的部件标记（谁/何时/来源） */
  initialExemptions: PrintExemption[]
  isAdmin: boolean
  /** 细化到部件的缺失提醒，如「游戏A·卡牌缺图稿」（服务端首屏值，本地随标记/上传重算） */
  missing: string[]
  requiredCategories: OrderFileCategory[]
  settingsPersisted: boolean
  scopeOptions: OrderFileScopeOption[]
}) {
  const [files, setFiles] = useState(initialFiles)
  const [exemptions, setExemptions] = useState(initialExemptions)
  const [exemptDialog, setExemptDialog] = useState<{
    option: OrderFileScopeOption
    productName: string
    exempt: boolean
  } | null>(null)
  const [exemptSaving, setExemptSaving] = useState(false)
  void missing
  const [filter, setFilter] = useState<'all' | OrderFileCategory>('all')
  const [category, setCategory] = useState<OrderFileCategory>('artwork')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progress,setProgress]=useState<{name:string;done:number;total:number;speed:number}|null>(null)
  const [showDeleted, setShowDeleted] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  void requiredCategories
  const required = REQUIRED_ARTWORK_ONLY
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [sharedTargets,setSharedTargets]=useState<Set<string>>(new Set())
  const [assignTarget, setAssignTarget] = useState('')
  const [choice, setChoice] = useState<{ target: UploadTarget; dropped?: File[]; candidates: ChainCandidate[]; selected: string } | null>(null)
  const [mergeState, setMergeState] = useState<{ source: OrderFileRow; sourceNextNote: string; candidates: ChainCandidate[]; selected: string } | null>(null)
  const [merging, setMerging] = useState(false)
  const [carrying, setCarrying] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<UploadTarget>({ kind: 'order' })

  async function refresh(includeDeleted = showDeleted) {
    const res = await fetch(`/api/orders/${orderId}/files${includeDeleted ? '?deleted=1' : ''}`)
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean; files?: OrderFileRow[]; exemptions?: PrintExemption[]
    } | null
    if (res.ok && data?.files) setFiles(data.files)
    if (res.ok && data?.exemptions) setExemptions(data.exemptions)
  }

  /** 标记/撤销「无需印刷稿件」：确认弹窗点确认后调用，成功后本地立即更新缺稿提醒。 */
  async function confirmExemptDialog() {
    if (!exemptDialog) return
    setExemptSaving(true)
    try {
      const res = await fetch(`/api/orders/${orderId}/files/print-exemption`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          componentId: exemptDialog.option.componentId,
          exempt: exemptDialog.exempt,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean; exemptions?: PrintExemption[]; error?: string
      } | null
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? '保存失败')
      if (data.exemptions) setExemptions(data.exemptions)
      toast.success(
        exemptDialog.exempt
          ? `已确认「${exemptDialog.productName}·${exemptDialog.option.label}」无需印刷稿件，不再出现在缺稿提醒`
          : `已恢复「${exemptDialog.productName}·${exemptDialog.option.label}」需要印刷稿，缺稿提醒恢复`,
      )
      setExemptDialog(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败')
    } finally {
      setExemptSaving(false)
    }
  }

  /** 已建空草稿补救：从同客户同产品历史订单带入文稿引用 */
  async function carryHistory() {
    setCarrying(true)
    try {
      const res = await fetch(`/api/orders/${orderId}/files/carry-history`, { method: 'POST' })
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; attached?: number; productNames?: string[]; error?: string }
        | null
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? '带入历史文稿失败')
      if ((data.attached ?? 0) > 0) {
        toast.success(`已从历史订单带入 ${data.attached} 份文稿（引用，来源订单与版本见文件备注）`)
        await refresh()
      } else {
        toast.info(
          data.productNames?.length
            ? `未找到同客户「${data.productNames.join('、')}」的历史文稿，请手动上传`
            : '本订单游戏未命名，无法按同产品找历史文稿，请手动上传',
        )
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '带入历史文稿失败')
    } finally {
      setCarrying(false)
    }
  }

  /** 同部件同类别已有版本链候选（上传前让用户选下一版还是新文件，不靠同名猜） */
  function chainCandidates(componentId: string | null, cat: OrderFileCategory, excludeGroupId?: string): ChainCandidate[] {
    const map = new Map<string, OrderFileRow[]>()
    for (const f of files) {
      if (f.deletedAt || f.category !== cat || (f.componentId ?? null) !== componentId) continue
      if (excludeGroupId && f.versionGroupId === excludeGroupId) continue
      const arr = map.get(f.versionGroupId) ?? []; arr.push(f); map.set(f.versionGroupId, arr)
    }
    return [...map.entries()].map(([groupId, rows]) => {
      const sorted = [...rows].sort((a, b) => b.version - a.version)
      const head = sorted.find((r) => r.isCurrent) ?? sorted[0]
      const sum = summarizeVersionChain(rows)
      return {
        groupId, headId: head.id, fileName: head.fileName, category: cat, componentId,
        maxVersion: sum.maxVersion, nextVersion: sum.nextVersion,
        currentVersion: sum.currentVersion, latestDraftVersion: sum.latestDraftVersion,
        latestAt: rows.map((r) => r.createdAt).sort().at(-1) ?? '',
      }
    }).sort((a, b) => Number(b.currentVersion != null) - Number(a.currentVersion != null) || b.latestAt.localeCompare(a.latestAt))
  }

  function startPick(target: UploadTarget, dropped?: File[]) {
    const locked = { ...target, category: target.category ?? category }
    targetRef.current = locked
    setCategory(locked.category)
    if (dropped?.length) void upload(dropped, locked)
    else inputRef.current?.click()
  }

  function pickFiles(target: UploadTarget, dropped?: File[]) {
    const cat = target.category ?? category
    // 组件区上传且已有同类文件：先明确选择「下一版（推荐）/新文件」，不让用户猜
    if (target.kind !== 'new_version' && !target.targetFileId && !target.asNewFile) {
      const componentId = target.kind === 'component' ? target.option.componentId : null
      const candidates = chainCandidates(componentId, cat)
      if (candidates.length > 0) {
        setChoice({ target: { ...target, category: cat }, dropped, candidates, selected: candidates[0].headId })
        return
      }
    }
    startPick(target, dropped)
  }

  function confirmChoice() {
    if (!choice) return
    const cand = choice.candidates.find((c) => c.headId === choice.selected)
    const target: UploadTarget = cand
      ? { ...choice.target, targetFileId: cand.headId, targetName: cand.fileName, nextVersion: cand.nextVersion }
      : { ...choice.target, asNewFile: true }
    const dropped = choice.dropped
    setChoice(null)
    startPick(target, dropped)
  }

  async function confirmMerge() {
    if (!mergeState) return
    setMerging(true)
    try {
      const res = await fetch(`/api/order-files/${mergeState.source.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'merge_into_version', targetFileId: mergeState.selected }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; merged?: Array<{ fromVersion: number; toVersion: number }> } | null
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? '并入失败')
      toast.success(`已并入版本链：${(data.merged ?? []).map((m) => `v${m.fromVersion}→v${m.toVersion}`).join('、')}，新版草稿待确认，点「对比」看 AI 差异与批注`)
      setMergeState(null)
      await refresh()
    } catch (e) { toast.error(e instanceof Error ? e.message : '并入失败') }
    finally { setMerging(false) }
  }

  async function uploadChunked(f:File,target:UploadTarget){
    const uploadCategory=target.category??category;const key=`erp-upload:${orderId}:${uploadCategory}:${target.kind==='component'?target.option.componentId:target.kind}:${target.targetFileId??(target.asNewFile?'new-file':'')}:${f.name}:${f.size}:${f.lastModified}`
    let uploadId=localStorage.getItem(key)??'';let received=0
    if(uploadId){const r=await fetch(`/api/orders/${orderId}/files/chunk?action=status&uploadId=${uploadId}`);const d=await r.json().catch(()=>null)
      if(r.ok&&d?.ok)received=d.received;else{uploadId='';localStorage.removeItem(key)}}
    if(!uploadId){const r=await fetch(`/api/orders/${orderId}/files/chunk?action=init`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({fileName:f.name,mimeType:f.type,size:f.size,category:uploadCategory,note:note.trim()||null,
        componentId:target.kind==='component'?target.option.componentId:target.kind==='new_version'?target.file.componentId:null,
        productName:target.kind==='component'?target.option.productName:target.kind==='new_version'?target.file.productName:null,
        targetFileId:target.targetFileId??null,asNewFile:target.asNewFile===true})})
      const d=await r.json().catch(()=>null);if(!r.ok||!d?.ok)throw new Error(d?.error??'初始化上传失败')
      uploadId=d.uploadId;localStorage.setItem(key,uploadId)}
    const CHUNK=8*1024*1024;const t0=performance.now();const startAt=received // eslint-disable-line react-hooks/purity -- 上传计时非渲染
    while(received<f.size){const end=Math.min(f.size,received+CHUNK);let ok=false;let lastErr=''
      for(let attempt=0;attempt<3&&!ok;attempt++){try{
        const r=await fetch(`/api/orders/${orderId}/files/chunk?action=chunk&uploadId=${uploadId}&offset=${received}`,{method:'POST',body:f.slice(received,end)})
        const d=await r.json().catch(()=>null)
        if(r.ok&&d?.ok){received=d.received;ok=true}
        else if(typeof d?.received==='number'){received=d.received;ok=true}
        else lastErr=d?.error??`HTTP ${r.status}`
      }catch(e){lastErr=e instanceof Error?e.message:'网络中断'}}
      if(!ok)throw new Error(`上传中断（已传 ${formatFileSize(received)}，重新选择同一文件可续传）：${lastErr}`)
      const secs=Math.max(0.1,(performance.now()-t0)/1000) // eslint-disable-line react-hooks/purity -- 上传计时非渲染
      setProgress({name:f.name,done:received,total:f.size,speed:(received-startAt)/secs})}
    const r=await fetch(`/api/orders/${orderId}/files/chunk?action=complete`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uploadId})})
    const d=await r.json().catch(()=>null);if(!r.ok||!d?.ok)throw new Error(d?.error??`完成上传失败（HTTP ${r.status}）`)
    localStorage.removeItem(key);return d.results as Array<{fileName:string;version:number;duplicate:boolean;diffFailed?:boolean}>}
  async function upload(fileList: FileList | File[], target: UploadTarget) {
    const list=[...fileList];if(list.length===0)return;const uploadCategory=target.category??category;setCategory(uploadCategory);setUploading(true)
    try{const results:Array<{id?:string;fileName:string;version:number;duplicate:boolean;diffFailed?:boolean}>=[]
      for(const f of list){
        if(f.size>10*1024*1024){setProgress({name:f.name,done:0,total:f.size,speed:0});results.push(...await uploadChunked(f,target))}
        else{const form=new FormData();form.set('category',uploadCategory);if(note.trim())form.set('note',note.trim())
          if(target.kind==='component'){form.set('componentId',target.option.componentId);if(target.option.productName)form.set('productName',target.option.productName)}
          if(target.kind==='new_version'&&target.file.componentId)form.set('componentId',target.file.componentId)
          if(target.targetFileId)form.set('targetFileId',target.targetFileId)
          if(target.asNewFile)form.set('asNewFile','1')
          form.append('files',f);const res=await fetch(`/api/orders/${orderId}/files`,{method:'POST',body:form})
          const data=await res.json().catch(()=>null);if(!res.ok||!data?.ok)throw new Error(data?.error??`上传失败（HTTP ${res.status}）`);results.push(...data.results)}}
      if(sharedTargets.size>0){for(const r of results as Array<{id?:string}>){if(r.id)await fetch(`/api/order-files/${r.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'link_shared',componentIds:[...sharedTargets]})})}}
      const dup=results.filter(r=>r.duplicate).length
      const verNote = results.map((r) => `v${r.version}`).join('、')
      const diffFailedCount=results.filter(r=>r.diffFailed).length
      if(diffFailedCount>0)toast.warning(`文件已保存，但 ${diffFailedCount} 个文件自动版本对比失败，可在文件行点「重新对比」重试`)
      toast.success(target.targetFileId
        ? `已上传新版本 ${verNote}（并入「${target.targetName ?? ''}」版本链）${uploadCategory === 'artwork' ? '，草稿待确认，点「对比」看 AI 差异与批注' : ''}${dup ? `（${dup} 个与当前版相同未刷版本）` : ''}`
        : `已上传 ${results.length} 个${ORDER_FILE_CATEGORY_LABELS[uploadCategory]} ${verNote}${target.kind === 'component' ? `到${target.option.productName ?? ''}·${target.option.label}` : ''}${dup ? `（${dup} 个与当前版相同）` : ''}`);setNote('');setFilter(uploadCategory);await refresh();if(target.kind==='component')requestAnimationFrame(()=>document.getElementById(`order-file-component-${target.option.componentId}`)?.scrollIntoView({behavior:'smooth',block:'center'}))
    }catch(e){toast.error(e instanceof Error?e.message:'上传失败')}
    finally{setUploading(false);setProgress(null);if(inputRef.current)inputRef.current.value=''}}
  async function act(file: OrderFileRow, action: 'delete' | 'restore' | 'rollback' | 'confirm_version' | 'void_version' | 'unlink_shared') {
    let extra: Record<string, unknown> = {}
    if (action === 'confirm_version') {
      const confirmedBy = window.prompt('客户确认人（必填）')?.trim()
      if (!confirmedBy) return
      const shared=files.filter(x=>x.sourceFileId===file.id||x.id===file.sourceFileId).length; if (!window.confirm(`已勾选核对差异清单？${shared?`此文件共用关联 ${shared} 处，确认将同步生效。`:''}`)) return
      extra = { confirmedBy, checkedDiff: true }
    }
    if (action === 'void_version' && !window.confirm(`作废 v${file.version}？共用关联处将同步作废。`)) return
    if (action === 'unlink_shared' && !window.confirm('只取消这一处关联，实体文件和其他关联保留。继续？')) return
    if (action === 'delete' && !window.confirm(`删除「${file.fileName}」v${file.version}？\n软删除可恢复；删当前版时上一版自动成为当前版。`)) return
    const res =
      action === 'delete'
        ? await fetch(`/api/order-files/${file.id}`, { method: 'DELETE' })
        : await fetch(`/api/order-files/${file.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, ...extra }),
          })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
    if (!res.ok || !data?.ok) {
      toast.error(data?.error ?? '操作失败')
      return
    }
    toast.success(action === 'delete' ? '已删除（可恢复）' : action === 'restore' ? '已恢复' : action === 'confirm_version' ? '已确认生产版' : action === 'void_version' ? '已作废' : '已设为当前版')
    await refresh()
  }

  async function saveSharedLinks(file: OrderFileRow, selectedIds: string[], linkedRefs: Array<{ componentId: string; fileId: string }>) {
    const toAdd = selectedIds.filter((id) => id !== file.componentId && !linkedRefs.some((r) => r.componentId === id))
    const toRemove = linkedRefs.filter((r) => r.componentId !== file.componentId && !selectedIds.includes(r.componentId))
    try {
      if (toAdd.length > 0) {
        const res = await fetch(`/api/order-files/${file.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'link_shared', componentIds: toAdd }) })
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
        if (!res.ok || !data?.ok) throw new Error(data?.error ?? '关联失败')
      }
      for (const r of toRemove) {
        const res = await fetch(`/api/order-files/${r.fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unlink_shared' }) })
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
        if (!res.ok || !data?.ok) throw new Error(data?.error ?? '取消关联失败')
      }
      toast.success(`关联已保存：新增 ${toAdd.length} 处，取消 ${toRemove.length} 处（只存一份文件）`)
      await refresh()
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '关联保存失败')
      return false
    }
  }

  async function assign(fileIds: string[], componentId: string | null) {
    const res = await fetch(`/api/orders/${orderId}/files/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds, componentId }),
    })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; assigned?: number; merged?: number } | null
    if (!res.ok || !data?.ok) {
      toast.error(data?.error ?? '指派失败')
      return
    }
    toast.success(`已指派 ${data.assigned ?? 0} 组文件${data.merged ? `（${data.merged} 组与目标同名链合并版本）` : ''}`)
    setSelected(new Set())
    await refresh()
  }


  const visible = files.filter((f) => filter === 'all' || f.category === filter)
  const exemptIds = useMemo(
    () => new Set(exemptions.map((e) => e.componentId)),
    [exemptions],
  )
  const exemptionByComponent = new Map(exemptions.map((e) => [e.componentId, e] as const))
  const tree = useMemo(
    () => buildOrderFileTree(scopeOptions, visible, required, exemptIds),
    [scopeOptions, visible, required, exemptIds],
  )
  const missingTree = useMemo(
    () => buildOrderFileTree(scopeOptions, files, required, exemptIds),
    [scopeOptions, files, required, exemptIds],
  )
  const missingLabels = missingTree.products.flatMap((prod) =>
    prod.components.flatMap((c) =>
      c.missing.map((cat) => `${prod.productName}·${c.option.label}缺${ORDER_FILE_CATEGORY_LABELS[cat]}`),
    ),
  )
  const missingByComponent = new Map(
    missingTree.products.flatMap((p) => p.components.map((c) => [c.option.componentId, c.missing] as const)),
  )
  const orderLevel = tree.unassigned.filter((f) => f.category === 'contract')
  const unassigned = tree.unassigned.filter((f) => f.category !== 'contract')

  function renderGroups(list: OrderFileRow[], selectable = false) {
    const map = new Map<string, OrderFileRow[]>()
    for (const f of list) {
      const arr = map.get(f.versionGroupId) ?? []
      arr.push(f)
      map.set(f.versionGroupId, arr)
    }
    const groups = [...map.values()].map((arr) => arr.sort((a, b) => b.version - a.version))
    if (groups.length === 0) return <p className="py-2 text-xs text-muted-foreground">暂无文件，点右侧上传。</p>
    const groupsPerCategory = new Map<string, number>()
    for (const g of groups) groupsPerCategory.set(g[0].category, (groupsPerCategory.get(g[0].category) ?? 0) + 1)
    return (
      <ul className="space-y-2">
        {groups.map((versions) => {
          const sum = summarizeVersionChain(versions)
          const head = versions.find((v) => v.isCurrent && !v.deletedAt) ?? versions[0]
          // 待确认新草稿突出显示，不折叠进历史：确认版 v1 + 草稿 v2 一眼看清
          const draftRow = sum.latestDraftVersion != null && sum.latestDraftVersion !== head.version
            ? versions.find((v) => v.version === sum.latestDraftVersion && !v.deletedAt) ?? null
            : null
          const history = versions.filter((v) => v.id !== head.id && v.id !== draftRow?.id)
          const open = expanded.has(head.versionGroupId)
          const prevOf = (row: OrderFileRow) => {
            const prev = versions.filter((v) => v.version < row.version && !v.deletedAt).sort((a, b) => b.version - a.version)[0]
            return prev?.version ?? null
          }
          const linkedRefs = files.filter((x) => !x.deletedAt && x.componentId && (x.id === (head.sourceFileId ?? head.id) || x.sourceFileId === (head.sourceFileId ?? head.id))).map((x) => ({ componentId: x.componentId as string, fileId: x.id }))
          const mergeCandidates = isAdmin && !head.deletedAt && !head.sourceFileId
            ? chainCandidates(head.componentId ?? null, head.category, head.versionGroupId)
            : []
          const independent = sum.versionCount === 1 && (groupsPerCategory.get(head.category) ?? 0) > 1
          return (
            <li key={head.versionGroupId} className="rounded-md border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline">
                  版本链：{sum.currentVersion != null ? `当前确认版 v${sum.currentVersion}` : `最高版 v${sum.maxVersion}（未确认）`}
                  {draftRow ? ` · 新草稿 v${draftRow.version} 待确认` : ''}
                  {sum.versionCount > 1 ? ` · 共 ${sum.versionCount} 版` : ''}
                </Badge>
                {independent && <Badge variant="secondary">独立文件（未与其它文件成链，误传可并入）</Badge>}
              </div>
              <div className="flex items-start gap-2">
                {selectable && (
                  <input
                    type="checkbox"
                    className="mt-3"
                    aria-label={`选择 ${head.fileName}`}
                    checked={selected.has(head.id)}
                    onChange={(e) =>
                      setSelected((s) => {
                        const next = new Set(s)
                        if (e.target.checked) next.add(head.id)
                        else next.delete(head.id)
                        return next
                      })
                    }
                  />
                )}
                <div className="min-w-0 flex-1">
                  <FileRow file={head} isAdmin={isAdmin} onAct={act} scopeOptions={scopeOptions} linkedRefs={linkedRefs} onSaveShared={saveSharedLinks} previousVersion={prevOf(head)} onRefresh={refresh} />
                </div>
              </div>
              {draftRow && (
                <div className="mt-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2">
                  <p className="mb-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                    新版草稿 v{draftRow.version} 待确认（确认后才替代 v{sum.currentVersion ?? sum.maxVersion} 生产版）
                  </p>
                  <FileRow file={draftRow} isAdmin={isAdmin} onAct={act} scopeOptions={scopeOptions} linkedRefs={linkedRefs} onSaveShared={saveSharedLinks} previousVersion={prevOf(draftRow)} onRefresh={refresh} />
                </div>
              )}
              {!head.deletedAt && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={uploading}
                    onClick={() => pickFiles({ kind: 'new_version', file: head, nextVersion: sum.nextVersion, category: head.category, targetFileId: head.id, targetName: head.fileName })}
                    title={`上传的文件进入「${head.fileName}」版本链作 v${sum.nextVersion}，旧确认版保留到新版确认后切换`}
                  >
                    <Upload className="size-3.5" /> 上传新版本（更新到 v{sum.nextVersion}）
                  </Button>
                  {mergeCandidates.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setMergeState({ source: head, sourceNextNote: `v${sum.maxVersion}`, candidates: mergeCandidates, selected: mergeCandidates[0].headId })}
                      title="误传成独立文件时，把它并入已有文件的版本链作下一版"
                    >
                      <GitMerge className="size-3.5" /> 并入为某文件的下一版
                    </Button>
                  )}
                </div>
              )}
              {history.length > 0 && (
                <>
                  <button
                    type="button"
                    className="mt-2 flex items-center gap-1 text-xs text-muted-foreground hover:underline"
                    onClick={() =>
                      setExpanded((s) => {
                        const next = new Set(s)
                        if (next.has(head.versionGroupId)) next.delete(head.versionGroupId)
                        else next.add(head.versionGroupId)
                        return next
                      })
                    }
                  >
                    <History className="size-3" />
                    历史版本 {history.length} 个{open ? '（收起）' : '（展开）'}
                  </button>
                  {open && (
                    <ul className="mt-2 space-y-2 border-l pl-3">
                      {history.map((v) => (
                        <li key={v.id}>
                          <FileRow file={v} isAdmin={isAdmin} onAct={act} scopeOptions={scopeOptions} linkedRefs={linkedRefs} onSaveShared={saveSharedLinks} previousVersion={prevOf(v)} onRefresh={refresh} />
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </li>
          )
        })}
      </ul>
    )
  }

  function uploadButton(target: UploadTarget, label: string) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={uploading}
        onClick={() => pickFiles(target)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          pickFiles(target, [...e.dataTransfer.files])
        }}
        title="点击选择或拖拽文件到此按钮上传，自动归属到这一行"
      >
        <FileUp className="size-3.5" /> {label}
      </Button>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">订单文稿（按游戏 / 部件）</CardTitle>
        <CardDescription>
          每个游戏的盒子、卡牌、说明书等部件各有独立文稿与版本链；在部件行上传自动归属。更新稿件点文件卡片上的「上传新版本（更新到 v2/v3…）」，新版自动与上一确认版对比（AI 差异蓝框、人工批注黄框）；误传成独立文件的点「并入为某文件的下一版」。
          合同等整单文件放整单组；旧文件在未归属组可勾选批量指派。单文件 500MB 内服务器，超过 500MB 自动转存 NAS 并按客户/订单/游戏/部件规划目录；删除与回滚仅管理员。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {missingLabels.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            缺必备印刷稿件：{missingLabels.join('；')}（上传到对应部件后自动消除；本来不印刷的部件在下方部件行点「无需印刷稿件」确认）
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={carrying} onClick={() => void carryHistory()}>
            <History className="size-3.5" /> {carrying ? '带入中…' : '从历史订单带入文稿'}
          </Button>
          <span className="text-xs text-muted-foreground">
            同客户同游戏上一订单的印刷/打样稿以引用带入（确认生产版优先，不复制文件）；新订单上传新版不影响旧订单。
          </span>
        </div>
        {!settingsPersisted && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            文件设置/归属迁移未跑（0032/0040），必备文稿只有印刷稿件。
          </p>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label className="text-xs">上传类别（印刷稿件=生产用印刷稿，不作合同插图；打样稿件=产品图，合同 Word/Excel 插图取此类）</Label>
            <Select value={category} onValueChange={(v) => { setCategory(v as OrderFileCategory); setFilter(v as OrderFileCategory) }}>
              <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ORDER_FILE_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>{ORDER_FILE_CATEGORY_LABELS[c]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">备注（可选）</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：客户确认版" className="w-48" />
          </div>
          {scopeOptions.length>1&&(<div className="w-full text-xs text-muted-foreground"><p>几个游戏共用同一文件时勾选关联到的游戏/部件：勾选对下一次上传生效；文件已上传的，勾选后到该文件行点「关联到勾选部件」确定，立即共用（只存一份）：</p><div className="mt-1 flex flex-wrap gap-2">{scopeOptions.map(o=>(<label key={o.componentId} className="flex items-center gap-1"><input type="checkbox" checked={sharedTargets.has(o.componentId)} onChange={e=>setSharedTargets(prev=>{const n=new Set(prev);if(e.target.checked)n.add(o.componentId);else n.delete(o.componentId);return n})}/>{o.productName??'游戏'}·{o.label}</label>))}</div></div>)}
          {progress&&(<div className="w-64 pb-2"><div className="flex justify-between text-xs text-muted-foreground"><span className="truncate">{progress.name}</span><span>{Math.floor(progress.done/progress.total*100)}%</span></div><div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary transition-all" style={{width:`${progress.done/progress.total*100}%`}}/></div><p className="text-xs text-muted-foreground">{formatFileSize(progress.done)} / {formatFileSize(progress.total)}{progress.speed>0?` · ${formatFileSize(progress.speed)}/s · 剩余约 ${Math.ceil((progress.total-progress.done)/progress.speed)} 秒`:''}</p></div>)}
          {uploading&&!progress&&<p className="pb-2 text-xs text-muted-foreground">上传中…</p>}
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ORDER_FILE_ACCEPT}
            className="hidden"
            onChange={(e) => e.target.files && void upload(e.target.files, targetRef.current)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={filter === 'all' ? 'default' : 'outline'} onClick={() => setFilter('all')}>全部</Button>
          {ORDER_FILE_CATEGORIES.map((c) => (
            <Button key={c} size="sm" variant={filter === c ? 'default' : 'outline'} onClick={() => { setFilter(c); setCategory(c) }}>
              {ORDER_FILE_CATEGORY_LABELS[c]}
            </Button>
          ))}
          {isAdmin && (
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={showDeleted} onChange={(e) => { setShowDeleted(e.target.checked); void refresh(e.target.checked) }} />
              显示已删除
            </label>
          )}
        </div>

        {tree.products.length === 0 && (
          <div className="rounded border border-dashed py-6 text-center text-sm text-muted-foreground">
            订单还没有游戏部件，先在订单里添加游戏与盒子/卡牌/说明书，文稿会按部件分组。
          </div>
        )}

        {tree.products.map((product) => (
          <section key={product.key} className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">游戏：{product.productName}</h3>
            {product.components.map(({ option, files: compFiles }) => { const compMissing = missingByComponent.get(option.componentId) ?? []; return (
              <div key={option.componentId} id={`order-file-component-${option.componentId}`} className="space-y-2 rounded-md bg-muted/30 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{option.label}</span>
                  {compMissing.filter((c)=>filter==='all'||c===filter).map((c) => (
                    <button key={c} type="button" title={`点击上传${ORDER_FILE_CATEGORY_LABELS[c]}到${option.label}`} onClick={() => pickFiles({ kind: 'component', option, category: c })}>
                      <Badge variant="outline" className="border-amber-500/50 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400">
                        缺{ORDER_FILE_CATEGORY_LABELS[c]} · 点此上传
                      </Badge>
                    </button>
                  ))}
                  <span className="ml-auto flex flex-wrap gap-2">
                    {visibleUploadCategories(filter).map((c)=>(<span key={c}>{uploadButton({ kind: 'component', option, category: c }, `上传${ORDER_FILE_CATEGORY_LABELS[c]}`)}</span>))}
                  </span>
                </div>
                {(() => {
                  const ex = exemptionByComponent.get(option.componentId)
                  const hasArtwork = compFiles.some(
                    (f) => f.category === 'artwork' && f.isCurrent && !f.deletedAt,
                  )
                  if (ex) {
                    return (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge variant="outline" className="border-emerald-500/50 text-emerald-700 dark:text-emerald-400">
                          已确认无需印刷稿件
                        </Badge>
                        <span className="text-muted-foreground">
                          {ex.markedByName ?? '—'} · {ex.markedAt.slice(0, 16).replace('T', ' ')} ·{' '}
                          {PRINT_EXEMPTION_SOURCE_LABELS[ex.source]}
                          {ex.sourceOrderCode ? `（来源 ${ex.sourceOrderCode}）` : ''}
                          ；之后上传印刷稿会自动解除此标记
                        </span>
                        <Button
                          size="sm" variant="outline"
                          onClick={() => setExemptDialog({ option, productName: product.productName, exempt: false })}
                        >
                          {option.label}恢复需要印刷稿
                        </Button>
                      </div>
                    )
                  }
                  if (hasArtwork) {
                    return (
                      <p className="text-xs text-muted-foreground">
                        {option.label}已有印刷稿件，不适用「无需印刷稿件」确认。
                      </p>
                    )
                  }
                  return (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm" variant="outline"
                        onClick={() => setExemptDialog({ option, productName: product.productName, exempt: true })}
                      >
                        {option.label}无需印刷稿件，确认
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        如棋子、素面盒本来不印刷，确认后不再报缺稿。
                      </span>
                    </div>
                  )
                })()}
                {renderGroups(compFiles)}
              </div>
            )})}
          </section>
        ))}

        <section className="space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">整单文件（合同等）</h3>
            {(filter==='all'||filter==='contract')&&<span className="ml-auto">{uploadButton({ kind: 'order', category: 'contract' }, '上传合同')}</span>}
          </div>
          {renderGroups(orderLevel)}
        </section>

        {(unassigned.length > 0 || tree.orphan.length > 0) && (
          <section className="space-y-2 rounded-lg border border-amber-500/40 p-3">
            <h3 className="text-sm font-semibold">未归属 / 部件已删除</h3>
            <p className="text-xs text-muted-foreground">
              旧文件或部件删除后保留在这里，不会丢失。勾选后选择目标游戏部件批量指派（整条版本链一起移动）。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={assignTarget} onValueChange={setAssignTarget}>
                <SelectTrigger className="w-64"><SelectValue placeholder="选择目标游戏 · 部件" /></SelectTrigger>
                <SelectContent>
                  {scopeOptions.map((o) => (
                    <SelectItem key={o.componentId} value={o.componentId}>
                      {o.productName ?? '游戏'} · {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                disabled={selected.size === 0 || !assignTarget}
                onClick={() => void assign([...selected], assignTarget)}
              >
                指派所选 {selected.size} 组
              </Button>
              {visibleUploadCategories(filter).map((c)=>(<span key={c}>{uploadButton({ kind: 'unassigned', category: c }, `上传${ORDER_FILE_CATEGORY_LABELS[c]}到未归属`)}</span>))}
            </div>
            {renderGroups([...unassigned, ...tree.orphan], true)}
          </section>
        )}

        <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
          必备文稿只有印刷稿件（按每个游戏部件判定）；刀模、合同、打样稿件、客户确认等不是必备，缺了不提示。
        </div>

        <Dialog open={exemptDialog != null} onOpenChange={(o) => { if (!o) setExemptDialog(null) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {exemptDialog?.exempt
                  ? `确认「${exemptDialog.productName}·${exemptDialog.option.label}」无需印刷稿件？`
                  : `恢复「${exemptDialog?.productName}·${exemptDialog?.option.label}」需要印刷稿？`}
              </DialogTitle>
              <DialogDescription>
                {exemptDialog?.exempt
                  ? '确认后该部件不再出现在首页、进度控制台、订单地铁图等所有「缺必备印刷稿件」提醒里。之后若上传印刷稿到该部件，标记会自动解除并留操作日志；也可随时在部件行点「恢复需要印刷稿」撤销。'
                  : '撤销后该部件恢复需要印刷稿：若仍无印刷稿，会重新出现在所有缺必备印刷稿提醒里。'}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setExemptDialog(null)}>取消</Button>
              <Button disabled={exemptSaving} onClick={() => void confirmExemptDialog()}>
                {exemptSaving ? '保存中…' : exemptDialog?.exempt ? '确认无需印刷稿件' : '确认恢复需要印刷稿'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={choice != null} onOpenChange={(o) => { if (!o) setChoice(null) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>这是已有文件的下一版，还是新文件？</DialogTitle>
              <DialogDescription>
                本部件已有{choice ? ORDER_FILE_CATEGORY_LABELS[choice.target.category ?? category] : ''}文件。选「下一版」上传后自动递增版本号（v2、v3、v4…），并与上一确认版自动对比生成 AI 差异清单；旧确认版保留到新版确认后才切换。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              {choice?.candidates.map((c, i) => (
                <label key={c.groupId} className="flex items-start gap-2 rounded border px-3 py-2 text-sm">
                  <input type="radio" className="mt-1" checked={choice.selected === c.headId} onChange={() => setChoice({ ...choice, selected: c.headId })} />
                  <span>
                    作为「{c.fileName}」的下一版 <b>v{c.nextVersion}</b>{i === 0 ? '（推荐）' : ''}
                    <span className="block text-xs text-muted-foreground">
                      当前{c.currentVersion != null ? `确认版 v${c.currentVersion}` : `最高版 v${c.maxVersion}（未确认）`}
                      {c.latestDraftVersion != null ? `，已有草稿 v${c.latestDraftVersion} 待确认` : ''}
                    </span>
                  </span>
                </label>
              ))}
              <label className="flex items-start gap-2 rounded border px-3 py-2 text-sm">
                <input type="radio" className="mt-1" checked={choice?.selected === 'new'} onChange={() => choice && setChoice({ ...choice, selected: 'new' })} />
                <span>作为新文件<span className="block text-xs text-muted-foreground">独立文件，从 v1 开始，不进已有版本链</span></span>
              </label>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setChoice(null)}>取消</Button>
              <Button onClick={confirmChoice}>{choice?.dropped?.length ? '确认并上传' : '确认，选择文件'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={mergeState != null} onOpenChange={(o) => { if (!o) setMergeState(null) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>并入为某文件的下一版</DialogTitle>
              <DialogDescription>
                把「{mergeState?.source.fileName}」{mergeState?.sourceNextNote} 并入所选文件的版本链，自动重编号为下一版（v2、v3…），并与上一确认版自动对比；批注随版本对迁移。目标确认版保留，并入版草稿待确认。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              {mergeState?.candidates.map((c) => (
                <label key={c.groupId} className="flex items-start gap-2 rounded border px-3 py-2 text-sm">
                  <input type="radio" className="mt-1" checked={mergeState.selected === c.headId} onChange={() => setMergeState({ ...mergeState, selected: c.headId })} />
                  <span>
                    并入「{c.fileName}」，成为 <b>v{c.nextVersion}</b>
                    <span className="block text-xs text-muted-foreground">
                      当前{c.currentVersion != null ? `确认版 v${c.currentVersion}` : `最高版 v${c.maxVersion}（未确认）`}
                      {c.latestDraftVersion != null ? `，已有草稿 v${c.latestDraftVersion} 待确认` : ''}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setMergeState(null)}>取消</Button>
              <Button disabled={merging || !mergeState?.selected} onClick={() => void confirmMerge()}>确认并入</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}

function FileRow({
  file,
  isAdmin,
  onAct,
  scopeOptions = [],
  linkedRefs = [],
  onSaveShared,
  previousVersion = null,
  onRefresh,
}: {
  file: OrderFileRow
  isAdmin: boolean
  onAct: (file: OrderFileRow, action: 'delete' | 'restore' | 'rollback' | 'confirm_version' | 'void_version' | 'unlink_shared') => Promise<void>
  scopeOptions?: OrderFileScopeOption[]
  linkedRefs?: Array<{ componentId: string; fileId: string }>
  onSaveShared?: (file: OrderFileRow, selectedIds: string[], linkedRefs: Array<{ componentId: string; fileId: string }>) => Promise<boolean>
  previousVersion?: number | null
  onRefresh?: () => Promise<void>
}) {
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkSelected, setLinkSelected] = useState<Set<string>>(new Set())
  const [linkSaving, setLinkSaving] = useState(false)
  const deleted = Boolean(file.deletedAt)
  return (
    <div className={`flex flex-wrap items-center gap-3 ${deleted ? 'opacity-50' : ''}`}>
      {isPreviewableImage(file.mimeType) && !deleted ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/order-files/${file.id}/download`} alt={file.fileName} className="size-12 rounded border object-cover" loading="lazy" />
      ) : (
        <div className="flex size-12 items-center justify-center rounded border text-[10px] font-medium uppercase text-muted-foreground">
          {file.fileName.split('.').pop()?.slice(0, 4) || 'FILE'}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{file.fileName}</span>
          <Badge variant="secondary">类别：{ORDER_FILE_CATEGORY_LABELS[file.category]}</Badge>
          <Badge variant={file.isCurrent && !deleted ? 'default' : 'outline'}>v{file.version}</Badge>
          {file.category==='artwork' && <Badge variant={file.versionStatus==='confirmed'?'default':file.versionStatus==='draft'?'secondary':'destructive'}>{file.versionStatus==='confirmed'?'确认生产版':file.versionStatus==='draft'?'草稿待确认':'已作废'}</Badge>}
          {file.isReference && <Badge variant="outline">共用引用{file.sourceOrderCode ? `（来源 ${file.sourceOrderCode}）` : '（同一文件）'}</Badge>}
          {deleted && <Badge variant="destructive">已删除</Badge>}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatFileSize(file.sizeBytes)}
          {file.productName && <> · {file.productName}</>}
          {file.componentLabel && <> · {file.componentLabel}</>}
          {!file.componentId && <> · 未归属/整单</>}
          {file.uploadedByName && <> · {file.uploadedByName}</>}
          <> · {file.createdAt.slice(0, 16).replace('T', ' ')}</>
          {file.note && <> · {file.note}</>}
          {file.changeNote && <> · 更新说明：{file.changeNote}</>}
          {file.confirmedBy && <> · 客户确认：{file.confirmedBy} {file.confirmedAt?.slice(0,16).replace('T',' ')}</>}
          {file.externalSourceUrl && <> · 源文件登记：{file.externalSourceUrl}</>}
        </p>
        {file.diffSummary && file.diffSummary.length > 0 && (
          <ul className="mt-1 list-disc pl-4 text-[11px] text-muted-foreground">
            {file.diffSummary.map((d, i) => <li key={i}>{d.label}：{d.detail}</li>)}
          </ul>
        )}
        {!deleted && file.category === 'artwork' && file.diffSummary?.some((d) => d.kind === 'diff_failed') && (
          <Button size="sm" variant="outline" className="mt-1" onClick={() => void (async () => {
            try {
              const res = await fetch(`/api/order-files/${file.id}/recompute-diff`, { method: 'POST' })
              const data = await res.json().catch(() => null) as { ok?: boolean; error?: string; diffFailed?: boolean } | null
              if (!res.ok || !data?.ok) throw new Error(data?.error ?? `重新对比失败（HTTP ${res.status}）`)
              if (data.diffFailed) toast.warning('重新对比仍失败，已标注待重试，文件本身不受影响')
              else toast.success('重新对比完成，差异清单已更新')
              await onRefresh?.()
            } catch (e) { toast.error(e instanceof Error ? e.message : '重新对比失败') }
          })()}>重新对比</Button>
        )}
        {file.aiChangeSummary && <p className="mt-1 whitespace-pre-wrap text-[11px] text-muted-foreground">{file.aiChangeSummary}</p>}
        {scopeOptions.length > 1 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            关联范围：{linkedRefs.length > 0 ? linkedRefs.map((r) => { const o = scopeOptions.find((x) => x.componentId === r.componentId); return o ? `${o.productName ?? '游戏'}·${o.label}` : r.componentId }).join('、') : '仅本处'}
            {isAdmin && onSaveShared && !deleted ? '（点右侧「设置关联」在窗口中勾选，确认保存/取消不保存）' : ''}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!deleted && (
          <>
            <FilePreviewButton
              src={`/api/order-files/${file.id}/download`}
              downloadSrc={`/api/order-files/${file.id}/download?download=1`}
              fileName={file.fileName}
              mimeType={file.mimeType}
            />
            <Button size="sm" variant="outline" asChild>
              <a href={`/api/order-files/${file.id}/download?download=1`}>
                <Download className="size-3.5" /> 下载
              </a>
            </Button>
          </>
        )}
{!deleted && file.category==='artwork' && /\.(pdf|ai)$/i.test(file.fileName) && (
          <VersionAnnotationDialog
            file={file}
            isAdmin={isAdmin}
            previousVersion={previousVersion}
            label={previousVersion != null ? `对比 v${previousVersion}→v${file.version} / 查看批注` : '版本批注（首版）'}
          />
        )}
        {isAdmin && !deleted && file.category==='artwork' && file.versionStatus==='draft' && (
          <Button size="sm" variant="outline" onClick={() => void onAct(file, 'confirm_version')}>客户确认生产版</Button>
        )}
        {isAdmin && !deleted && file.category==='artwork' && file.versionStatus!=='void' && !file.isCurrent && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'void_version')}>作废</Button>
        )}
        {isAdmin && !deleted && !file.isCurrent && file.versionStatus!=='void' && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'rollback')}>
            <RotateCcw className="size-3.5" /> 设为当前版
          </Button>
        )}
        {isAdmin && !deleted && scopeOptions.length > 1 && onSaveShared && (
          <Button size="sm" variant="outline" onClick={() => { setLinkSelected(new Set(linkedRefs.map((r) => r.componentId))); setLinkOpen(true) }}>设置关联</Button>
        )}
        {isAdmin && !deleted && file.isReference && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'unlink_shared')}>取消关联</Button>
        )}
        {isAdmin && !deleted && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'delete')}>
            <Trash2 className="size-3.5" /> 删除
          </Button>
        )}
        {isAdmin && deleted && (
          <Button size="sm" variant="ghost" onClick={() => void onAct(file, 'restore')}>
            <Undo2 className="size-3.5" /> 恢复
          </Button>
        )}
      </div>
      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>设置关联（游戏/部件）</DialogTitle>
            <DialogDescription>「{file.fileName}」共用关联到勾选的游戏/部件，只存一份文件，各处显示同一版本；取消勾选已关联处将解除该处关联，实体文件保留。点取消不保存。</DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-2 overflow-auto">
            {scopeOptions.map((o) => (
              <label key={o.componentId} className="flex items-center gap-2 rounded border px-3 py-2 text-sm">
                <input type="checkbox" checked={linkSelected.has(o.componentId)} disabled={o.componentId === file.componentId}
                  onChange={(e) => setLinkSelected((prev) => { const n = new Set(prev); if (e.target.checked) n.add(o.componentId); else n.delete(o.componentId); return n })} />
                <span>{o.productName ?? '游戏'} · {o.label}{o.componentId === file.componentId ? '（文件所在处）' : ''}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">影响范围：确认后勾选处立即显示此文件并消除对应缺失提示；未勾选的已关联处解除关联。</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkOpen(false)}>取消</Button>
            <Button disabled={linkSaving} onClick={async () => { if (!onSaveShared) return; setLinkSaving(true); const ok = await onSaveShared(file, [...linkSelected], linkedRefs); setLinkSaving(false); if (ok) setLinkOpen(false) }}>确认保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
