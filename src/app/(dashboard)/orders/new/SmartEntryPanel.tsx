'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { History, Loader2, Search, Sparkles, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  gameNameSourceKey,
  normalizeProductName,
  type GameNameMatch,
  type HistoryProductCard,
  type SmartParseResult,
} from '@/lib/smart-order-entry'

/**
 * 智能录入面板：历史商品检索复用 + 一句话/合同文本录入。
 * 只负责搜索/解析与展示，带入动作由父表单完成（预填不保存）。
 */
export function SmartEntryPanel({
  customerId,
  existingProductNames,
  onApplyCard,
  onRemoveProduct,
  onApplyParsed,
}: {
  customerId: string
  /** 订单里已有商品名：同名已存在时不自动重复带入 */
  existingProductNames?: Array<string | null>
  onApplyCard: (card: HistoryProductCard) => string | void
  onRemoveProduct?: (draftId: string) => void
  onApplyParsed: (result: SmartParseResult) => void
}) {
  const [keyword, setKeyword] = useState('')
  const [cards, setCards] = useState<HistoryProductCard[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [text, setText] = useState('')
  const [parsing, setParsing] = useState(false)
  const [parseResult, setParseResult] = useState<SmartParseResult | null>(null)
  const seqRef = useRef(0)
  const [autoLoaded, setAutoLoaded] = useState<{ card: HistoryProductCard; draftId: string } | null>(null)
  const autoAppliedKeysRef = useRef(new Set<string>())
  const existingNamesRef = useRef(existingProductNames ?? [])
  useEffect(() => {
    existingNamesRef.current = existingProductNames ?? []
  }, [existingProductNames])

  const search = useCallback(
    async (kw: string) => {
      if (!customerId && !kw.trim()) {
        setCards([])
        setSearched(false)
        return
      }
      const seq = ++seqRef.current
      setSearching(true)
      try {
        const res = await fetch('/api/smart-order-entry/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerId: customerId || null, keyword: kw.trim() }),
        })
        const j = await res.json()
        if (seq !== seqRef.current) return
        setCards(j?.ok ? (j.cards as HistoryProductCard[]) : [])
        setSearched(true)
      } catch {
        if (seq === seqRef.current) setCards([])
      } finally {
        if (seq === seqRef.current) setSearching(false)
      }
    },
    [customerId],
  )

  // 选客户后默认展示最近商品；输入关键词防抖即时搜索
  useEffect(() => {
    const id = window.setTimeout(() => void search(keyword), keyword ? 300 : 0)
    return () => window.clearTimeout(id)
  }, [keyword, search])

  // 游戏名精确同名自动加载最近一次全部数据（不要求先选客户；同名已在订单里则不重复带入）
  useEffect(() => {
    const name = keyword.trim()
    if (name.length < 2) return
    const id = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/smart-order-entry/game-name', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, customerId: customerId || null }),
        })
        const j = await res.json()
        const match = (j?.ok ? j.match : null) as GameNameMatch | null
        const card = match?.kind === 'exact' ? match.autoLoad : null
        if (!card) return
        const key = gameNameSourceKey(card)
        if (autoAppliedKeysRef.current.has(key)) return
        const already = existingNamesRef.current.some(
          (n) => n && normalizeProductName(n) === normalizeProductName(card.productName ?? ''),
        )
        if (already) return
        autoAppliedKeysRef.current.add(key)
        const draftId = onApplyCard(card)
        if (draftId) setAutoLoaded({ card, draftId })
      } catch {
        // 自动加载失败不打扰手动搜索带入
      }
    }, 600)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, customerId])

  async function rememberAlias(card: HistoryProductCard) {
    const alias = keyword.trim()
    const target = card.productName?.trim()
    if (!alias || !target) return
    try {
      const res = await fetch('/api/smart-order-entry/alias', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias, target, customerId: customerId || null }),
      })
      const j = await res.json()
      if (j?.ok) toast.success(`已记住叫法：「${alias}」→「${target}」，下次搜「${alias}」直达`)
      else toast.error('记住叫法失败')
    } catch {
      toast.error('记住叫法失败')
    }
  }

  async function handleParse() {
    if (!text.trim() || parsing) return
    setParsing(true)
    try {
      const res = await fetch('/api/smart-order-entry/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.trim(), customerId: customerId || null }),
      })
      const j = await res.json()
      if (!j?.ok) {
        toast.error('解析失败，请重试或手动填写')
        return
      }
      const result = j.result as SmartParseResult
      setParseResult(result)
      onApplyParsed(result)
      toast.success(
        result.engine === 'llm' ? 'AI 解析完成，已预填，请核对' : '规则解析完成，已预填，请核对',
      )
    } catch {
      toast.error('解析失败，请重试或手动填写')
    } finally {
      setParsing(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Sparkles className="size-4" /> 智能录入
        </CardTitle>
        <CardDescription>
          填入游戏名称，精确同名自动加载最近一次全部数据（套数与全部配件）；也可输关键词找历史订单带入，或粘贴一句话/合同/邮件自动拆字段。带入内容均为预填，套数与金额会高亮待确认。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <Label className="text-xs flex items-center gap-1.5">
            <History className="size-3.5" /> 历史商品
            {!customerId && <span className="text-muted-foreground">（先选客户展示最近商品，或直接输关键词跨客户搜）</span>}
          </Label>
          <div className="relative">
            <Search className="size-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="填游戏名称自动加载最近数据，如：卡特岛；或输关键词 卡牌 / 黑芯"
              className="pl-8"
            />
            {searching && (
              <Loader2 className="size-4 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            )}
          </div>
          {autoLoaded && (
            <div className="border rounded-md px-3 py-2 bg-emerald-500/5 border-emerald-500/30 text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-3">
              <span className="text-sm truncate">
                已自动加载「{autoLoaded.card.productName}」最近数据（{autoLoaded.card.customerName} ·{' '}
                {autoLoaded.card.orderCode} · {autoLoaded.card.orderDate}），套数与全部配件已填入订单内容
              </span>
              {onRemoveProduct && (
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => {
                    onRemoveProduct(autoLoaded.draftId)
                    autoAppliedKeysRef.current.delete(gameNameSourceKey(autoLoaded.card))
                    setAutoLoaded(null)
                  }}
                >
                  <Undo2 className="size-4" /> 撤销
                </Button>
              )}
            </div>
          )}
          {cards.length > 0 ? (
            <ul className="space-y-2">
              {cards.map((card) => {
                const kw = keyword.trim()
                const canRemember =
                  kw &&
                  card.productName &&
                  !card.productName.toLowerCase().includes(kw.toLowerCase())
                return (
                  <li
                    key={`${card.orderId}-${card.productName ?? card.orderTitle}`}
                    className="border rounded-md p-3 flex items-start gap-3"
                  >
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium">{card.productName || card.orderTitle}</span>
                        {card.sameCustomer ? (
                          <Badge variant="secondary">同客户</Badge>
                        ) : (
                          <Badge variant="outline">{card.customerName}</Badge>
                        )}
                        {card.sets != null && <Badge variant="outline">{card.sets.toLocaleString()} 套</Badge>}
                        {card.totalAmount != null && (
                          <Badge variant="outline">
                            {card.currency} {card.totalAmount.toLocaleString()}
                          </Badge>
                        )}
                        {card.stale && (
                          <Badge variant="destructive">超 6 个月，价格可能已变动</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground truncate" title={card.summary}>
                        {card.summary || '无配件摘要'}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        来自 {card.orderCode} · {card.orderDate}
                        {card.matchReasons.length > 0 && <> · {card.matchReasons.join('、')}</>}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1.5 shrink-0">
                      <Button size="sm" onClick={() => onApplyCard(card)}>
                        带入
                      </Button>
                      {canRemember && (
                        <Button size="sm" variant="ghost" onClick={() => void rememberAlias(card)}>
                          记住叫法
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : (
            searched &&
            !searching && (
              <p className="text-xs text-muted-foreground">
                {keyword.trim()
                  ? '没有找到匹配的历史商品，可换个关键词，或在下方一句话录入/手动添加商品。'
                  : '该客户暂无历史商品。'}
              </p>
            )
          )}
        </div>

        <div className="space-y-2">
          <Label className="text-xs">一句话 / 合同 / 邮件录入</Label>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            placeholder="例：给 X 客户做 5000 套卡牌，63x88，300gsm 蓝芯纸，双面彩印哑膜，下月 15 号交货"
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void handleParse()} disabled={!text.trim() || parsing}>
              {parsing && <Loader2 className="size-4 animate-spin" />}
              解析并预填
            </Button>
            {parseResult && (
              <Badge variant={parseResult.engine === 'llm' ? 'secondary' : 'outline'}>
                {parseResult.engine === 'llm' ? 'AI 解析' : '规则解析（未配置大模型）'}
              </Badge>
            )}
          </div>
          {parseResult && parseResult.warnings.length > 0 && (
            <ul className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs space-y-1">
              {parseResult.warnings.map((w, i) => (
                <li key={i}>⚠ {w}</li>
              ))}
            </ul>
          )}
          {parseResult && Object.keys(parseResult.sources).length > 0 && (
            <p className="text-xs text-muted-foreground">
              字段来源：
              {Object.entries(parseResult.sources)
                .map(([k, v]) => `${k}=${v}`)
                .join('；')}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
