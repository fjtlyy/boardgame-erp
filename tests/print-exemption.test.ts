import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { AiActionProposalSchema } from '@/lib/ai-actions'
import { AI_ACTION_REGISTRY, isFileIntent, parseFileCommand } from '@/lib/ai-control'
import { ORDER_TERMINAL_STATUSES } from '@/lib/delivery-board'
import { missingComponentLabels, scopeOptionsFromBom, type ScopedFileLike } from '@/lib/order-file-scope'
import { ORDER_FILE_CATEGORY_LABELS, orderNeedsFiles } from '@/lib/order-files'
import {
  ORDER_HIDDEN_STATUSES,
  ORDER_TERMINAL_ORDER_STATUSES,
  isTerminalOrderStatus,
} from '@/lib/order-status-workflow'
import {
  MISSING_ARTWORK_ORDER_STATUSES,
  ORDER_MISSING_ARTWORK_SQL,
  canManagePrintExemption,
  checkMarkPrintExemption,
  componentMissingPrintFile,
  planExemptionCarry,
  planExemptionMerge,
} from '@/lib/print-exemption'

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

// 合成数据：游戏甲（盒子/卡牌/棋子）、游戏乙（素面盒），不含任何真实订单
const bom = [
  { id: 'a-box', type: 'box', productGroup: 'g-a', productName: '游戏甲', values: {} },
  { id: 'a-card', type: 'card', productGroup: 'g-a', productName: '游戏甲', values: {} },
  { id: 'a-pawn', type: 'custom', alias: '棋子', productGroup: 'g-a', productName: '游戏甲', values: {} },
  { id: 'b-box', type: 'box', productGroup: 'g-b', productName: '游戏乙', values: {} },
]
const options = scopeOptionsFromBom(bom)

function file(partial: Partial<ScopedFileLike>): ScopedFileLike {
  return {
    versionGroupId: 'grp-1',
    category: 'artwork',
    productName: null,
    componentId: null,
    componentLabel: null,
    isCurrent: true,
    deletedAt: null,
    ...partial,
  }
}

describe('统一谓词：缺稿 = 无当前印刷稿且未确认无需印刷稿', () => {
  it('四种组合', () => {
    expect(componentMissingPrintFile({ hasCurrentArtwork: false, exempt: false })).toBe(true)
    expect(componentMissingPrintFile({ hasCurrentArtwork: false, exempt: true })).toBe(false)
    expect(componentMissingPrintFile({ hasCurrentArtwork: true, exempt: false })).toBe(false)
    expect(componentMissingPrintFile({ hasCurrentArtwork: true, exempt: true })).toBe(false)
  })

  it('标记后缺稿标签排除该部件，撤销（标记集清空）后恢复', () => {
    const files = [file({ componentId: 'a-card' }), file({ componentId: 'a-box' })]
    const before = missingComponentLabels(options, files, ['artwork'], ORDER_FILE_CATEGORY_LABELS)
    expect(before).toContain('游戏甲·棋子缺印刷稿件')
    expect(before).toContain('游戏乙·盒子缺印刷稿件')

    const marked = missingComponentLabels(
      options, files, ['artwork'], ORDER_FILE_CATEGORY_LABELS,
      new Set(['a-pawn', 'b-box']),
    )
    expect(marked).toEqual([])

    const revoked = missingComponentLabels(
      options, files, ['artwork'], ORDER_FILE_CATEGORY_LABELS, new Set(['b-box']),
    )
    expect(revoked).toEqual(['游戏甲·棋子缺印刷稿件'])
  })

  it('刀模文件不抵印刷稿，标记后才消除（素面盒只有刀模的情形）', () => {
    const files = [file({ category: 'die', componentId: 'b-box' })]
    const labels = missingComponentLabels(options, files, ['artwork'], ORDER_FILE_CATEGORY_LABELS)
    expect(labels).toContain('游戏乙·盒子缺印刷稿件')
    const marked = missingComponentLabels(
      options, files, ['artwork'], ORDER_FILE_CATEGORY_LABELS, new Set(['b-box']),
    )
    expect(marked).not.toContain('游戏乙·盒子缺印刷稿件')
  })

  it('SQL 谓词与状态白名单：部件级、排除标记、不含已合并/取消', () => {
    expect(ORDER_MISSING_ARTWORK_SQL).toContain('order_component_print_exemptions')
    expect(ORDER_MISSING_ARTWORK_SQL).toContain("f.category = 'artwork'")
    expect(ORDER_MISSING_ARTWORK_SQL).toContain("f.component_id = it->>'id'")
    expect(MISSING_ARTWORK_ORDER_STATUSES).not.toContain('merged')
    expect(MISSING_ARTWORK_ORDER_STATUSES).not.toContain('cancelled')
    expect(MISSING_ARTWORK_ORDER_STATUSES).not.toContain('draft')
  })
})

