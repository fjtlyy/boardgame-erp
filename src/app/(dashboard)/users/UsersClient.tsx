'use client'

import { useState, useTransition } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { generateTempPassword, USER_ROLE_LABELS } from '@/lib/user-account'
import type { UserAccountRow } from '@/server/users'

import {
  changeOwnPasswordAction,
  createAccountAction,
  resetPasswordAction,
  setActiveAction,
  setRoleAction,
} from './actions'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

function fmt(v: string | null): string {
  return v ? v.slice(0, 16).replace('T', ' ') : '—'
}

export function UsersClient({
  users,
  meId,
}: {
  users: UserAccountRow[]
  meId: string
}) {
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState('staff')
  const [resetId, setResetId] = useState<string | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string) => {
    setMessage(null)
    setError(null)
    startTransition(async () => {
      const res = await fn()
      if (res.ok) setMessage(okMsg)
      else setError(res.error ?? '操作失败')
    })
  }

  return (
    <div className="space-y-6">
      {message && (
        <p className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm">
          {message}
        </p>
      )}
      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          {error}
        </p>
      )}

      <section className="rounded-md border p-4 space-y-3">
        <h2 className="font-medium">新建账号</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">用户名</span>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="block w-48"
              placeholder="如 cherry"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">初始密码（至少 10 位）</span>
            <span className="flex gap-2">
              <Input
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="block w-56"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setPassword(generateTempPassword())}
              >
                生成临时密码
              </Button>
            </span>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">角色</span>
            <select
              className={`${selectClass} block`}
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              <option value="staff">员工</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              run(async () => {
                const res = await createAccountAction({ username, password, role })
                if (res.ok) {
                  setUsername('')
                  setPassword('')
                }
                return res
              }, '账号已创建。临时密码只显示这一次，请转交本人并提醒改密码。')
            }
          >
            创建账号
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          员工看不到报价利润、应收应付、退税、账号管理与操作日志；管理员全部可见。
        </p>
      </section>

      <section className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50 text-left">
              <th className="px-3 py-2 font-medium">用户名</th>
              <th className="px-3 py-2 font-medium">角色</th>
              <th className="px-3 py-2 font-medium">状态</th>
              <th className="px-3 py-2 font-medium">创建时间</th>
              <th className="px-3 py-2 font-medium">最近登录</th>
              <th className="px-3 py-2 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-b align-top last:border-0">
                <td className="px-3 py-2 font-medium">
                  {u.username}
                  {u.id === meId && (
                    <span className="ml-2 text-xs text-muted-foreground">（我）</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <select
                    className={selectClass}
                    value={u.role}
                    disabled={pending || u.id === meId}
                    title={u.id === meId ? '不能改自己的角色' : '改角色'}
                    onChange={(e) =>
                      run(
                        () => setRoleAction(u.id, e.target.value),
                        `${u.username} 角色已改为${USER_ROLE_LABELS[e.target.value as 'admin' | 'staff']}`,
                      )
                    }
                  >
                    <option value="staff">员工</option>
                    <option value="admin">管理员</option>
                  </select>
                </td>
                <td className="px-3 py-2">
                  {u.active ? (
                    <span>在用</span>
                  ) : (
                    <span className="text-destructive">
                      已停用{u.disabledAt ? `（${fmt(u.disabledAt)}）` : ''}
                    </span>
                  )}
                  {u.lockedUntil && new Date(u.lockedUntil) > new Date() && (
                    <span className="block text-xs text-muted-foreground">
                      登录锁定至 {fmt(u.lockedUntil)}
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                  {fmt(u.createdAt)}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                  {fmt(u.lastLoginAt)}
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        setResetId(resetId === u.id ? null : u.id)
                        setResetPassword(generateTempPassword())
                      }}
                    >
                      重置密码
                    </Button>
                    {u.active ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending || u.id === meId}
                        title={u.id === meId ? '不能停用自己' : '停用后不能登录、现有会话失效'}
                        onClick={() =>
                          run(
                            () => setActiveAction(u.id, false),
                            `${u.username} 已停用，现有会话已失效`,
                          )
                        }
                      >
                        停用账号
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          run(() => setActiveAction(u.id, true), `${u.username} 已启用`)
                        }
                      >
                        启用账号
                      </Button>
                    )}
                  </div>
                  {resetId === u.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input
                        value={resetPassword}
                        onChange={(e) => setResetPassword(e.target.value)}
                        className="w-56"
                        aria-label="新临时密码"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={pending}
                        onClick={() =>
                          run(async () => {
                            const res = await resetPasswordAction(u.id, resetPassword)
                            if (res.ok) setResetId(null)
                            return res
                          }, `${u.username} 密码已重置，旧会话已失效。临时密码只显示这一次，请转交本人。`)
                        }
                      >
                        确认重置
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-md border p-4 space-y-3">
        <h2 className="font-medium">修改我的密码</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">旧密码</span>
            <Input
              type="password"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              className="block w-56"
              autoComplete="current-password"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">新密码（至少 10 位）</span>
            <Input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="block w-56"
              autoComplete="new-password"
            />
          </label>
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              run(async () => {
                const res = await changeOwnPasswordAction({ oldPassword, newPassword })
                if (res.ok) {
                  setOldPassword('')
                  setNewPassword('')
                }
                return res
              }, '密码已修改，其他设备会话已失效')
            }
          >
            修改密码
          </Button>
        </div>
      </section>
    </div>
  )
}
