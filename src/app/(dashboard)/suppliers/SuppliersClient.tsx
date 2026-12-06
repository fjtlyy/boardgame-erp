'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Archive, ArchiveRestore, Pencil, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StarRating } from '@/components/forms/StarRating'
import { SupplierFormDialog } from '@/components/forms/SupplierFormDialog'
import { archiveSupplier, restoreSupplier } from '@/server/suppliers'
import {
  SUPPLIER_CATEGORIES,
  SUPPLIER_CATEGORY_LABEL,
  type Supplier,
  type SupplierCategory,
} from '@/server/supplier-meta'

export function SuppliersClient({ suppliers }: { suppliers: Supplier[] }) {
  const router = useRouter()
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<SupplierCategory | '__all__'>('__all__')
  const [showInactive, setShowInactive] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return suppliers.filter((s) => {
      if (!showInactive && !s.active) return false
      if (categoryFilter !== '__all__' && s.category !== categoryFilter) return false
      if (!q) return true
      return (
        s.code.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.capabilities.some((c) => c.toLowerCase().includes(q)) ||
        (s.contactPerson?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [suppliers, search, showInactive, categoryFilter])

  const activeCount = suppliers.filter((s) => s.active).length
  const inactiveCount = suppliers.length - activeCount

  async function toggleActive(s: Supplier) {
    setBusyId(s.id)
    try {
      const r = s.active ? await archiveSupplier(s.id) : await restoreSupplier(s.id)
      if (!r.ok) {
        toast.error(s.active ? '停用失败' : '恢复失败', {
          description: r.errors.map((e) => e.message).join('\n'),
        })
        return
      }
      toast.success(s.active ? '供应商已停用' : '供应商已恢复')
      router.refresh()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <CardTitle className="text-base">供应商列表</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索 编码 / 名称 / 能力 / 联系人"
              className="pl-7 h-8 w-72"
            />
          </div>
          <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v as typeof categoryFilter)}>
            <SelectTrigger size="sm" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部类目</SelectItem>
              {SUPPLIER_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {SUPPLIER_CATEGORY_LABEL[c]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant={showInactive ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setShowInactive((v) => !v)}
          >
            {showInactive ? `含已停用 (${inactiveCount})` : `仅显示启用 (${activeCount})`}
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> 新建供应商
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <div className="border border-dashed rounded-md py-16 text-center text-sm text-muted-foreground">
            {search || categoryFilter !== '__all__' ? '未找到匹配的供应商' : '暂无供应商，点击右上角 “新建供应商” 开始'}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>编码</TableHead>
                <TableHead>名称</TableHead>
                <TableHead>类目</TableHead>
                <TableHead>能力</TableHead>
                <TableHead>评级</TableHead>
                <TableHead>联系人</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((s) => (
                <TableRow key={s.id} className={s.active ? '' : 'opacity-50'}>
                  <TableCell className="font-mono text-xs">{s.code}</TableCell>
                  <TableCell className="font-medium max-w-[200px] truncate">{s.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{SUPPLIER_CATEGORY_LABEL[s.category]}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1 max-w-[280px]">
                      {s.capabilities.slice(0, 4).map((c) => (
                        <Badge key={c} variant="secondary" className="text-xs">
                          {c}
                        </Badge>
                      ))}
                      {s.capabilities.length > 4 && (
                        <Badge variant="secondary" className="text-xs">+{s.capabilities.length - 4}</Badge>
                      )}
                      {s.capabilities.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                    </div>
                  </TableCell>
                  <TableCell>
                    {s.rating ? <StarRating value={s.rating} readOnly size={14} /> : <span className="text-xs text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="text-xs">
                    {s.contactPerson && <div>{s.contactPerson}</div>}
                    <div className="text-muted-foreground">{s.country ?? ''} {s.phone ?? ''}</div>
                  </TableCell>
                  <TableCell>
                    {s.active ? (
                      <Badge variant="success">启用</Badge>
                    ) : (
                      <Badge variant="secondary">已停用</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" onClick={() => setEditing(s)} title="编辑">
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busyId === s.id}
                      onClick={() => toggleActive(s)}
                      title={s.active ? '停用' : '恢复'}
                    >
                      {s.active ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {creating && (
        <SupplierFormDialog onClose={() => setCreating(false)} onSaved={() => router.refresh()} />
      )}
      {editing && (
        <SupplierFormDialog
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => router.refresh()}
        />
      )}
    </Card>
  )
}
