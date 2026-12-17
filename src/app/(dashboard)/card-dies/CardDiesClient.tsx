'use client'

import { useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { DieMatchHint } from '@/components/die-match-hint'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { CardDieRow } from '@/server/card-dies'

export function CardDiesClient({
  dies,
  migrated,
  isAdmin,
}: {
  dies: CardDieRow[]
  migrated: boolean
  isAdmin: boolean
}) {
  const router = useRouter()
  const [querySize, setQuerySize] = useState('')
  const [keyword, setKeyword] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [form, setForm] = useState({ id: '', model: '', note: '', active: true })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return dies.filter(
      (d) =>
        (showInactive || d.active) &&
        (!kw ||
          d.model.toLowerCase().includes(kw) ||
          `${d.widthMm}x${d.heightMm}`.includes(kw) ||
          d.note.includes(keyword.trim())),
    )
  }, [dies, keyword, showInactive])

  async function post(body: unknown) {
    setBusy(true)
    setMessage('')
    try {
      const r = await fetch('/api/card-dies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const j = (await r.json()) as { ok?: boolean; error?: string }
      if (!j.ok) throw new Error(j.error ?? '保存失败')
      setMessage('已保存')
      setForm({ id: '', model: '', note: '', active: true })
      router.refresh()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function importFile(file: File) {
    setBusy(true)
    setMessage('')
    try {
      const fd = new FormData()
      fd.set('file', file)
      const r = await fetch('/api/card-dies', { method: 'POST', body: fd })
      const j = (await r.json()) as { ok?: boolean; error?: string; imported?: number }
      if (!j.ok) throw new Error(j.error ?? '导入失败')
      setMessage(`导入更新完成：${j.imported} 条刀模`)
      router.refresh()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '导入失败')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="space-y-6">
      {!migrated && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          刀模表还没迁移（0039），当前只读显示种子清单；部署迁移后可维护。
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">卡牌尺寸查刀模</CardTitle>
          <CardDescription>
            输入宽x高（mm），如 63x88。有现成刀模绿色列出全部型号；没有则黄色显示前后最接近的两个尺寸。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="die-size" className="text-xs">卡牌尺寸 (mm)</Label>
              <Input
                id="die-size"
                value={querySize}
                onChange={(e) => setQuerySize(e.target.value)}
                placeholder="63x88"
                className="w-44"
              />
            </div>
            {['63x88', '70x120', '57x87'].map((s) => (
              <Button key={s} type="button" variant="outline" size="sm" onClick={() => setQuerySize(s)}>
                {s}
              </Button>
            ))}
          </div>
          <DieMatchHint sizeText={querySize} />
        </CardContent>
      </Card>

      {isAdmin && migrated && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{form.id ? '编辑刀模' : '新增刀模'}</CardTitle>
            <CardDescription>
              型号如 63X88R3进口刀2把，宽高圆角自动解析；也可导入 Excel/CSV 清单批量更新（去重 upsert）。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="die-model" className="text-xs">型号</Label>
                <Input
                  id="die-model"
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="63X88R3"
                  className="w-56"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="die-note" className="text-xs">备注（留空按型号解析）</Label>
                <Input
                  id="die-note"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  className="w-56"
                />
              </div>
              <label className="flex items-center gap-2 text-sm pb-2">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) => setForm({ ...form, active: e.target.checked })}
                />
                启用
              </label>
              <Button
                type="button"
                disabled={busy || !form.model.trim()}
                onClick={() =>
                  post({
                    id: form.id || undefined,
                    model: form.model,
                    note: form.note || undefined,
                    active: form.active,
                  })
                }
              >
                {form.id ? '保存修改' : '新增'}
              </Button>
              {form.id && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setForm({ id: '', model: '', note: '', active: true })}
                >
                  取消编辑
                </Button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void importFile(f)
                }}
              />
              <Button type="button" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
                导入 Excel/CSV 更新
              </Button>
            </div>
            {message && <div className="text-sm text-muted-foreground">{message}</div>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">已有刀模清单（{filtered.length} 条）</CardTitle>
          <CardDescription>按型号/尺寸/备注搜索；停用的刀模不参与匹配。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="die-kw" className="text-xs">搜索</Label>
              <Input
                id="die-kw"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="如 63X88 / 进口 / R3"
                className="w-64"
              />
            </div>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
              显示已停用
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4">型号</th>
                  <th className="py-2 pr-4">宽x高 (mm)</th>
                  <th className="py-2 pr-4">圆角</th>
                  <th className="py-2 pr-4">备注</th>
                  <th className="py-2 pr-4">状态</th>
                  {isAdmin && migrated && <th className="py-2">操作</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map((d) => (
                  <tr key={d.id} className="border-b last:border-0">
                    <td className="py-2 pr-4 font-medium">{d.model}</td>
                    <td className="py-2 pr-4">{d.widthMm}x{d.heightMm}</td>
                    <td className="py-2 pr-4">{d.cornerRadiusMm != null ? `R${d.cornerRadiusMm}` : '—'}</td>
                    <td className="py-2 pr-4 text-muted-foreground">{d.note || '—'}</td>
                    <td className="py-2 pr-4">
                      <Badge variant={d.active ? 'default' : 'secondary'}>
                        {d.active ? '启用' : '已停用'}
                      </Badge>
                    </td>
                    {isAdmin && migrated && (
                      <td className="py-2 whitespace-nowrap">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setForm({ id: d.id, model: d.model, note: d.note, active: d.active })
                          }
                        >
                          编辑
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => post({ id: d.id, model: d.model, note: d.note, active: !d.active })}
                        >
                          {d.active ? '停用' : '启用'}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <div className="py-8 text-center text-sm text-muted-foreground">
                没有符合的刀模。换个关键词，或在上方新增/导入清单。
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
