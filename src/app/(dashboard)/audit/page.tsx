import Link from 'next/link'

import { FirstUseGuide } from '@/components/first-use-guide'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  AUDIT_SOURCE_LABELS,
  summarizeAuditDiff,
  type AuditAction,
  type AuditEntityType,
  type AuditSource,
} from '@/lib/entity-audit'
import { getAdminUser } from '@/server/auth'
import { listEntityAudit } from '@/server/entity-audit'
import { listAuditActors } from '@/server/users'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const PAGE_SIZE = 50

/**
 * 通用审计（仅管理员，迁移 0049）：订单/子合同/发货/收付款/发票/退税/
 * 主数据/报价等变更的 before→after diff，含人工/AI/文件导入/系统自动来源。
 * 普通员工只看到无权限提示，不泄露金额与变更内容。
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">操作日志</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          操作日志含金额等敏感变更，仅管理员可见。如需查看请联系管理员。
        </p>
      </main>
    )
  }

  const sp = await searchParams
  const get = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '')
  const entityParam = get('entity')
  const entityType = (Object.keys(AUDIT_ENTITY_LABELS) as AuditEntityType[]).includes(
    entityParam as AuditEntityType,
  )
    ? (entityParam as AuditEntityType)
    : null
  const sourceParam = get('source')
  const source = (Object.keys(AUDIT_SOURCE_LABELS) as AuditSource[]).includes(
    sourceParam as AuditSource,
  )
    ? (sourceParam as AuditSource)
    : null
  const keyword = get('keyword') || null
  const actorId = get('actor') || null
  const actionParam = get('action')
  const action = (Object.keys(AUDIT_ACTION_LABELS) as AuditAction[]).includes(
    actionParam as AuditAction,
  )
    ? (actionParam as AuditAction)
    : null
  const fromDate = get('from') || null
  const toDate = get('to') || null
  const actors = await listAuditActors()
  const page = Math.max(1, Number.parseInt(get('page') || '1', 10) || 1)

  const data = await listEntityAudit({
    entityType,
    source,
    keyword,
    actorId,
    action,
    from: fromDate ? `${fromDate}T00:00:00+08:00` : null,
    to: toDate ? `${toDate}T00:00:00+08:00` : null,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  })
  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))
  const pageHref = (p: number) => {
    const qs = new URLSearchParams(
      Object.entries({
        entity: entityType ?? '',
        source: source ?? '',
        keyword: keyword ?? '',
        actor: actorId ?? '',
        action: action ?? '',
        from: fromDate ?? '',
        to: toDate ?? '',
        page: String(p),
      }).filter(([, v]) => v),
    ).toString()
    return `/audit${qs ? `?${qs}` : ''}`
  }

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">操作日志</h1>
        <p className="text-sm text-muted-foreground">
          仅管理员可见。订单、子合同、发货、收付款、进项发票、退税、客户/供应商/商品库、
          字典、订单文件、报价的每次新建/修改/删除都与业务写同事务记录：
          谁改的、经人工/AI/文件导入/系统自动、改了哪些字段、原来是什么。
          账号新建/重置/停用/改角色/改密也记在这里（密码值不入日志）。税号等敏感值只存掩码，大 BOM 只存摘要（套数在 componentsSummary 里可见）。登录/登出与只读查询不记日志。
        </p>
      </div>

      <FirstUseGuide
        title="操作日志怎么查"
        intro="操作日志从迁移 0049 部署后开始记录，之前的历史变更不会补录；本页为空通常就是还没产生新变更。"
        steps={[
          '按操作人、实体（模块）、动作、来源、日期筛选，或用关键词搜订单号/实体名/操作人。',
          '问 AI「这个订单最近谁改了什么」可直接看某订单全链变更（仅管理员）。',
          'AI 来源的行可与 AI 行动日志对照：那边记原话与确认卡，这边记实体 diff。',
        ]}
        emptyReason={
          data.migrationMissing
            ? '操作日志表还没迁移（0049）：请先部署迁移，之后的新变更才会开始记录；迁移前业务不受影响，只是没有审计行。'
            : data.total === 0 && !entityType && !source && !keyword
              ? '暂无操作日志：审计从 0049 部署后开始记录，部署后改一单订单或新建一条记录，这里就会出现。'
              : data.total === 0
                ? '当前筛选下没有操作日志，换个实体/来源/关键词再试。'
                : undefined
        }
        actions={[{ href: '/orders', label: '去订单列表' }]}
        defaultOpen={data.total === 0}
      />

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">实体</span>
          <select name="entity" className={`${selectClass} block`} defaultValue={entityType ?? ''}>
            <option value="">全部实体</option>
            {(Object.keys(AUDIT_ENTITY_LABELS) as AuditEntityType[]).map((t) => (
              <option key={t} value={t}>
                {AUDIT_ENTITY_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">来源</span>
          <select name="source" className={`${selectClass} block`} defaultValue={source ?? ''}>
            <option value="">全部来源</option>
            {(Object.keys(AUDIT_SOURCE_LABELS) as AuditSource[]).map((src) => (
              <option key={src} value={src}>
                {AUDIT_SOURCE_LABELS[src]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">操作人</span>
          <select name="actor" className={`${selectClass} block`} defaultValue={actorId ?? ''}>
            <option value="">全部操作人</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.username}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">动作</span>
          <select name="action" className={`${selectClass} block`} defaultValue={action ?? ''}>
            <option value="">全部动作</option>
            {(Object.keys(AUDIT_ACTION_LABELS) as AuditAction[]).map((a) => (
              <option key={a} value={a}>
                {AUDIT_ACTION_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">从（日期）</span>
          <Input type="date" name="from" defaultValue={fromDate ?? ''} className="block w-40" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">到（不含当日，选次日）</span>
          <Input type="date" name="to" defaultValue={toDate ?? ''} className="block w-40" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">关键词（订单号/实体/操作人）</span>
          <Input name="keyword" defaultValue={keyword ?? ''} className="block w-64" />
        </label>
        <Button type="submit" variant="outline">
          筛选
        </Button>
        <span className="text-sm text-muted-foreground">共 {data.total} 条</span>
      </form>

      {data.items.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-3 py-2 font-medium">时间</th>
                <th className="px-3 py-2 font-medium">操作人</th>
                <th className="px-3 py-2 font-medium">来源</th>
                <th className="px-3 py-2 font-medium">实体</th>
                <th className="px-3 py-2 font-medium">动作</th>
                <th className="px-3 py-2 font-medium">变更字段与 before→after</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => (
                <tr key={row.id} className="border-b align-top last:border-0">
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                    {row.createdAt.slice(0, 19).replace('T', ' ')}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{row.actorName ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {AUDIT_SOURCE_LABELS[row.source]}
                  </td>
                  <td className="px-3 py-2">
                    <span className="text-muted-foreground">
                      {AUDIT_ENTITY_LABELS[row.entityType]}
                    </span>{' '}
                    {row.orderId ? (
                      <Link href={`/orders/${row.orderId}`} className="underline-offset-2 hover:underline">
                        {row.entityLabel ?? row.orderCode ?? ''}
                      </Link>
                    ) : (
                      (row.entityLabel ?? '')
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {AUDIT_ACTION_LABELS[row.action]}
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-muted-foreground">
                      {row.changedFields.join('、')}
                    </div>
                    <ul className="mt-1 space-y-0.5">
                      {summarizeAuditDiff(row.before, row.after, row.changedFields).map(
                        (line) => (
                          <li key={line} className="break-all">
                            {line}
                          </li>
                        ),
                      )}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          {page > 1 && (
            <Link href={pageHref(page - 1)} className="underline-offset-2 hover:underline">
              上一页
            </Link>
          )}
          <span className="text-muted-foreground">
            第 {page} / {totalPages} 页
          </span>
          {page < totalPages && (
            <Link href={pageHref(page + 1)} className="underline-offset-2 hover:underline">
              下一页
            </Link>
          )}
        </div>
      )}
    </main>
  )
}
