import { describe, expect, it } from 'vitest'

import {
  advanceDialogue,
  composeOrderSentence,
  dialogueFromKnown,
  emptyDialogue,
  finalChecklistLines,
  isDialogueComplete,
} from '@/lib/ai-order-dialogue'
import { classifyIntent } from '@/lib/dashboard-assistant'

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
