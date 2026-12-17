import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { classifyIntent } from '@/lib/dashboard-assistant'
import {
  describeDieMatch,
  matchDies,
  parseCardSizeInput,
  parseDieModel,
  type CardDie,
} from '@/lib/die-match'
import { DIE_SEED_MODELS } from '@/lib/die-seed-data'
import { extractTableRows } from '@/server/assistant-file-import'

const seedDies: CardDie[] = DIE_SEED_MODELS.map((model) => ({
  ...parseDieModel(model)!,
  active: true,
}))

describe('刀模型号解析', () => {
  it('解析圆角/把数/国产进口备注，保留原始型号', () => {
    expect(parseDieModel('63X88R3进口刀2把')).toMatchObject({
      model: '63X88R3进口刀2把',
      widthMm: 63,
      heightMm: 88,
      cornerRadiusMm: 3,
    })
    expect(parseDieModel('70X120R2(国产)')).toMatchObject({
      widthMm: 70,
      heightMm: 120,
      cornerRadiusMm: 2,
    })
    expect(parseDieModel('50X90直角')).toMatchObject({
      widthMm: 50,
      heightMm: 90,
      cornerRadiusMm: null,
      note: '直角',
    })
  })

  it('76X1272把 拆为 76x127 + 2把，不误读高 1272', () => {
    expect(parseDieModel('76X1272把')).toMatchObject({
      widthMm: 76,
      heightMm: 127,
      note: '2把',
    })
  })

  it('非法型号返回 null', () => {
    expect(parseDieModel('刀模')).toBeNull()
    expect(parseDieModel('63')).toBeNull()
    expect(parseDieModel('0X88')).toBeNull()
  })
})

describe('卡牌尺寸输入解析', () => {
  it('兼容 x/×/* 与 mm 后缀', () => {
    expect(parseCardSizeInput('63x88')).toEqual({ widthMm: 63, heightMm: 88 })
    expect(parseCardSizeInput('63×88')).toEqual({ widthMm: 63, heightMm: 88 })
    expect(parseCardSizeInput('63*88')).toEqual({ widthMm: 63, heightMm: 88 })
    expect(parseCardSizeInput('63 x 88mm')).toEqual({ widthMm: 63, heightMm: 88 })
    expect(parseCardSizeInput('63x88有刀模吗')).toEqual({ widthMm: 63, heightMm: 88 })
  })

  it('非法输入返回 null', () => {
    expect(parseCardSizeInput('')).toBeNull()
    expect(parseCardSizeInput('63')).toBeNull()
    expect(parseCardSizeInput('0x88')).toBeNull()
    expect(parseCardSizeInput('abc')).toBeNull()
  })
})

