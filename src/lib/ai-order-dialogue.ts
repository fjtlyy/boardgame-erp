import { z } from 'zod'

/**
 * AI 人机对话逐项收集建订单：纯状态机，不碰 DB/网络，可单测。
 * 一问一答收集客户→游戏→套数→部件规格→交期→金额币种→备注；
 * 已知信息不重复问，可选可跳过，可改上一项/取消；
 * 全部收集后由服务端合成清单草稿，确认才创建，取消不建。
 */

export const ORDER_DIALOGUE_STEPS = [
  'customer',
  'game',
  'sets',
  'components',
  'delivery',
  'amount',
  'remark',
] as const
export type OrderDialogueStep = (typeof ORDER_DIALOGUE_STEPS)[number]

export const OrderDialogueStateSchema = z.object({
  kind: z.enum(['order','sample']).default('order'),
  step: z.enum(ORDER_DIALOGUE_STEPS),
  customerName: z.string().max(200).nullable(),
  gameName: z.string().max(200).nullable(),
  sets: z.number().int().positive().max(10_000_000).nullable(),
  /** 多游戏逐个套数；旧状态无此字段时默认空，兼容续接 */
  games: z.array(z.object({
    name: z.string().min(1).max(200),
    sets: z.number().int().positive().max(10_000_000).nullable(),
  })).max(50).default([]),
  componentsText: z.string().max(2000).nullable(),
  deliveryText: z.string().max(200).nullable(),
  amountText: z.string().max(200).nullable(),
  remark: z.string().max(1000).nullable(),
  /** 已跳过的可选步，避免反复追问 */
  skipped: z.array(z.enum(ORDER_DIALOGUE_STEPS)).max(7),
  /** 历史规格等来源标注，清单里展示 */
  sourceNotes: z.array(z.string().max(300)).max(10),
})
export type OrderDialogueState = z.infer<typeof OrderDialogueStateSchema>

export function emptyDialogue(): OrderDialogueState {
  return {
    kind: 'order',
    step: 'customer',
    customerName: null,
    gameName: null,
    sets: null,
    games: [],
    componentsText: null,
    deliveryText: null,
    amountText: null,
    remark: null,
    skipped: [],
    sourceNotes: [],
  }
}

const OPTIONAL: ReadonlySet<OrderDialogueStep> = new Set(['components', 'delivery', 'amount', 'remark'])

export function stepValue(s: OrderDialogueState, step: OrderDialogueStep): string | number | null {
  switch (step) {
    case 'customer': return s.customerName
    case 'game': return s.games.length ? s.games.map((g) => g.name).join('、') : s.gameName
    case 'sets': return s.games.length
      ? (s.games.every((g) => g.sets !== null) ? s.games.map((g) => `${g.name} ${g.sets} 套`).join('，') : null)
      : s.sets
    case 'components': return s.componentsText
    case 'delivery': return s.deliveryText
    case 'amount': return s.amountText
    case 'remark': return s.remark
  }
}

export function nextMissingStep(s: OrderDialogueState): OrderDialogueStep | null {
  for (const step of ORDER_DIALOGUE_STEPS) {
    if (stepValue(s, step) === null && !s.skipped.includes(step)) return step
  }
  return null
}

export const STEP_QUESTIONS: Record<OrderDialogueStep, string> = {
  customer: '客人的名称叫什么？',
  game: '游戏的名称叫什么？',
  sets: '要做多少套？',
  components: '部件规格怎么定？请说盒子、卡牌、说明书的尺寸/张数/工艺；和历史订单或参照产品一样也可以直接说（可回复「跳过」用历史/默认规格）',
  delivery: '交期（预计出货日期）是哪天？（可回复「跳过」）',
  amount: '订单金额和币种是多少？例如 USD 12000（可回复「跳过」）',
  remark: '还有备注吗？没有就回复「没有」或「跳过」',
}

