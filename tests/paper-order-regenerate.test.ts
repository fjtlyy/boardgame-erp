import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  PAPER_GENERATION_RULE_VERSION,
  diffPaperDraftSummary,
  paperDraftAnomalyReasons,
  paperRegenerateDecision,
} from '@/lib/paper-order-regenerate'

describe('订纸草稿按新规则重新生成', () => {
  it('错误草稿 151 版刷新到 2 版：差异逐项列出', () => {
    const diff = diffPaperDraftSummary(
      {
        frontPlates: 151, backPlates: 151, debugSheets: 38000,
        totalSheets: 90000, estimatedCostCents: 257_565_890, source: 'history',
      },
      {
        frontPlates: 2, backPlates: 1, debugSheets: 850,
        totalSheets: 23466, estimatedCostCents: 3_000_000, source: 'history',
      },
    )
    expect(diff.changed).toBe(true)
    expect(diff.changes.join('；')).toContain('正面版数 151 → 2')
    expect(diff.changes.join('；')).toContain('背面版数 151 → 1')
    expect(diff.changes.join('；')).toContain('调机数量 38,000 张 → 850 张')
  })

  it('新旧一致时无差异', () => {
    const s = {
      frontPlates: 2, backPlates: 1, debugSheets: 850,
      totalSheets: 23466, estimatedCostCents: 3_000_000, source: 'history',
    }
    expect(diffPaperDraftSummary(s, { ...s }).changed).toBe(false)
  })

  it('异常草稿醒目标记：版数、调机超印刷数量、成本量级', () => {
    const reasons = paperDraftAnomalyReasons({
      frontPlates: 151, backPlates: 151, debugSheets: 38000,
      goodSheets: 22016, totalSheets: 90000,
      estimatedCostCents: 257_565_890, cardsPerSet: 151,
    })
    expect(reasons.length).toBeGreaterThanOrEqual(3)
    expect(reasons.join('；')).toContain('版数异常')
    expect(reasons.join('；')).toContain('调机数量')
  })

  it('手工草稿需确认覆盖，已确认/已下单拒绝原地重新生成', () => {
    expect(
      paperRegenerateDecision({
        status: 'draft', source: 'manual', orderId: 'o1', componentId: 'c1',
      }),
    ).toEqual({ allowed: true, needsManualConfirm: true })
    expect(
      paperRegenerateDecision({
        status: 'draft', source: 'history', orderId: 'o1', componentId: 'c1',
      }),
    ).toEqual({ allowed: true, needsManualConfirm: false })
    const confirmed = paperRegenerateDecision({
      status: 'confirmed', source: 'history', orderId: 'o1', componentId: 'c1',
    })
    expect(confirmed.allowed).toBe(false)
    if (!confirmed.allowed) expect(confirmed.reason).toContain('退回草稿')
    const ordered = paperRegenerateDecision({
      status: 'ordered', source: 'history', orderId: 'o1', componentId: 'c1',
    })
    expect(ordered.allowed).toBe(false)
    const unlinked = paperRegenerateDecision({
      status: 'draft', source: 'legacy', orderId: null, componentId: null,
    })
    expect(unlinked.allowed).toBe(false)
  })

  it('强制重算绕过指纹跳过，审计记规则版本与前后摘要', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/server/paper-order-generation.ts'),
      'utf8',
    )
    expect(src).toContain('!input.force && existing.spec_fingerprint === fingerprint')
    expect(src).toContain('ruleVersion: PAPER_GENERATION_RULE_VERSION')
    expect(src).toContain('regenerated: Boolean(input.force)')
    expect(PAPER_GENERATION_RULE_VERSION).toContain('production-spoilage')
  })

  it('批量刷新逐条独立执行、失败逐条报告', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/server/paper-order-generation.ts'),
      'utf8',
    )
    expect(src).toContain('previewBatchRegeneratePaperDrafts')
    expect(src).toContain('regeneratePaperDraftBatch')
    expect(src).toContain('succeeded: results.filter')
  })
})

describe('订纸工单多卡关联（0061）', () => {
  it('迁移建一对多关联表、防重唯一、存量回填', () => {
    const sql = readFileSync(
      join(process.cwd(), 'db/migrations/0061_paper_order_card_links.sql'),
      'utf8',
    )
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.paper_order_card_links')
    expect(sql).toContain('UNIQUE (paper_order_id, order_id, component_id)')
    expect(sql).toContain('uq_paper_order_card_links_component')
    expect(sql).toContain('INSERT INTO erp.paper_order_card_links')
    expect(sql).toContain('ON CONFLICT DO NOTHING')
  })

  it('多选关联逐个防重、审计逐条、解除单个关联', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/server/paper-order-manual-link.ts'),
      'utf8',
    )
    expect(src).toContain('linkPaperOrderToCards')
    expect(src).toContain('unlinkPaperOrderCard')
    expect(src).toContain('listPaperOrderCardLinks')
    expect(src).toContain('paper_order_card_links')
  })

  it('重新生成多卡同规格汇总套数、规格不一致不混算警告', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/server/paper-order-generation.ts'),
      'utf8',
    )
    expect(src).toContain('多卡关联汇总')
    expect(src).toContain('不混算')
    expect(src).toContain('aggregateSets')
    // 多卡工单普通保存不按单部件缩水
    expect(src).toContain('multiLinked && !input.aggregateSets')
  })

  it('选择器多选且跨搜索保留已选', () => {
    const src = readFileSync(
      join(
        process.cwd(),
        'src/app/(dashboard)/paper-orders/PaperOrderManualLinkDialog.tsx',
      ),
      'utf8',
    )
    expect(src).toContain('linkPaperOrderToCards')
    expect(src).toContain('已选 {selected.length} 张卡牌')
  })
})
