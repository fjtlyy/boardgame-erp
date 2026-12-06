'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Archive, ArchiveRestore, Pencil, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CustomerFormDialog } from '@/components/forms/CustomerFormDialog'
import { archiveCustomer, restoreCustomer, type Customer } from '@/server/customers'

export function CustomersClient({ customers }: { customers: Customer[] }) {
  const router = useRouter()
  const [search, setSearch] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Customer | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return customers.filter((c) => {
      if (!showInactive && !c.active) return false
      if (!q) return true
      return (
        c.code.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.contactPerson?.toLowerCase().includes(q) ?? false) ||
        (c.country?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [customers, search, showInactive])

  const activeCount = customers.filter((c) => c.active).length
  const inactiveCount = customers.length - activeCount

  async function toggleActive(c: Customer) {
    setBusyId(c.id)
    try {
      const r = c.active ? await archiveCustomer(c.id) : await restoreCustomer(c.id)
      if (!r.ok) {
        toast.error(c.active ? '停用失败' : '恢复失败', {
          description: r.errors.map((e) => e.message).join('\n'),
        })
        return
      }
      toast.success(c.active ? '客户已停用' : '客户已恢复')
      router.refresh()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <CardTitle className="text-base">客户列表</CardTitle>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索 编码 / 名称 / 联系人 / 国家"
              className="pl-7 h-8 w-72"
            />
          </div>
          <Button
            variant={showInactive ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setShowInactive((v) => !v)}
            title="显示已停用客户"
          >
            {showInactive ? `含已停用 (${inactiveCount})` : `仅显示启用 (${activeCount})`}
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> 新建客户
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <div className="border border-dashed rounded-md py-16 text-center text-sm text-muted-foreground">
            {search ? '未找到匹配的客户' : '暂无客户，点击右上角 “新建客户” 开始'}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>编码</TableHead>
                <TableHead>名称</TableHead>
                <TableHead>联系人</TableHead>
                <TableHead>电话 / 邮箱</TableHead>
                <TableHead>国家</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((c) => (
                <TableRow key={c.id} className={c.active ? '' : 'opacity-50'}>
                  <TableCell className="font-mono text-xs">{c.code}</TableCell>
                  <TableCell className="font-medium max-w-[260px] truncate">{c.name}</TableCell>
                  <TableCell>{c.contactPerson ?? '—'}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {c.phone && <div>{c.phone}</div>}
                    {c.email && <div>{c.email}</div>}
                    {!c.phone && !c.email && '—'}
                  </TableCell>
                  <TableCell>{c.country ?? '—'}</TableCell>
                  <TableCell>
                    {c.active ? (
                      <Badge variant="success">启用</Badge>
                    ) : (
                      <Badge variant="secondary">已停用</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" onClick={() => setEditing(c)} title="编辑">
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busyId === c.id}
                      onClick={() => toggleActive(c)}
                      title={c.active ? '停用' : '恢复'}
                    >
                      {c.active ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {creating && (
        <CustomerFormDialog
          onClose={() => setCreating(false)}
          onSaved={() => router.refresh()}
        />
      )}
      {editing && (
        <CustomerFormDialog
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => router.refresh()}
        />
      )}
    </Card>
  )
}