export function dialogueProgressLines(s: OrderDialogueState): string[] {
  const label: Record<OrderDialogueStep, string> = {
    customer: '客户', game: '游戏', sets: '套数', components: '部件规格',
    delivery: '交期', amount: '金额币种', remark: '备注',
  }
  return ORDER_DIALOGUE_STEPS.map((step) => {
    const v = stepValue(s, step)
    const shown = v !== null ? String(v)
      : step === 'sets' && s.games.some((g) => g.sets !== null)
        ? s.games.map((g) => `${g.name} ${g.sets ?? '待填写'}${g.sets ? ' 套' : ''}`).join('，')
        : s.skipped.includes(step) ? '已跳过' : '待填写'
    return `${label[step]}：${shown}`
  })
}

export type DialogueAdvance =
  | { kind: 'ask'; state: OrderDialogueState; question: string }
  | { kind: 'complete'; state: OrderDialogueState }
  | { kind: 'cancelled' }
  | { kind: 'invalid'; state: OrderDialogueState; message: string }

const CANCEL_RE = /^(取消|算了|不要了|停止|退出)(建单|订单)?[。.!！]?$/
const SKIP_RE = /^(跳过|没有|无|暂无|不填|以后再说)[。.!！]?$/
const BACK_RE = /^(改上一项|上一项|返回上一步|上一步)[。.!！]?$/

function cleanAnswer(text: string): string {
  return text.trim()
    .replace(/^(?:客人的名称|客户的名称|客户名称|客人名称|客户|客人|游戏的话|游戏的名称|游戏名称|游戏|名称|套数|数量|交期|金额|备注)(?:是|叫|为|:|：)?\s*/, '')
    .replace(/[。.!！]+$/, '').trim()
}

export function cleanCustomerName(text: string): string {
  return cleanAnswer(text).replace(/^(?:叫|是)\s*/, '').trim()
}

/** 清洗并拆分游戏名：「游戏的话是 POP 加 OG」→ [POP, OG]；带套数时一并带出 */
export function parseGameAnswer(text: string): { name: string; sets: number | null }[] {
  const cleaned = cleanAnswer(text)
  const parts = cleaned.split(/\s*(?:加|和|与|、|,|，|\+|\/|;)\s*/).map((x) => x.trim()).filter(Boolean)
  const out: { name: string; sets: number | null }[] = []
  for (const part of parts) {
    const m = part.match(/^(.+?)\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千)?\s*(?:套|sets?|units?)$/i)
    const name = cleanAnswer(m ? m[1] : part)
    if (!name || /^(?:套|sets?)$/i.test(name)) continue
    if (!out.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      out.push({ name, sets: m ? parseSetsAnswer(`${m[2]}${m[3] ?? ''}套`) : null })
    }
  }
  return out
}

function syncLegacyGameFields(s: OrderDialogueState) {
  s.gameName = s.games.length ? s.games.map((g) => g.name).join('、') : null
  s.sets = s.games.length === 1 ? s.games[0].sets : null
}

/** 解析逐游戏套数；返回错误文案表示歧义/缺项，不猜 */
export function applySetsAnswer(s: OrderDialogueState, value: string): string | null {
  if (!s.games.length) {
    const sets = parseSetsAnswer(value)
    if (!sets) return '套数要填正整数，例如 5000 套。要做多少套？'
    s.sets = sets
    return null
  }
  const each = value.match(/各\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千)?\s*(?:套|sets?|units?)/i)
  if (each) {
    const sets = parseSetsAnswer(`${each[1]}${each[2] ?? ''}套`)
    if (!sets) return '套数要填正整数，例如各 5000 套。'
    s.games.forEach((g) => { g.sets = sets })
    syncLegacyGameFields(s)
    return null
  }
  const pairs = [...value.matchAll(/([^,，、;；]+?)\s*(\d[\d,]*(?:\.\d+)?)\s*(万|千)?\s*(?:套|sets?|units?)/gi)]
    .map((m) => ({ name: cleanAnswer(m[1]), sets: parseSetsAnswer(`${m[2]}${m[3] ?? ''}套`) }))
    .filter((x) => x.name && x.sets)
  if (pairs.length) {
    const unknown = pairs.filter((x) => !s.games.some((g) => g.name.toLowerCase() === x.name.toLowerCase()))
    if (unknown.length) {
      return `套数里有未在游戏清单中的名称「${unknown.map((x) => x.name).join('、')}」，请确认游戏名称，或先修改游戏为 ${s.games.map((g) => g.name).join('、')}。`
    }
    for (const pair of pairs) {
      const game = s.games.find((g) => g.name.toLowerCase() === pair.name.toLowerCase())!
      game.sets = pair.sets
    }
    const missing = s.games.filter((g) => g.sets === null)
    syncLegacyGameFields(s)
    if (missing.length) return `还缺 ${missing.map((g) => g.name).join('、')} 的套数，请按「${missing[0].name} 3000 套」这样回复。`
    return null
  }
  const single = parseSetsAnswer(value)
  if (single && s.games.length === 1) {
    s.games[0].sets = single
    syncLegacyGameFields(s)
    return null
  }
  if (single) {
    return `有 ${s.games.length} 个游戏（${s.games.map((g) => g.name).join('、')}），请逐个说套数，例如「${s.games.map((g, i) => `${g.name} ${i === 0 ? single : 3000} 套`).join('，')}」；相同可说「各 ${single} 套」。`
  }
  return `套数要逐游戏填，例如「${s.games.map((g) => `${g.name} 5000 套`).join('，')}」。`
}

