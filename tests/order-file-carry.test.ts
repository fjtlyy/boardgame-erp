import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  planHistoricalArtworkCarry,
  type HistoricalFileCandidate,
} from '@/lib/order-file-carry'
import { mapCarryScope, scopeOptionsFromBom } from '@/lib/order-file-scope'

function cand(partial: Partial<HistoricalFileCandidate>): HistoricalFileCandidate {
  return {
    id: 'f1',
    orderId: 'o1',
    orderCode: 'ORD-1',
    orderCreatedAt: '2026-12-01T00:00:00Z',
    versionGroupId: 'g1',
    version: 1,
    isCurrent: true,
    versionStatus: 'confirmed',
    category: 'artwork',
    productName: 'OG',
    componentId: 'c1',
    componentType: 'box',
    componentLabel: '盒子',
    fileName: '盒子.ai',
    ...partial,
  }
}

describe('历史文稿带入规划', () => {
  it('同产品带入，确认生产版优先于更新的草稿版', () => {
    const planned = planHistoricalArtworkCarry({
      targetProductNames: ['og'],
      candidates: [
        cand({ id: 'v2draft', version: 2, isCurrent: true, versionStatus: 'draft' }),
        cand({ id: 'v1confirmed', version: 1, isCurrent: false, versionStatus: 'confirmed' }),
      ],
      existing: [],
    })
    expect(planned.map((p) => p.id)).toEqual(['v1confirmed'])
  })

  it('跨历史订单同名文件只取最近确认版，不同部件各带一份', () => {
    const planned = planHistoricalArtworkCarry({
      targetProductNames: ['OG'],
      candidates: [
        cand({ id: 'old', orderCreatedAt: '2026-11-01T00:00:00Z' }),
        cand({
          id: 'new',
          orderId: 'o2',
          orderCode: 'ORD-2',
          orderCreatedAt: '2026-12-10T00:00:00Z',
          versionGroupId: 'g2',
        }),
        cand({
          id: 'cards',
          versionGroupId: 'g3',
          componentType: 'card',
          componentLabel: '卡牌',
          fileName: '卡牌.ai',
        }),
      ],
      existing: [],
    })
    expect(planned.map((p) => p.id).sort()).toEqual(['cards', 'new'])
  })

  it('无历史/异产品/合同类别不带，目标已有同名跳过（补救幂等）', () => {
    expect(
      planHistoricalArtworkCarry({
        targetProductNames: ['OG'],
        candidates: [
          cand({ id: 'other', productName: 'POP' }),
          cand({ id: 'contract', versionGroupId: 'g9', category: 'contract', fileName: '合同.pdf' }),
        ],
        existing: [],
      }),
    ).toEqual([])
    expect(
      planHistoricalArtworkCarry({
        targetProductNames: ['OG'],
        candidates: [cand({})],
        existing: [
          {
            category: 'artwork',
            productName: 'OG',
            componentId: 'nc1',
            fileName: '盒子.ai',
            sourceFileId: 'f1',
          },
        ],
      }),
    ).toEqual([])
  })

  it('部件映射按游戏名归一对应到新订单部件，不串游戏', () => {
    const source = scopeOptionsFromBom([
      { id: 's1', type: 'box', productName: 'OG', productGroup: 'sg', values: {} },
    ])
    const target = scopeOptionsFromBom([
      { id: 't1', type: 'box', productName: ' og ', productGroup: 'tg', values: {} },
      { id: 't2', type: 'box', productName: 'POP', productGroup: 'tg2', values: {} },
    ])
    const mapped = mapCarryScope(
      { productName: 'OG', componentId: 's1', componentType: 'box', componentLabel: '盒子' },
      source,
      target,
    )
    expect(mapped?.componentId).toBe('t1')
  })

  it('接线：建单核心自动带入、补救入口与引用隔离', () => {
    const core = readFileSync(join(process.cwd(), 'src/server/order-create-core.ts'), 'utf8')
    const server = readFileSync(join(process.cwd(), 'src/server/order-files.ts'), 'utf8')
    const panel = readFileSync(
      join(process.cwd(), 'src/app/(dashboard)/orders/[id]/OrderFilesPanel.tsx'),
      'utf8',
    )
    // AI 起草等路径不传 carryFileIds 时自动按同客户同产品带入
    expect(core).toContain('carryHistoricalArtworkInTx')
    expect(core).toContain('skipAutoCarryArtwork')
    // 引用行：字节不复制（content NULL）、独立版本组（新版不影响旧链）、标来源
    expect(server).toContain('历史带入引用：来源')
    expect(server).toContain('randomUUID()')
    expect(server).toContain("o.status::text NOT IN ('cancelled', 'merged')")
    // 已建空草稿补救入口与无历史明示
    expect(panel).toContain('从历史订单带入文稿')
    expect(panel).toContain('未找到同客户')
  })
})