describe('刀模匹配', () => {
  it('精确匹配列出同尺寸全部型号', () => {
    const r = matchDies({ widthMm: 63, heightMm: 88 }, seedDies)
    expect(r.kind).toBe('exact')
    if (r.kind !== 'exact') return
    expect(r.sameOrientation.map((d) => d.model)).toEqual([
      '63X88(5把箱子装)',
      '63X88R3进口刀2把',
      '63X88普通刀3把',
    ])
    expect(describeDieMatch(r)[0]).toContain('可用现有刀模')
  })

  it('横竖互换精确单独标注', () => {
    const r = matchDies({ widthMm: 88, heightMm: 63 }, seedDies)
    expect(r.kind).toBe('exact')
    if (r.kind !== 'exact') return
    expect(r.sameOrientation).toHaveLength(0)
    expect(r.swapped.length).toBe(3)
    expect(describeDieMatch(r).join('\n')).toContain('横竖互换')
  })

  it('无精确时给前后最接近两个尺寸组与差值', () => {
    const r = matchDies({ widthMm: 64, heightMm: 90 }, seedDies)
    expect(r.kind).toBe('nearest')
    if (r.kind !== 'nearest') return
    expect(r.smaller).not.toBeNull()
    expect(r.larger).not.toBeNull()
    // 较小两边均不大于 64x90，较大两边均不小于
    expect(r.smaller!.shortSideDiffMm).toBeLessThanOrEqual(0)
    expect(r.smaller!.longSideDiffMm).toBeLessThanOrEqual(0)
    expect(r.larger!.shortSideDiffMm).toBeGreaterThanOrEqual(0)
    expect(r.larger!.longSideDiffMm).toBeGreaterThanOrEqual(0)
    const text = describeDieMatch(r).join('\n')
    expect(text).toContain('需新开刀模或改尺寸')
    expect(text).toContain('较小：')
    expect(text).toContain('较大：')
  })

  it('边界：小于最小尺寸只有较大，大于最大只有较小', () => {
    const small = matchDies({ widthMm: 20, heightMm: 30 }, seedDies)
    expect(small.kind).toBe('nearest')
    if (small.kind === 'nearest') {
      expect(small.smaller).toBeNull()
      expect(small.larger).not.toBeNull()
    }
    const big = matchDies({ widthMm: 300, heightMm: 300 }, seedDies)
    expect(big.kind).toBe('nearest')
    if (big.kind === 'nearest') {
      expect(big.larger).toBeNull()
      expect(big.smaller).not.toBeNull()
    }
  })

  it('停用刀模不参与匹配', () => {
    const dies = seedDies.map((d) =>
      d.widthMm === 63 && d.heightMm === 88 ? { ...d, active: false } : d,
    )
    expect(matchDies({ widthMm: 63, heightMm: 88 }, dies).kind).toBe('nearest')
  })
})

describe('种子清单完整性', () => {
  it('133 条唯一型号全部可解析宽高', () => {
    expect(DIE_SEED_MODELS).toHaveLength(133)
    expect(new Set(DIE_SEED_MODELS).size).toBe(133)
    for (const model of DIE_SEED_MODELS) {
      const p = parseDieModel(model)
      expect(p, model).not.toBeNull()
      expect(p!.widthMm).toBeGreaterThan(0)
      expect(p!.heightMm).toBeGreaterThan(0)
      expect(p!.heightMm).toBeLessThanOrEqual(300)
    }
  })

  it('迁移 0039 种子与清单一致且幂等', () => {
    const sql = readFileSync(join(process.cwd(), 'db/migrations/0039_card_dies.sql'), 'utf8')
    expect(sql).toContain('ON CONFLICT (model) DO NOTHING')
    for (const model of DIE_SEED_MODELS) {
      expect(sql).toContain(`'${model.replace(/'/g, "''")}'`)
    }
  })
})

describe('助手刀模意图', () => {
  it('63x88有刀模吗 → die_query；打开已有刀模 → navigate', () => {
    expect(classifyIntent('63x88有刀模吗', '2026-12-17').intent).toBe('die_query')
    expect(classifyIntent('70×120 的卡牌有现成刀模吗', '2026-12-17').intent).toBe('die_query')
    const nav = classifyIntent('打开已有刀模', '2026-12-17')
    expect(nav.intent).toBe('navigate')
    expect(nav.navHref).toBe('/card-dies')
  })
})

describe('刀模清单导入扫描（复用表格解析）', () => {
  it('CSV 全表扫描去重，只收尺寸开头型号', () => {
    const csv = '序号,型号,查询区\n1,63X88R3,63X88R3\n2,70X120R2(国产),\n3,不是刀模,'
    const rows = extractTableRows('csv', new TextEncoder().encode(csv))
    const models = new Set<string>()
    for (const row of rows)
      for (const cell of row) {
        const t = String(cell ?? '').trim()
        if (/^\d+(?:\.\d+)?\s*[xX×*]/.test(t) && parseDieModel(t)) models.add(t)
      }
    expect([...models]).toEqual(['63X88R3', '70X120R2(国产)'])
  })
})
