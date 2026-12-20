import { describe, expect, it } from 'vitest'

import {
  advanceDialogue,
  composeOrderSentence,
  dialogueFromKnown,
  dialogueProgressLines,
  emptyDialogue,
  finalChecklistLines,
  isDialogueComplete,
} from '@/lib/ai-order-dialogue'
import { classifyIntent } from '@/lib/dashboard-assistant'
import { parseOrderTextByRules } from '@/lib/smart-order-entry'

describe('AI 人机对话逐项收集建订单', () => {
  it('我要下个订单识别为建单意图', () => {
    expect(classifyIntent('我要下个订单', '2026-12-20').intent).toBe('create_order')
  })

  it('一问一答顺序收集，全部完成才出清单', () => {
    let s = emptyDialogue()
    const answers = ['Tiffany', 'OG', '5000套', '盒子 200x200，卡牌 63x88 151张同一背面，说明书 A5', '2027-01-15', 'USD 12000', '没有']
    const questions: string[] = []
    for (const a of answers) {
      const adv = advanceDialogue(s, a)
      if (adv.kind === 'ask') { questions.push(adv.question); s = adv.state }
      else if (adv.kind === 'complete') s = adv.state
      else throw new Error(`unexpected ${adv.kind}`)
    }
    expect(questions[0]).toContain('游戏的名称')
    expect(questions[1]).toContain('多少套')
    expect(isDialogueComplete(s)).toBe(true)
    expect(composeOrderSentence(s)).toContain('Tiffany')
    expect(composeOrderSentence(s)).toContain('OG 5000 套')
    expect(finalChecklistLines(s).join('\n')).toContain('客户：Tiffany')
  })

  it('已知信息不重复问', () => {
    const s = dialogueFromKnown({ customerName: 'Tiffany', gameName: 'OG', sets: 5000 })
    expect(s.step).toBe('components')
  })

  it('可选跳过、必填不能跳过、套数校验', () => {
    let s = dialogueFromKnown({ customerName: 'A', gameName: 'G' })
    const bad = advanceDialogue(s, '很多')
    expect(bad.kind).toBe('invalid')
    const skipSets = advanceDialogue(s, '跳过')
    expect(skipSets.kind).toBe('invalid')
    s = dialogueFromKnown({ customerName: 'A', gameName: 'G', sets: 100 })
    const adv = advanceDialogue(s, '跳过')
    expect(adv.kind).toBe('ask')
    if (adv.kind === 'ask') expect(adv.question).toContain('交期')
  })

  it('修改上一项与修改指定项、取消不建', () => {
    let s = dialogueFromKnown({ customerName: 'A', gameName: 'G', sets: 100 })
    const back = advanceDialogue(s, '改上一项')
    expect(back.kind).toBe('ask')
    if (back.kind === 'ask') { expect(back.state.sets).toBeNull(); s = back.state }
    const edit = advanceDialogue(s, '修改套数为 8000')
    expect(edit.kind).toBe('ask')
    if (edit.kind === 'ask') expect(edit.state.sets).toBe(8000)
    expect(advanceDialogue(s, '取消').kind).toBe('cancelled')
  })
})

describe('多游戏逐个套数（截图回归）', () => {
  it('清洗客户/游戏原句，POP 5000 OG 3000 分别落位', () => {
    let s = emptyDialogue()
    let adv = advanceDialogue(s, '客人的名称叫 Tiffany。')
    expect(adv.kind).toBe('ask'); if (adv.kind !== 'ask') return; s = adv.state
    expect(s.customerName).toBe('Tiffany')
    adv = advanceDialogue(s, '游戏的话是 POP 加 OG。')
    expect(adv.kind).toBe('ask'); if (adv.kind !== 'ask') return; s = adv.state
    expect(s.games).toEqual([{ name: 'POP', sets: null }, { name: 'OG', sets: null }])
    adv = advanceDialogue(s, 'POP 5000 套，OG 3000 套。')
    expect(adv.kind).toBe('ask'); if (adv.kind !== 'ask') return; s = adv.state
    expect(s.games).toEqual([{ name: 'POP', sets: 5000 }, { name: 'OG', sets: 3000 }])
    expect(dialogueProgressLines(s)).toContain('客户：Tiffany')
    expect(dialogueProgressLines(s)).toContain('游戏：POP、OG')
    expect(dialogueProgressLines(s)).toContain('套数：POP 5000 套，OG 3000 套')
    expect(composeOrderSentence(s)).toContain('POP 5000 套，OG 3000 套')
    const { fields } = parseOrderTextByRules(composeOrderSentence(s), { customers: [{ id: 'c1', code: 'C1', name: 'Tiffany' }] })
    expect(fields.products.map((p) => [p.name, p.sets])).toEqual([['POP', 5000], ['OG', 3000]])
  })

  it('多游戏只给一个套数时追问不猜，各套数可共享', () => {
    const s = dialogueFromKnown({ customerName: 'A', games: [{ name: 'POP', sets: null }, { name: 'OG', sets: null }] })
    expect(s.step).toBe('sets')
    const ambiguous = advanceDialogue(s, '5000套')
    expect(ambiguous.kind).toBe('invalid')
    if (ambiguous.kind === 'invalid') expect(ambiguous.message).toContain('逐个说套数')
    const each = advanceDialogue(s, '各 5000 套')
    expect(each.kind).toBe('ask')
    if (each.kind === 'ask') expect(each.state.games.map((g) => g.sets)).toEqual([5000, 5000])
  })

  it('缺一个游戏套数或名称对不上时明确追问', () => {
    const s = dialogueFromKnown({ customerName: 'A', games: [{ name: 'POP', sets: null }, { name: 'OG', sets: null }] })
    const missing = advanceDialogue(s, 'POP 5000 套')
    expect(missing.kind).toBe('invalid')
    if (missing.kind === 'invalid') expect(missing.message).toContain('还缺 OG')
    const unknown = advanceDialogue(s, 'POP 5000 套，XYZ 3000 套')
    expect(unknown.kind).toBe('invalid')
    if (unknown.kind === 'invalid') expect(unknown.message).toContain('XYZ')
  })
})
