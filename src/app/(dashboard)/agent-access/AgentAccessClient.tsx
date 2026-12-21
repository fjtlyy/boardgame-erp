'use client'

import { useState, useTransition } from 'react'

import { AGENT_SCOPE_LABELS, type AgentScope } from '@/lib/agent-mcp'
import type { AgentConfirmationRow, AgentTokenRow } from '@/server/agent-mcp'

import {
  createAgentTokenAction,
  decideConfirmationAction,
  rotateAgentTokenAction,
  setAgentTokenDisabledAction,
} from './actions'

const SCOPES: AgentScope[] = ['read', 'create', 'modify']

export function AgentAccessClient({
  tokens,
  confirmations,
  owners,
}: {
  tokens: AgentTokenRow[]
  confirmations: AgentConfirmationRow[]
  owners: Array<{ id: string; username: string; role: string }>
}) {
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState('')
  const [ownerId, setOwnerId] = useState(owners[0]?.id ?? '')
  const [scopes, setScopes] = useState<AgentScope[]>(['read', 'create'])
  const [expiresAt, setExpiresAt] = useState('')
  const [freshToken, setFreshToken] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  function run(fn: () => Promise<{ ok: boolean; error?: string; token?: string }>) {
    startTransition(async () => {
      const res = await fn()
      if (res.ok) {
        setMessage('操作成功')
        if (res.token) setFreshToken(res.token)
      } else {
        setMessage(res.error ?? '操作失败')
      }
    })
  }

  const pendingConfirmations = confirmations.filter((c) => c.status === 'pending')
  const doneConfirmations = confirmations.filter((c) => c.status !== 'pending').slice(0, 20)

  return (
    <div className="space-y-8">
      {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      {freshToken ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm dark:bg-amber-950">
          <p className="font-medium">新令牌只显示这一次，请当场复制交给对应智能体：</p>
          <code className="mt-2 block break-all rounded bg-background p-2">{freshToken}</code>
        </div>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">生成智能体令牌</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            智能体名称
            <input
              className="mt-1 block rounded-md border px-2 py-1.5"
              placeholder="如 Muse-小王 / Grok-老板"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-sm">
            归属员工
            <select
              className="mt-1 block rounded-md border px-2 py-1.5"
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
            >
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.username}（{o.role === 'admin' ? '管理员' : '员工'}）
                </option>
              ))}
            </select>
          </label>
          <fieldset className="text-sm">
            <legend>权限</legend>
            <div className="mt-1 flex gap-3">
              {SCOPES.map((scope) => (
                <label key={scope} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={scopes.includes(scope)}
                    onChange={(e) =>
                      setScopes((prev) =>
                        e.target.checked ? [...prev, scope] : prev.filter((s) => s !== scope),
                      )
                    }
                  />
                  {AGENT_SCOPE_LABELS[scope]}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="text-sm">
            过期日期（可选）
            <input
              type="date"
              className="mt-1 block rounded-md border px-2 py-1.5"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={pending || !name.trim() || !ownerId || scopes.length === 0}
            className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            onClick={() =>
              run(() =>
                createAgentTokenAction({
                  name,
                  ownerUserId: ownerId,
                  scopes,
                  expiresAt: expiresAt ? `${expiresAt}T23:59:59+08:00` : null,
                }),
              )
            }
          >
            生成令牌
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">已有令牌</h2>
        {tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">还没有令牌，先在上方给第一个智能体生成。</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <span className="font-medium">{t.name}</span>
                <span className="text-muted-foreground">
                  归属 {t.ownerUsername} · {t.scopes.map((s) => AGENT_SCOPE_LABELS[s]).join('/')} ·{' '}
                  {t.tokenPrefix}
                  {t.disabledAt ? ' · 已停用' : ''}
                  {t.expiresAt ? ` · 过期 ${t.expiresAt.slice(0, 10)}` : ''}
                  {t.lastUsedAt ? ` · 最近使用 ${t.lastUsedAt.slice(0, 16)}` : ' · 未使用'}
                </span>
                <span className="ml-auto flex gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    className="rounded-md border px-3 py-1"
                    onClick={() => run(() => rotateAgentTokenAction(t.id))}
                  >
                    轮换令牌
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    className="rounded-md border px-3 py-1"
                    onClick={() => run(() => setAgentTokenDisabledAction(t.id, !t.disabledAt))}
                  >
                    {t.disabledAt ? '启用' : '停用'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">待确认单（{pendingConfirmations.length}）</h2>
        {pendingConfirmations.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            智能体提交创建/修改后会出现在这里，人确认后才执行。
          </p>
        ) : (
          <ul className="space-y-3">
            {pendingConfirmations.map((c) => (
              <li key={c.id} className="rounded-md border p-3 text-sm">
                <p className="font-medium">{c.summary}</p>
                <p className="mt-1 text-muted-foreground">
                  归属 {c.ownerUsername} · {c.createdAt.slice(0, 16)} · 单号 {c.id}
                </p>
                <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted p-2 text-xs">
                  {JSON.stringify(c.payload, null, 2)}
                </pre>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    className="rounded-md bg-primary px-4 py-1.5 text-primary-foreground"
                    onClick={() => run(() => decideConfirmationAction(c.id, true))}
                  >
                    确认执行
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    className="rounded-md border px-4 py-1.5"
                    onClick={() => run(() => decideConfirmationAction(c.id, false))}
                  >
                    拒绝
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {doneConfirmations.length ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">已处理记录</summary>
            <ul className="mt-2 space-y-1">
              {doneConfirmations.map((c) => (
                <li key={c.id}>
                  [{c.status}] {c.summary}
                  {c.result?.message ? ` — ${String(c.result.message)}` : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </div>
  )
}
