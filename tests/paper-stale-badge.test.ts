import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { showPaperStaleBadge } from '../src/lib/paper-order-card-link'

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')

describe('订纸过期提示口径：已确认/已下单不提示，只有草稿提示', () => {
  it('草稿过期才显示，已确认/已下单/已取消/历史存量不显示', () => {
    expect(showPaperStaleBadge('draft', true)).toBe(true)
    expect(showPaperStaleBadge('draft', false)).toBe(false)
    for (const s of ['confirmed', 'ordered', 'cancelled', 'legacy']) {
      expect(showPaperStaleBadge(s, true)).toBe(false)
    }
  })

  it('各展示点统一走 showPaperStaleBadge，无「已过期待核对」文案', () => {
    for (const f of [
      'src/app/(dashboard)/orders/[id]/OrderPaperOrdersPanel.tsx',
      'src/app/(dashboard)/paper-orders/[id]/PaperOrderActionsPanel.tsx',
      'src/app/(dashboard)/paper-orders/PaperOrdersClient.tsx',
    ]) {
      const src = read(f)
      expect(src).toContain('showPaperStaleBadge')
      expect(src).not.toContain('已过期待核对')
    }
  })

  it('订单变化时已确认/已下单工单不再被标过期', () => {
    const src = read('src/server/paper-order-generation.ts')
    expect(src).toContain("existing.status === 'confirmed' || existing.status === 'ordered'")
    expect(src).toContain('不再标过期提示核对')
    expect(src).not.toContain('请与供应商核对后手工调整')
  })
})
