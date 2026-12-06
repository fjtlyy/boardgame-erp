'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { Customer } from '@/server/customers'
import {
  createPaperCustomerPrefixRule,
  deletePaperCustomerPrefixRule,
  type PaperCustomerPrefixRule,
} from '@/server/paper-orders'

export function PrefixRulesClient({
  rules,
  customers,
}: {
  rules: PaperCustomerPrefixRule[]
  customers: Customer[]
}) {
  const router = useRouter()
  const [prefix, setPrefix] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  async function handleAdd() {
    if (!prefix.trim() || !customerId) {
      toast.error('请填写前缀并选择客户')
      return
    }
    setAdding(true)
    try {
      const r = await createPaperCustomerPrefixRule({ prefix, customerId })
      if (!r.ok) {
        toast.error('添加失败', { description: r.errors.map((e) => e.message).join('\n') })
        return
      }
      toast.success('规则已添加')
      setPrefix('')
      setCustomerId('')
      router.refresh()
    } finally {
      setAdding(false)
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id)
    try {
      const r = await deletePaperCustomerPrefixRule(id)
      if (!r.ok) {
        toast.error(r.error ?? '删除失败')
        return
      }
      toast.success('已删除')
      router.refresh()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">添加规则</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1 flex-1 min-w-[160px]">
            <Label>版号前缀</Label>
            <Input
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="如 OBG pack"
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[160px]">
            <Label>客户</Label>
            <Select value={customerId} onValueChange={setCustomerId}>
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
          <Button onClick={handleAdd} disabled={adding}>
            <Plus className="size-4" /> 添加
          </Button>
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>前缀</TableHead>
              <TableHead>客户</TableHead>
              <TableHead>备注</TableHead>
              <TableHead className="w-16" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                  暂无规则
                </TableCell>
              </TableRow>
            ) : (
              rules.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-sm">{r.prefix}</TableCell>
                  <TableCell>
                    {r.customerName}
                    <span className="text-xs text-muted-foreground ml-1">({r.customerCode})</span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.notes ?? '—'}</TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busyId === r.id}
                      onClick={() => handleDelete(r.id)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}