export function parseSetsAnswer(text: string): number | null {
  const m = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(万|千)?\s*(套|sets?|units?)?/i)
  if (!m) return null
  const n = Number(m[1]) * (m[2] === '万' ? 10000 : m[2] === '千' ? 1000 : 1)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 把一轮答复应用到当前步，返回下一步提问/完成/取消/校验失败 */
export function advanceDialogue(state: OrderDialogueState, rawAnswer: string): DialogueAdvance {
  const answer = rawAnswer.trim()
  if (CANCEL_RE.test(answer)) return { kind: 'cancelled' }
  const s: OrderDialogueState = { ...state, games: (state.games ?? []).map((g) => ({ ...g })), skipped: [...state.skipped], sourceNotes: [...state.sourceNotes] }

  // 修改指定项：「修改客户为 X」「套数改成 5000」
  const edit = answer.match(/^(?:修改|改)(客户|客人|游戏|套数|数量|规格|交期|金额|备注)(?:为|成|:|：)?\s*(.+)$/)
    ?? answer.match(/^(客户|客人|游戏|套数|数量|规格|交期|金额|备注)(?:改成|改为|:|：)\s*(.+)$/)
  if (edit) {
    const stepMap: Record<string, OrderDialogueStep> = {
      客户: 'customer', 客人: 'customer', 游戏: 'game', 套数: 'sets', 数量: 'sets',
      规格: 'components', 交期: 'delivery', 金额: 'amount', 备注: 'remark',
    }
    s.step = stepMap[edit[1]]
    return applyAnswer(s, edit[2])
  }
  if (BACK_RE.test(answer)) {
    const filled = ORDER_DIALOGUE_STEPS.filter((st) => stepValue(s, st) !== null)
    const prev = filled[filled.length - 1]
    if (!prev) return { kind: 'ask', state: s, question: STEP_QUESTIONS[s.step] }
    // 清掉上一项重新问
    setStep(s, prev, null)
    s.skipped = s.skipped.filter((st) => st !== prev)
    s.step = prev
    return { kind: 'ask', state: s, question: `好的，重新填写。${STEP_QUESTIONS[prev]}` }
  }
  return applyAnswer(s, answer)
}

function setStep(s: OrderDialogueState, step: OrderDialogueStep, value: string | number | null) {
  switch (step) {
    case 'customer': s.customerName = value as string | null; break
    case 'game': s.gameName = value as string | null; if (value === null) s.games = []; break
    case 'sets': s.sets = value as number | null; if (value === null) s.games.forEach((g) => { g.sets = null }); break
    case 'components': s.componentsText = value as string | null; break
    case 'delivery': s.deliveryText = value as string | null; break
    case 'amount': s.amountText = value as string | null; break
    case 'remark': s.remark = value as string | null; break
  }
}

