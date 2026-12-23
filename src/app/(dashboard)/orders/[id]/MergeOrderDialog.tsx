'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Merge } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { MergeFileSnapshot, MergeResolutions } from '@/lib/order-merge'
import {
  executeOrderMerge,
  listMergeCandidates,
  previewOrderMerge,
  type MergeCandidate,
  type MergePreview,
} from '@/server/order-merge'

/**
 * 合并订单（管理员）：选同客人另一订单 → 问题清单逐项选择 → 确认执行。
 * 合并有问题时不直接关闭合并：币种/金额、同一产品规格不一致、图稿
 * 不一样、交期/PO 不同都弹窗列明问题、建议和可选处理方式，全部
 * 选完才能确认；真正不能靠选择解决的（不同客户/已合并/已发货/
 * 已开票/已付款核销）写明问题和建议先处理什么，确认禁用。
 * 保留先下的订单号；后单标记已合并、不删、不可拆回。
 */
export function MergeOrderButton({ orderId, orderCode }: { orderId: string; orderCode: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Merge className="size-4" /> 合并订单
      </Button>
      {open && (
        <MergeOrderDialog
          orderId={orderId}
          orderCode={orderCode}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function fmtAmount(n: number | null | undefined): string {
  return n == null ? '—' : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`
  return `${bytes}B`
}

function fileStatusLabel(f: MergeFileSnapshot): string {
  const s = f.versionStatus ?? 'confirmed'
  if (s === 'confirmed') return '客户已确认生产版'
  if (s === 'void') return '已作废'
  return '未确认（草稿版）'
}

function parseAmountInput(s: string): number | null {
  if (s.trim() === '') return null
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function MergeOrderDialog({
  orderId,
  orderCode,
  onClose,
}: {
  orderId: string
  orderCode: string
  onClose: () => void
}) {
  const router = useRouter()
  const [candidates, setCandidates] = useState<MergeCandidate[] | null>(null)
  const [otherId, setOtherId] = useState('')
  const [combineSameGame, setCombineSameGame] = useState(true)
  const [resolutions, setResolutions] = useState<MergeResolutions>({})
  const [targetFill, setTargetFill] = useState('')
  const [sourceFill, setSourceFill] = useState('')
  const [finalOverride, setFinalOverride] = useState<string | null>(null)
  const [customSel, setCustomSel] = useState('CNY')
  const [customCode, setCustomCode] = useState('')
  const [manualRate, setManualRate] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewState, setPreviewState] = useState<{
    key: string
    preview: MergePreview
  } | null>(null)

  const effectiveResolutions = useMemo<MergeResolutions>(() => {
    const r: MergeResolutions = {
      ...resolutions,
      shipDateChoice: resolutions.shipDateChoice ?? 'earlier',
      poChoice: resolutions.poChoice ?? 'both',
    }
    const tf = parseAmountInput(targetFill)
    const sf = parseAmountInput(sourceFill)
    if (tf != null) r.targetAmountFill = tf
    if (sf != null) r.sourceAmountFill = sf
    const fo = finalOverride == null ? null : parseAmountInput(finalOverride)
    if (fo != null) r.finalAmountOverride = fo
    if (r.currencyChoice === 'custom') {
      r.customCurrency = customSel === 'OTHER' ? customCode.trim().toUpperCase() : customSel
      const mr = parseAmountInput(manualRate)
      if (mr != null && mr > 0) r.manualRateToCny = mr
    }
    return r
  }, [resolutions, targetFill, sourceFill, finalOverride, customSel, customCode, manualRate])

  const previewKey = JSON.stringify({ otherId, combineSameGame, effectiveResolutions })
  const preview = previewState && previewState.key === previewKey ? previewState.preview : null

  useEffect(() => {
    listMergeCandidates(orderId)
      .then((r) => {
        if (r.ok) setCandidates(r.candidates)
        else toast.error(r.error)
      })
      .catch((e) => toast.error(`加载可合并订单失败：${e instanceof Error ? e.message : String(e)}`))
  }, [orderId])

  useEffect(() => {
    if (!otherId) return
    let live = true
    const timer = setTimeout(() => {
      previewOrderMerge({
        orderId,
        otherOrderId: otherId,
        combineSameGame,
        resolutions: effectiveResolutions,
      })
        .then((r) => {
          if (!live) return
          if (r.ok) setPreviewState({ key: previewKey, preview: r.preview })
          else setErrorMsg(r.error)
        })
        .catch((e) => {
          if (live)
            setErrorMsg(`生成合并清单失败：${e instanceof Error ? e.message : String(e)}`)
        })
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // previewKey 已包含全部输入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, previewKey])

  function pickOther(id: string) {
    setOtherId(id)
    setResolutions({})
    setTargetFill('')
    setSourceFill('')
    setFinalOverride(null)
    setErrorMsg(null)
  }

  const plan = preview?.plan
  const problems = plan?.problems ?? []
  const hardProblems = problems.filter((p) => p.kind === 'hard')
  const choiceProblems = problems.filter(
    (p) => p.resolvable && p.kind !== 'warning',
  )
  const remaining = choiceProblems.filter((p) => !p.resolved).length
  const warningProblems = problems.filter((p) => p.kind === 'warning')
  const currencyProblem = problems.find((p) => p.kind === 'currency')
  const amountProblem = problems.find((p) => p.id === 'amount-blank')
  const showAmountSection = Boolean(currencyProblem || amountProblem || plan?.amountCalc)
  const canConfirm = Boolean(plan?.ok) && !busy

  async function confirm() {
    if (!canConfirm || !preview) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const r = await executeOrderMerge({
        orderId,
        otherOrderId: otherId,
        combineSameGame,
        resolutions: effectiveResolutions,
      })
      if (!r.ok) {
        // 失败留在弹窗里显示具体原因，不关闭、不静默
        setErrorMsg(r.error)
        toast.error(r.error)
        return
      }
      toast.success(
        r.alreadyMerged
          ? `${r.sourceCode} 已合并到 ${r.targetCode}`
          : `已合并：${r.sourceCode} 并入 ${r.targetCode}`,
      )
      onClose()
      router.push(`/orders/${r.targetId}`)
      router.refresh()
    } catch (e) {
      // 服务端抛错也必须有明确反馈，不能点了没反应
      const msg = `合并失败，两单未做任何改动：${e instanceof Error ? e.message : String(e)}`
      setErrorMsg(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  const radioCls = (on: boolean) =>
    `flex items-start gap-2 border rounded p-2 text-sm cursor-pointer ${on ? 'border-primary bg-primary/5' : ''}`

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>合并订单（{orderCode}）</DialogTitle>
          <DialogDescription>
            同一个客人漏下又补下的两单合并成一单：保留先下的订单号，后单的游戏、金额、文稿并入，
            后单标记「已合并」不再默认显示、不删除，可追溯；合并不可拆回。
            合并有问题时不会直接关闭，而是逐项列在下面由你选择处理方式，全部选完才能确认。
          </DialogDescription>
        </DialogHeader>
        <DialogScrollBody className="space-y-4">
          <div className="space-y-2">
            <Label>选择同一客人的另一订单</Label>
            {candidates === null ? (
              <div className="text-sm text-muted-foreground">加载中…</div>
            ) : candidates.length === 0 ? (
              <div className="text-sm text-muted-foreground border border-dashed rounded p-3">
                这个客人没有其他可合并的订单（已出货/已取消/已合并的不在此列）。
              </div>
            ) : (
              <div className="space-y-1">
                {candidates.map((c) => (
                  <label
                    key={c.id}
                    className="flex items-center gap-2 border rounded p-2 text-sm cursor-pointer"
                  >
                    <input
                      type="radio"
                      name="merge-other"
                      checked={otherId === c.id}
                      onChange={() => pickOther(c.id)}
                      className="size-4"
                    />
                    <span className="font-medium">{c.code}</span>
                    <span className="text-muted-foreground">{c.title}</span>
                    <span className="ml-auto text-muted-foreground">
                      {c.statusLabel}
                      {c.totalAmount != null && ` · ${c.currency} ${c.totalAmount}`}
                      {c.expectedShipDate && ` · 交期 ${c.expectedShipDate}`}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={combineSameGame}
              onChange={(e) => setCombineSameGame(e.target.checked)}
              className="size-4 mt-0.5"
            />
            <span>
              同一个游戏两单都有且规格相同时，套数相加（不勾选则保留两行）。
              规格不同的同名游戏会在下面逐项列出差异，由你选择以哪边规格为准或保留两行。
            </span>
          </label>

          {otherId && !preview && !errorMsg && (
            <div className="text-sm text-muted-foreground">正在生成合并清单与问题清单…</div>
          )}

          {errorMsg && (
            <div className="border border-destructive/50 bg-destructive/5 text-destructive rounded p-3 text-sm">
              {errorMsg}
            </div>
          )}

          {plan && preview && (
            <>
              <div className="border rounded p-3 space-y-2 text-sm">
                <div className="font-medium">合并清单</div>
                <div>
                  保留订单号 <b>{plan.targetCode}</b>，{plan.sourceCode} 并入后标记已合并。
                </div>
                <ul className="list-disc pl-5 space-y-1">
                  {plan.games.map((g, i) => (
                    <li key={i}>
                      {g.productName}：{g.note}
                    </li>
                  ))}
                </ul>
                {preview.subContractPlan.lines.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1">
                    {preview.subContractPlan.lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                )}
                <div className="text-muted-foreground">
                  后单子订单 {preview.downstream.subContracts} 个（同供应商同游戏的合并为一张、其余迁移）、订纸关联{' '}
                  {preview.downstream.paperOrders} 张、文稿 {preview.downstream.files}{' '}
                  份随合并迁移到保留单（保留单已有子订单{' '}
                  {preview.downstream.targetSubContracts ?? 0} 个、订纸工单{' '}
                  {preview.downstream.targetPaperOrders ?? 0} 张，不动）。
                </div>
              </div>

              {hardProblems.length > 0 && (
                <div className="space-y-2">
                  <div className="font-medium text-sm">以下问题不能靠选择解决，请先处理</div>
                  {hardProblems.map((p) => (
                    <div
                      key={p.id}
                      className="border border-destructive/50 bg-destructive/5 rounded p-3 text-sm space-y-1"
                    >
                      <div className="font-medium text-destructive">✕ {p.title}</div>
                      <div className="text-muted-foreground">建议：{p.suggestion}</div>
                    </div>
                  ))}
                </div>
              )}

              {choiceProblems.length > 0 && (
                <div className="space-y-3">
                  <div className="font-medium text-sm">
                    发现以下问题，请逐项选择处理方式
                    {remaining > 0 ? `（还剩 ${remaining} 个未处理）` : '（全部已选择）'}
                  </div>

                  {showAmountSection && (
                    <div className="border border-amber-500/60 bg-amber-500/5 rounded p-3 space-y-3 text-sm">
                      {problems
                        .filter((p) => p.kind === 'currency' || p.kind === 'amount')
                        .map((p) => (
                          <div key={p.id} className="space-y-1">
                            <div className="font-medium text-amber-700 dark:text-amber-400">
                              问题：{p.title}
                            </div>
                            <div className="text-muted-foreground">建议：{p.suggestion}</div>
                          </div>
                        ))}
                      {preview.targetCurrency !== preview.sourceCurrency && (
                        <div className="space-y-1">
                          <div className="font-medium">合并币种</div>
                          <label className={radioCls(resolutions.currencyChoice === 'target')}>
                            <input
                              type="radio"
                              name="merge-currency"
                              className="size-4 mt-0.5"
                              checked={resolutions.currencyChoice === 'target'}
                              onChange={() => {
                                setResolutions((r) => ({ ...r, currencyChoice: 'target' }))
                                setFinalOverride(null)
                              }}
                            />
                            <span>
                              1、以保留单币种 {preview.targetCurrency} 合并
                              <span className="block text-muted-foreground">
                                保留单金额不变，后单金额按汇率折成 {preview.targetCurrency} 相加
                              </span>
                            </span>
                          </label>
                          <label className={radioCls(resolutions.currencyChoice === 'source')}>
                            <input
                              type="radio"
                              name="merge-currency"
                              className="size-4 mt-0.5"
                              checked={resolutions.currencyChoice === 'source'}
                              onChange={() => {
                                setResolutions((r) => ({ ...r, currencyChoice: 'source' }))
                                setFinalOverride(null)
                              }}
                            />
                            <span>
                              2、以后单币种 {preview.sourceCurrency} 合并
                              <span className="block text-muted-foreground">
                                后单金额不变，保留单金额按汇率折成 {preview.sourceCurrency} 相加
                              </span>
                            </span>
                          </label>
                          <label className={radioCls(resolutions.currencyChoice === 'custom')}>
                            <input
                              type="radio"
                              name="merge-currency"
                              className="size-4 mt-0.5"
                              checked={resolutions.currencyChoice === 'custom'}
                              onChange={() => {
                                setResolutions((r) => ({ ...r, currencyChoice: 'custom' }))
                                setFinalOverride(null)
                              }}
                            />
                            <span className="flex-1">
                              3、指定其他币种合并
                              <span className="block text-muted-foreground">
                                两单金额都按汇率折成指定币种相加
                              </span>
                              {resolutions.currencyChoice === 'custom' && (
                                <span className="flex flex-wrap items-center gap-2 mt-2">
                                  <select
                                    className="border rounded px-2 py-1 bg-background"
                                    value={customSel}
                                    onChange={(e) => {
                                      setCustomSel(e.target.value)
                                      setFinalOverride(null)
                                    }}
                                  >
                                    <option value="CNY">CNY 人民币</option>
                                    {preview.exchangeRates.map((r) => (
                                      <option key={r.currency} value={r.currency}>
                                        {r.currency}（汇率 {r.rateToCny} · {r.rateDate}）
                                      </option>
                                    ))}
                                    <option value="OTHER">其他币种（手填代码和汇率）</option>
                                  </select>
                                  {customSel === 'OTHER' && (
                                    <>
                                      <Input
                                        className="w-24"
                                        placeholder="币种代码"
                                        maxLength={3}
                                        value={customCode}
                                        onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                                      />
                                      <Input
                                        className="w-36"
                                        placeholder="折人民币汇率"
                                        inputMode="decimal"
                                        value={manualRate}
                                        onChange={(e) => setManualRate(e.target.value)}
                                      />
                                    </>
                                  )}
                                </span>
                              )}
                            </span>
                          </label>
                        </div>
                      )}

                      <div className="space-y-2">
                        <div className="font-medium">金额重新计算（请核实，可修改）</div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted-foreground">{preview.targetCode}</span>
                          <span>
                            {preview.targetCurrency}{' '}
                            {preview.targetAmount != null ? (
                              fmtAmount(preview.targetAmount)
                            ) : (
                              <Input
                                className="inline-flex w-32"
                                placeholder="补填金额"
                                inputMode="decimal"
                                value={targetFill}
                                onChange={(e) => {
                                  setTargetFill(e.target.value)
                                  setFinalOverride(null)
                                }}
                              />
                            )}
                          </span>
                          <span>
                            →{' '}
                            <b>
                              {plan.amountCalc
                                ? `${plan.amountCalc.currency} ${fmtAmount(plan.amountCalc.targetConverted)}`
                                : '待计算'}
                            </b>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted-foreground">{preview.sourceCode}</span>
                          <span>
                            {preview.sourceCurrency}{' '}
                            {preview.sourceAmount != null ? (
                              fmtAmount(preview.sourceAmount)
                            ) : (
                              <Input
                                className="inline-flex w-32"
                                placeholder="补填金额"
                                inputMode="decimal"
                                value={sourceFill}
                                onChange={(e) => {
                                  setSourceFill(e.target.value)
                                  setFinalOverride(null)
                                }}
                              />
                            )}
                          </span>
                          <span>
                            →{' '}
                            <b>
                              {plan.amountCalc
                                ? `${plan.amountCalc.currency} ${fmtAmount(plan.amountCalc.sourceConverted)}`
                                : '待计算'}
                            </b>
                          </span>
                        </div>
                        {plan.amountCalc && (
                          <div className="text-muted-foreground space-y-0.5">
                            {plan.amountCalc.ratesUsed.map((r) => (
                              <div key={r.currency}>
                                汇率 1 {r.currency} = {r.rateToCny} CNY（{r.note ?? '汇率表'} ·{' '}
                                {r.rateDate}）
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                          <span className="font-bold">合并后金额</span>
                          <span>{plan.amountCalc?.currency ?? plan.currency}</span>
                          <Input
                            className="w-36 text-right font-bold"
                            placeholder="待计算"
                            inputMode="decimal"
                            value={
                              finalOverride ??
                              (plan.amountCalc ? String(plan.amountCalc.systemTotal) : '')
                            }
                            onChange={(e) => setFinalOverride(e.target.value)}
                          />
                          {finalOverride != null && plan.amountCalc && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setFinalOverride(null)}
                            >
                              恢复系统计算（{fmtAmount(plan.amountCalc.systemTotal)}）
                            </Button>
                          )}
                        </div>
                        <div className="text-muted-foreground">
                          系统计算结果可直接修改；保存时以你确认的币种和金额写入保留单，
                          汇率、计算过程和手改情况记入操作日志。
                        </div>
                      </div>
                    </div>
                  )}

                  {problems
                    .filter((p) => p.kind === 'spec')
                    .map((p) => (
                      <div
                        key={p.id}
                        className="border border-amber-500/60 bg-amber-500/5 rounded p-3 space-y-2 text-sm"
                      >
                        <div className="font-medium text-amber-700 dark:text-amber-400">
                          问题：{p.title}
                        </div>
                        <div className="text-muted-foreground">建议：{p.suggestion}</div>
                        {p.specDiffs && p.specDiffs.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full border-collapse text-sm">
                              <thead>
                                <tr className="bg-muted/50 text-left">
                                  <th className="border p-1.5">部件</th>
                                  <th className="border p-1.5">字段</th>
                                  <th className="border p-1.5">保留单 {preview.targetCode}</th>
                                  <th className="border p-1.5">后单 {preview.sourceCode}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {p.specDiffs.map((d, i) => (
                                  <tr key={i}>
                                    <td className="border p-1.5">{d.componentLabel}</td>
                                    <td className="border p-1.5">{d.label}</td>
                                    <td className="border p-1.5 bg-destructive/5 font-medium">
                                      {d.targetValue}
                                    </td>
                                    <td className="border p-1.5 bg-destructive/5 font-medium">
                                      {d.sourceValue}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {(
                          [
                            ['target', '以保留单规格为准，套数相加', '后单规格作废留痕，订纸工单按保留单规格刷新'],
                            ['source', '以后单规格为准，套数相加', '保留单规格被覆盖并记入操作日志，订纸工单按后单规格刷新'],
                            ['separate', '保留两行，分别生产', '同一游戏两行并存标明来源，套数不相加，子订单/订纸各自独立'],
                          ] as const
                        ).map(([val, title, sub]) => (
                          <label
                            key={val}
                            className={radioCls(resolutions.specChoices?.[p.gameKey ?? ''] === val)}
                          >
                            <input
                              type="radio"
                              name={`merge-spec-${p.id}`}
                              className="size-4 mt-0.5"
                              checked={resolutions.specChoices?.[p.gameKey ?? ''] === val}
                              onChange={() =>
                                setResolutions((r) => ({
                                  ...r,
                                  specChoices: { ...r.specChoices, [p.gameKey ?? '']: val },
                                }))
                              }
                            />
                            <span>
                              {title}
                              <span className="block text-muted-foreground">{sub}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    ))}

                  {problems
                    .filter((p) => p.kind === 'artwork' && p.artwork)
                    .map((p) => {
                      const a = p.artwork!
                      const fileRows = (files: MergeFileSnapshot[]) =>
                        files.map((f) => (
                          <div key={f.id}>
                            {f.fileName} v{f.version} · {fileStatusLabel(f)} ·{' '}
                            {f.createdAt.slice(0, 10)} · {fmtSize(f.sizeBytes)}
                          </div>
                        ))
                      return (
                        <div
                          key={p.id}
                          className="border border-amber-500/60 bg-amber-500/5 rounded p-3 space-y-2 text-sm"
                        >
                          <div className="font-medium text-amber-700 dark:text-amber-400">
                            问题：{p.title}
                          </div>
                          <div className="text-muted-foreground">{p.detail}</div>
                          <div className="overflow-x-auto">
                            <table className="w-full border-collapse text-sm">
                              <thead>
                                <tr className="bg-muted/50 text-left">
                                  <th className="border p-1.5">保留单当前版</th>
                                  <th className="border p-1.5">后单当前版</th>
                                </tr>
                              </thead>
                              <tbody>
                                <tr>
                                  <td className="border p-1.5 bg-destructive/5">
                                    {fileRows(a.targetFiles)}
                                  </td>
                                  <td className="border p-1.5 bg-destructive/5">
                                    {fileRows(a.sourceFiles)}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                          <div className="text-muted-foreground">建议：{p.suggestion}</div>
                          {(
                            [
                              ['target', `用保留单${a.categoryLabel}`, '后单文件进版本链作历史版，不设当前版、不删除'],
                              [
                                'source',
                                `用后单${a.categoryLabel}，设为当前版`,
                                '保留单文件进版本链作历史版；后单未客户确认的需确认后才能锁为生产版',
                              ],
                              ['both', '两版都保留，产品分两行', '两批分别用各自图稿生产，套数不相加'],
                            ] as const
                          ).map(([val, title, sub]) => (
                            <label
                              key={val}
                              className={radioCls(resolutions.artworkChoices?.[p.id] === val)}
                            >
                              <input
                                type="radio"
                                name={`merge-artwork-${p.id}`}
                                className="size-4 mt-0.5"
                                checked={resolutions.artworkChoices?.[p.id] === val}
                                onChange={() =>
                                  setResolutions((r) => ({
                                    ...r,
                                    artworkChoices: { ...r.artworkChoices, [p.id]: val },
                                  }))
                                }
                              />
                              <span>
                                {title}
                                <span className="block text-muted-foreground">{sub}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                      )
                    })}

                  {problems
                    .filter((p) => p.kind === 'shipDate' || p.kind === 'po')
                    .map((p) => (
                      <div
                        key={p.id}
                        className="border border-amber-500/60 bg-amber-500/5 rounded p-3 space-y-2 text-sm"
                      >
                        <div className="font-medium text-amber-700 dark:text-amber-400">
                          问题：{p.title}
                        </div>
                        <div className="text-muted-foreground">建议：{p.suggestion}</div>
                        {p.kind === 'shipDate' &&
                          (
                            [
                              ['earlier', '取较早日期（默认）'],
                              ['target', `用保留单日期`],
                              ['source', `用后单日期`],
                            ] as const
                          ).map(([val, title]) => (
                            <label
                              key={val}
                              className={radioCls(effectiveResolutions.shipDateChoice === val)}
                            >
                              <input
                                type="radio"
                                name="merge-ship-date"
                                className="size-4 mt-0.5"
                                checked={effectiveResolutions.shipDateChoice === val}
                                onChange={() =>
                                  setResolutions((r) => ({ ...r, shipDateChoice: val }))
                                }
                              />
                              <span>{title}</span>
                            </label>
                          ))}
                        {p.kind === 'po' &&
                          (
                            [
                              ['both', '保留保留单 PO，后单 PO 写进备注留痕（默认）'],
                              ['target', '只保留保留单 PO'],
                              ['source', '用后单 PO，保留单 PO 写进备注留痕'],
                            ] as const
                          ).map(([val, title]) => (
                            <label
                              key={val}
                              className={radioCls(effectiveResolutions.poChoice === val)}
                            >
                              <input
                                type="radio"
                                name="merge-po"
                                className="size-4 mt-0.5"
                                checked={effectiveResolutions.poChoice === val}
                                onChange={() => setResolutions((r) => ({ ...r, poChoice: val }))}
                              />
                              <span>{title}</span>
                            </label>
                          ))}
                      </div>
                    ))}
                </div>
              )}

              {warningProblems.length > 0 && (
                <div className="space-y-1 text-sm">
                  <div className="text-muted-foreground">
                    以下为警告，不阻止合并；点「确认合并」即按警告说明处理：
                  </div>
                  {warningProblems.map((p) => (
                    <div key={p.id} className="text-amber-600">
                      ⚠ {p.title}
                    </div>
                  ))}
                </div>
              )}

              {!showAmountSection && plan.amountCalc && (
                <div className="text-sm">
                  金额：{preview.targetCurrency} {fmtAmount(preview.targetAmount)} +{' '}
                  {fmtAmount(preview.sourceAmount)} ={' '}
                  <b>
                    {plan.amountCalc.currency} {fmtAmount(plan.amountCalc.finalTotal)}
                  </b>
                  ；交期：<b>{plan.expectedShipDate ?? '未填'}</b>
                </div>
              )}
            </>
          )}
        </DialogScrollBody>
        <DialogFooter>
          <span className="mr-auto text-sm text-muted-foreground">
            {hardProblems.length > 0
              ? '有不能靠选择解决的问题，处理后才能合并'
              : remaining > 0
                ? `还有 ${remaining} 个问题未选择处理方式`
                : plan
                  ? '全部问题已选择，可以确认合并'
                  : ''}
          </span>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={confirm} disabled={!canConfirm}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {busy ? '合并中…' : '确认合并'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
