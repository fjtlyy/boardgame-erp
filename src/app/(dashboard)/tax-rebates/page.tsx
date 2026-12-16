import { FirstUseGuide } from '@/components/first-use-guide'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  REBATE_FORMULA_NOTE,
  REBATE_STATUS_LABELS,
  type RebateStatus,
} from '@/lib/tax-rebate'
import { getAdminUser } from '@/server/auth'
import { loadTaxRebates } from '@/server/tax-rebate'

import { TaxRebatesClient } from './TaxRebatesClient'

export const dynamic = 'force-dynamic'

const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const money = (cents: number) => (cents / 100).toFixed(2)

/**
 * 出口退税跟踪（仅管理员）：按批次出口单证生成记录，关联进项专票，
 * 应退估算/申报状态/到账/代理费跟踪，月份汇总与 Excel 导出。
 * 普通员工只看到无权限提示，不泄露金额。
 */
export default async function TaxRebatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">退税跟踪</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          退税数据仅管理员可见。如需查看请联系管理员。
        </p>
      </main>
    )
  }

  const sp = await searchParams
  const get = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '')
  const statusParam = get('status')
  const status = (Object.keys(REBATE_STATUS_LABELS) as RebateStatus[]).includes(
    statusParam as RebateStatus,
  )
    ? (statusParam as RebateStatus)
    : null
  const month = get('month') || null
  const keyword = get('keyword') || null
  const data = await loadTaxRebates({ status, month, keyword })
  const exportQs = new URLSearchParams(
    Object.entries({ status: status ?? '', month: month ?? '', keyword: keyword ?? '' }).filter(
      ([, v]) => v,
    ),
  ).toString()

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">出口退税跟踪</h1>
        <p className="text-sm text-muted-foreground">
          仅管理员可见。代理出口模式下按每批次出口单证生成一条跟踪记录：报关单号可后填，
          关联进项专票汇总可抵扣税额，申报状态逐级流转（待申报→已申报→已审核→已到账，
          异常须备注），待申报超过 {data.settings.warnDays} 天标黄、超过{' '}
          {data.settings.overdueDays} 天标红（阈值可在下方设置）。
        </p>
        <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          口径：{REBATE_FORMULA_NOTE}
          退税到账暂不自动生成收款记录：现有收款记录的往来单位只能挂客户，
          而退税款来自代理/税务机关，硬挂客户会污染应收；到账金额在此独立列示，
          已预留与收款记录的关联接口（payment_id），待往来单位模型支持代理后再一键生成。
        </p>
      </div>

      <FirstUseGuide
        title="第一次使用：退税跟踪按这个顺序做"
        intro="退税记录不是在本页凭空新建的：它按发货批次的出口单证一条一条生成，再关联进项专票算应退估算。顺序错了（比如还没生成出口单证）本页就会是空的。"
        steps={[
          '第 1 步：在发货批次里生成出口单证（本页的待生成批次只列已有出口单证、尚无退税记录的批次）。',
          '第 2 步：回本页点“去生成退税记录”，选待生成批次生成记录；合同号、出口金额、HS 编码、退税率与汇率快照会自动带入，可后改，报关单号可后填。',
          '第 3 步：编辑记录，关联已确认的进项增值税专用发票（先在进项发票台账上传并确认专票种类）；没有专票就没有可抵扣税额，应退估算会显示暂无。',
          '第 4 步：确认汇率与退税率：汇率取最新维护汇率（在报价与利润页维护），退税率按 HS 维护表/全局默认（在本页下方设置）；缺任一项估算都算不出来。',
          '第 5 步：按 待申报 → 已申报 → 已审核 → 已到账 逐级流转状态（不可跳级），到账后填实际到账金额与代理费。',
        ]}
        emptyReason={
          data.records.length === 0 && data.candidates.length === 0
            ? '当前既没有退税记录、也没有待生成批次：通常是发货批次还没有生成出口单证。请先到发货批次生成出口单证，再回本页生成退税记录；上方筛选只查已有记录，第一次使用不用先筛选。'
            : data.records.length === 0
              ? `已有 ${data.candidates.length} 个待生成批次（已有出口单证）：点“去生成退税记录”选批次生成第一条记录。`
              : undefined
        }
        actions={[
          { href: '#generate-rebate', label: '去生成退税记录', primary: true },
          { href: '#rebate-records', label: '看退税记录' },
          { href: '#rebate-settings', label: '退税率/提醒设置' },
          { href: '/incoming-invoices#upload-invoice', label: '去录入进项专票' },
          { href: '/quotes#exchange-rates', label: '去维护汇率' },
        ]}
        defaultOpen={data.records.length === 0}
      />

      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">状态</span>
          <select name="status" className={`${selectClass} block`} defaultValue={status ?? ''}>
            <option value="">全部状态</option>
            {(Object.keys(REBATE_STATUS_LABELS) as RebateStatus[]).map((s) => (
              <option key={s} value={s}>
                {REBATE_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">出口月份</span>
          <Input type="month" name="month" defaultValue={month ?? ''} className="block" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">关键词（报关单号/合同号/订单/客户/批次）</span>
          <Input name="keyword" defaultValue={keyword ?? ''} className="block w-64" />
        </label>
        <Button type="submit" variant="outline">
          筛选
        </Button>
        <a href={`/api/tax-rebates/export${exportQs ? `?${exportQs}` : ''}`}>
          <Button type="button" variant="outline">
            导出 Excel（当前筛选）
          </Button>
        </a>
      </form>

      <section className="rounded-lg border bg-card p-4">
        <h2 className="text-lg font-semibold">按出口月份汇总（当前筛选）</h2>
        <p className="text-sm text-muted-foreground">
          应退/已申报为估算口径（已申报 = 已申报/已审核/已到账记录的估算额），
          已到账为实际金额，未退 = 应退估算 − 已到账（为负表示实际到账超过估算）。
        </p>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1 pr-2">出口月份</th>
                <th className="pr-2">记录数</th>
                <th className="pr-2">应退（估算）</th>
                <th className="pr-2">其中已申报（估算）</th>
                <th className="pr-2">已到账（实际）</th>
                <th className="pr-2">未退</th>
                <th className="pr-2">代理服务费</th>
                <th>待申报 / 异常</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map((m) => (
                <tr key={m.month} className="border-b">
                  <td className="py-1 pr-2">{m.month}</td>
                  <td className="pr-2">
                    {m.count}
                    {m.count > m.estimatedCount && (
                      <span className="text-xs text-amber-600">
                        （{m.count - m.estimatedCount} 条无估算）
                      </span>
                    )}
                  </td>
                  <td className="pr-2">¥{money(m.estimatedCents)}</td>
                  <td className="pr-2">¥{money(m.declaredCents)}</td>
                  <td className="pr-2">¥{money(m.receivedCents)}</td>
                  <td className="pr-2 font-medium">¥{money(m.outstandingCents)}</td>
                  <td className="pr-2">¥{money(m.agentFeeCents)}</td>
                  <td>
                    {m.pendingCount} / {m.exceptionCount}
                  </td>
                </tr>
              ))}
              {data.months.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-3 text-muted-foreground">
                    暂无月份汇总：还没有退税记录（或当前筛选无匹配）。先在发货批次生成出口单证，再到下方“从出口单证生成退税记录”生成记录，汇总会自动出现；若已有记录，请清空上方筛选。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <TaxRebatesClient data={data} />
    </main>
  )
}
