'use client'

import { useState, useTransition } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { changeOwnPasswordAction } from '../users/actions'

export function ChangePasswordClient() {
  const [pending, startTransition] = useTransition()
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  return (
    <section className="rounded-md border p-4 space-y-3">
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
          onClick={() => {
            setMessage(null)
            setError(null)
            startTransition(async () => {
              const res = await changeOwnPasswordAction({ oldPassword, newPassword })
              if (res.ok) {
                setOldPassword('')
                setNewPassword('')
                setMessage('密码已修改，其他设备会话已失效')
              } else {
                setError(res.error)
              }
            })
          }}
        >
          修改密码
        </Button>
      </div>
    </section>
  )
}