describe('已合并/已取消订单不进缺稿提醒（根因修复）', () => {
  it('orderNeedsFiles：merged/cancelled/closed/archived/draft 都不提醒', () => {
    for (const s of ['merged', 'cancelled', 'closed', 'order_archived', 'draft']) {
      expect(orderNeedsFiles(s), s).toBe(false)
    }
    for (const s of ['confirmed', 'in_production', 'stocked_awaiting_shipment']) {
      expect(orderNeedsFiles(s), s).toBe(true)
    }
  })

  it('统一终态集合含 merged，各看板口径共用', () => {
    expect(ORDER_TERMINAL_ORDER_STATUSES).toContain('merged')
    expect(ORDER_HIDDEN_STATUSES).toEqual(['cancelled', 'merged'])
    expect(isTerminalOrderStatus('merged')).toBe(true)
    expect(ORDER_TERMINAL_STATUSES).toContain('merged')
  })

  it('首页缺稿查询与各统计排除已合并（接线扫描，防再漏）', () => {
    const orderFiles = read('src/server/order-files.ts')
    expect(orderFiles).toContain(
      "WHERE o.status NOT IN ('draft', 'cancelled', 'closed', 'order_archived', 'merged')",
    )
    // 首页 SQL 已抽到 lib/dashboard-queries（唯一出处，可真实执行回归）
    const dashboard = read('src/lib/dashboard-queries.ts')
    expect(dashboard).toContain("WHERE status::text NOT IN ('cancelled', 'merged')")
    const arAp = read('src/server/ar-ap.ts')
    expect(arAp).toContain("WHERE o.status NOT IN ('cancelled', 'merged')")
    expect(arAp).toContain("status NOT IN ('cancelled','merged','draft')")
    const projection = read('src/server/order-projection.ts')
    expect(projection.match(/NOT IN \('cancelled', 'merged'\)/g)?.length).toBeGreaterThanOrEqual(2)
    const progress = read('src/server/progress-dashboard.ts')
    expect(progress).toContain('ORDER_MISSING_ARTWORK_SQL')
    expect(progress).toContain("'closed','cancelled','merged','order_archived'")
    // 订单列表异常筛选谓词已抽到 lib/order-progress-alert-sql（惰性生成，
    // 预拼对象白占参数事故 2026-12-29），orders.ts 只调用它
    const orders = read('src/server/orders.ts')
    expect(orders).toContain('progressAlertWhereSql(filter.progressAlert, P)')
    const alertSql = read('src/lib/order-progress-alert-sql.ts')
    expect(alertSql).toContain('ORDER_MISSING_ARTWORK_SQL')
    const bulk = read('src/lib/ai-bulk-component-quantity.ts')
    expect(bulk).toContain("'merged'")
  })
})