function applyAnswer(s: OrderDialogueState, answer: string): DialogueAdvance {
  const step = s.step
  if (SKIP_RE.test(answer)) {
    if (!OPTIONAL.has(step)) {
      return { kind: 'invalid', state: s, message: `这一项是必填的，不能跳过。${STEP_QUESTIONS[step]}` }
    }
    setStep(s, step, null)
    if (!s.skipped.includes(step)) s.skipped.push(step)
    return proceed(s)
  }
  const value = cleanAnswer(answer)
  if (!value) return { kind: 'invalid', state: s, message: `没听清。${STEP_QUESTIONS[step]}` }
  if (step === 'customer') {
    s.customerName = cleanCustomerName(answer).slice(0, 200)
    if (!s.customerName) return { kind: 'invalid', state: s, message: `没听清。${STEP_QUESTIONS[step]}` }
  } else if (step === 'game') {
    const games = parseGameAnswer(answer)
    if (!games.length) return { kind: 'invalid', state: s, message: `没听清。${STEP_QUESTIONS[step]}` }
    s.games = games
    syncLegacyGameFields(s)
  } else if (step === 'sets') {
    const err = applySetsAnswer(s, value)
    if (err) return { kind: 'invalid', state: s, message: err }
  } else if (step === 'amount' && !/\d/.test(value)) {
    return { kind: 'invalid', state: s, message: '金额要带数字，例如 USD 12000；不填可回复「跳过」。' }
  } else {
    setStep(s, step, value.slice(0, step === 'components' ? 2000 : 500))
  }
  s.skipped = s.skipped.filter((st) => st !== step)
  return proceed(s)
}

function proceed(s: OrderDialogueState): DialogueAdvance {
  const next = nextMissingStep(s)
  if (!next) return { kind: 'complete', state: s }
  s.step = next
  return { kind: 'ask', state: s, question: STEP_QUESTIONS[next] }
}

/** 从一句话草稿字段预填已知信息，已知不重复问 */
export function dialogueFromKnown(known: {
  customerName?: string | null
  gameName?: string | null
  sets?: number | null
  games?: { name: string; sets: number | null }[]
  componentsText?: string | null
  deliveryText?: string | null
  amountText?: string | null
  remark?: string | null
  sourceNotes?: string[]
}): OrderDialogueState {
  const s = emptyDialogue()
  s.customerName = known.customerName ? cleanCustomerName(known.customerName) : null
  s.games = known.games?.length
    ? known.games.map((g) => ({ name: cleanAnswer(g.name), sets: g.sets })).filter((g) => g.name)
    : known.gameName ? parseGameAnswer(known.gameName) : []
  if (s.games.length === 1 && s.games[0].sets === null && known.sets) s.games[0].sets = known.sets
  syncLegacyGameFields(s)
  if (!s.games.length) { s.gameName = known.gameName ?? null; s.sets = known.sets ?? null }
  s.componentsText = known.componentsText ?? null
  s.deliveryText = known.deliveryText ?? null
  s.amountText = known.amountText ?? null
  s.remark = known.remark ?? null
  s.sourceNotes = known.sourceNotes ?? []
  s.step = nextMissingStep(s) ?? 'remark'
  return s
}

export function isDialogueComplete(s: OrderDialogueState): boolean {
  return nextMissingStep(s) === null
}

/** 合成一句话交给现有智能建单解析（历史规格/默认材质/来源标注复用） */
export function composeOrderSentence(s: OrderDialogueState): string {
  const parts = [
    s.customerName ? `给 ${s.customerName} 创建订单` : '创建订单',
    s.games.length
      ? s.games.map((g) => g.sets ? `${g.name} ${g.sets} 套` : g.name).join('，')
      : s.gameName && s.sets ? `${s.gameName} ${s.sets} 套` : s.gameName ?? '',
    s.componentsText ?? '',
    s.deliveryText ? `预计出货 ${s.deliveryText}` : '',
    s.amountText ? `总金额 ${s.amountText}` : '',
    s.remark ? `备注：${s.remark}` : '',
  ]
  return parts.filter(Boolean).join('，')
}

export function finalChecklistLines(s: OrderDialogueState): string[] {
  return [
    ...dialogueProgressLines(s),
    ...s.sourceNotes.map((n) => `来源：${n}`),
    '请核对清单，确认无误点下方确认创建；要改哪项直接说「修改套数为…」，取消回复「取消」。',
  ]
}