describe('标记校验与权限', () => {
  it('已有印刷稿不适用；重复标记拒绝', () => {
    expect(checkMarkPrintExemption({ hasCurrentArtwork: true, alreadyExempt: false }).ok).toBe(false)
    expect(checkMarkPrintExemption({ hasCurrentArtwork: false, alreadyExempt: true }).ok).toBe(false)
    expect(checkMarkPrintExemption({ hasCurrentArtwork: false, alreadyExempt: false }).ok).toBe(true)
  })

  it('权限沿用文稿上传：admin/staff 可标，未登录与未知角色拒绝', () => {
    expect(canManagePrintExemption('admin')).toBe(true)
    expect(canManagePrintExemption('staff')).toBe(true)
    expect(canManagePrintExemption(null)).toBe(false)
    expect(canManagePrintExemption(undefined)).toBe(false)
    expect(canManagePrintExemption('agent')).toBe(false)
    const server = read('src/server/order-files.ts')
    expect(server).toContain('canManagePrintExemption(input.actorRole)')
    expect(server).toContain('isTerminalOrderStatus(row.status)')
  })

  it('上传印刷稿自动解除标记的接线（上传/分片/指派/关联/改类别/带入）', () => {
    const server = read('src/server/order-files.ts')
    const clears = server.match(/clearPrintExemptionInTx\(client/g) ?? []
    expect(clears.length).toBeGreaterThanOrEqual(6)
    expect(server).toContain('自动解除「无需印刷稿件」标记')
  })
})

describe('传递规则：复制/历史带入与订单合并', () => {
  const targetBom = [
    { id: 'n-box', type: 'box', productGroup: 'g-a2', productName: '游戏甲', values: {} },
    { id: 'n-card', type: 'card', productGroup: 'g-a2', productName: '游戏甲', values: {} },
    { id: 'n-pawn', type: 'custom', alias: '棋子', productGroup: 'g-a2', productName: '游戏甲', values: {} },
  ]
  const targetOptions = scopeOptionsFromBom(targetBom)

  it('复制/历史：同游戏同部件映射带入', () => {
    const plan = planExemptionCarry({
      sourceExemptions: [{ componentId: 'a-pawn' }],
      sourceOptions: options,
      targetOptions,
      targetComponentIdsWithArtwork: new Set(),
      targetExemptComponentIds: new Set(),
    })
    expect(plan.carry).toEqual([{ targetComponentId: 'n-pawn', sourceComponentId: 'a-pawn' }])
  })

  it('目标已有印刷稿或已标记不带；无对应部件不串带', () => {
    const withArt = planExemptionCarry({
      sourceExemptions: [{ componentId: 'a-pawn' }, { componentId: 'b-box' }],
      sourceOptions: options,
      targetOptions,
      targetComponentIdsWithArtwork: new Set(['n-pawn']),
      targetExemptComponentIds: new Set(),
    })
    expect(withArt.carry).toEqual([])
    expect(withArt.skipped.map((s) => s.reason)).toContain('新订单该部件已有印刷稿')
    expect(withArt.skipped.map((s) => s.reason)).toContain('新订单无对应游戏/部件')
  })

  it('合并：同部件保留标记；目标已标记保留目标；合并后有稿丢弃', () => {
    const plan = planExemptionMerge({
      sourceExemptComponentIds: ['s-pawn', 's-box', 's-card'],
      componentIdMap: { 's-pawn': 't-pawn', 's-box': 't-box', 's-card': 't-card' },
      targetExemptComponentIds: new Set(['t-box']),
      mergedComponentIdsWithArtwork: new Set(['t-card']),
    })
    expect(plan.migrate).toEqual([{ sourceComponentId: 's-pawn', targetComponentId: 't-pawn' }])
    expect(plan.dropped.map((d) => d.sourceComponentId).sort()).toEqual(['s-box', 's-card'])
  })

  it('合并/复制服务端接线存在', () => {
    expect(read('src/server/order-merge.ts')).toContain('planExemptionMerge')
    expect(read('src/server/order-create-core.ts')).toContain('carryPrintExemptionsInTx')
    expect(read('src/server/order-files.ts')).toContain("source: 'history'")
  })
})

describe('AI 自然语言动作注册（确认卡，不绕过）', () => {
  it('注册表登记 file.print_exemption，staff + diff_confirm + 已接通', () => {
    const action = AI_ACTION_REGISTRY.find((a) => a.id === 'file.print_exemption')
    expect(action).toBeDefined()
    expect(action?.permission).toBe('staff')
    expect(action?.confirmTier).toBe('diff_confirm')
    expect(action?.connected).toBe(true)
  })

  it('解析：确认无需 / 恢复需要', () => {
    expect(isFileIntent('这个订单的棋子无需印刷稿件')).toBe(true)
    const mark = parseFileCommand('这个订单的棋子无需印刷稿件')
    expect(mark.mode).toBe('print_exemption')
    expect(mark.printExempt).toBe(true)
    const revoke = parseFileCommand('牛卡盒恢复需要印刷稿')
    expect(revoke.mode).toBe('print_exemption')
    expect(revoke.printExempt).toBe(false)
  })

  it('确认卡 payload 校验通过，执行器复核 expectedBefore', () => {
    const parsed = AiActionProposalSchema.safeParse({
      type: 'set_print_exemption',
      title: '确认无需印刷稿件',
      summary: '确认棋子无需印刷稿件',
      diff: [{ label: '部件文稿要求', before: '需要印刷稿', after: '无需印刷稿件' }],
      adminOnly: false,
      missing: [],
      payload: {
        orderId: '123e4567-e89b-42d3-a456-426614174000',
        orderCode: 'ORD-TEST-1',
        componentId: 'a-pawn',
        componentLabel: '游戏甲·棋子',
        exempt: true,
        originalText: '棋子无需印刷稿件',
        expectedBefore: { printExempt: false },
      },
    })
    expect(parsed.success).toBe(true)
    const executor = read('src/server/mobile-actions.ts')
    expect(executor).toContain("action.type === 'set_print_exemption'")
    expect(executor).toContain('p.expectedBefore.printExempt')
  })
})

describe('迁移 0075', () => {
  it('建表 + 审计实体 + AI 动作约束，幂等写法', () => {
    const sql = read('db/migrations/0075_order_component_print_exemption.sql')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.order_component_print_exemptions')
    expect(sql).toContain('PRIMARY KEY (order_id, component_id)')
    expect(sql).toContain("'order_component'")
    expect(sql).toContain("'set_print_exemption'")
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check')
  })

  it('界面按钮标签写全部件名，弹窗说明后果', () => {
    const panel = read('src/app/(dashboard)/orders/[id]/OrderFilesPanel.tsx')
    expect(panel).toContain('无需印刷稿件，确认')
    expect(panel).toContain('恢复需要印刷稿')
    expect(panel).toContain('已确认无需印刷稿件')
    expect(panel).toContain('不再出现在首页、进度控制台、订单地铁图')
  })
})
