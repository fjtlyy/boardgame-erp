import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  buildOrderFileTree,
  mapCarryScope,
  missingComponentLabels,
  orderFilePath,
  resolveScopeFromText,
  scopeOptionsFromBom,
  type ScopedFileLike,
} from '@/lib/order-file-scope'
import { ORDER_FILE_CATEGORY_LABELS } from '@/lib/order-files'

const bom = [
  { id: 'a-box', type: 'box', productGroup: 'g-a', productName: '游戏A', values: {} },
  { id: 'a-card', type: 'card', productGroup: 'g-a', productName: '游戏A', values: {} },
  { id: 'a-manual', type: 'custom', alias: '说明书', productGroup: 'g-a', productName: '游戏A', values: {} },
  { id: 'b-box', type: 'box', productGroup: 'g-b', productName: '游戏B', values: {} },
  { id: 'b-card', type: 'card', productGroup: 'g-b', productName: '游戏B', values: {} },
  { id: 'b-manual', type: 'custom', alias: '说明书', productGroup: 'g-b', productName: '游戏B', values: {} },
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

describe('类别明确标注', () => { it('印刷/打样稿件名称明确', () => { expect(ORDER_FILE_CATEGORY_LABELS.artwork).toBe('印刷稿件'); expect(ORDER_FILE_CATEGORY_LABELS.sample_photo).toBe('打样稿件') }) })
describe('订单文稿按游戏/部件归属', () => {
  it('树：游戏A/B 各自盒子卡牌说明书独立，旧文件未归属，部件删除进孤儿不丢', () => {
    const files = [
      file({ versionGroupId: '1', componentId: 'a-card', productName: '游戏A', componentLabel: '卡牌' }),
      file({ versionGroupId: '2', componentId: 'b-card', productName: '游戏B', componentLabel: '卡牌' }),
      file({ versionGroupId: '3', category: 'contract' }),
      file({ versionGroupId: '4', componentId: 'deleted-comp', productName: '游戏A', componentLabel: '骰子' }),
    ]
    const tree = buildOrderFileTree(options, files, ['artwork', 'die'])
    expect(tree.products.map((p) => p.productName)).toEqual(['游戏A', '游戏B'])
    expect(tree.products[0].components.map((c) => c.option.label)).toEqual(['盒子', '卡牌', '说明书'])
    expect(tree.products[0].components[1].files).toHaveLength(1)
    expect(tree.products[1].components[1].files).toHaveLength(1)
    expect(tree.unassigned).toHaveLength(1)
    expect(tree.orphan).toHaveLength(1)
  })

  it('版本隔离与缺失细化：A卡牌有图稿不抵 B卡牌，提醒到部件', () => {
    const files = [
      file({ componentId: 'a-card', productName: '游戏A', componentLabel: '卡牌' }),
      file({ versionGroupId: 'd', category: 'die', componentId: 'a-card' }),
    ]
    const labels = missingComponentLabels(options, files, ['artwork', 'die'], ORDER_FILE_CATEGORY_LABELS)
    expect(labels).not.toContain('游戏A·卡牌缺印刷稿件')
    expect(labels).toContain('游戏B·卡牌缺印刷稿件')
    expect(labels).toContain('游戏A·盒子缺印刷稿件')
    expect(labels).not.toContain('游戏B·说明书缺刀模') // 刀模不是必备
    expect(labels.some((l) => l.includes('缺刀模'))).toBe(false)
  })

  it('打样稿件已上传时不误报缺失（缺失按全部文件判定，不受类别筛选影响）', () => {
    const files = [file({ category: 'sample_photo', componentId: 'a-box', productName: '游戏A', componentLabel: '盒子' })]
    const labels = missingComponentLabels(options, files, ['sample_photo'], ORDER_FILE_CATEGORY_LABELS)
    expect(labels.some((l) => l.includes('打样'))).toBe(false) // 打样不是必备
    expect(labels).toContain('游戏A·盒子缺印刷稿件')
    const panel = readFileSync(join(__dirname, '..', 'src/app/(dashboard)/orders/[id]/OrderFilesPanel.tsx'), 'utf8')
    expect(panel).toContain('visibleUploadCategories(filter)')
    expect(panel).toContain('missingByComponent')
    expect(panel).toContain('点此上传')
  })

  it('PDF预览同源放行与Range解析', async () => {
    const { parseRange } = await import('@/lib/order-files')
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid')
    expect(parseRange(null, 1000)).toBeNull()
    const cfg = readFileSync(join(__dirname, '..', 'next.config.ts'), 'utf8')
    expect(cfg).toContain('/api/order-files/:id/download')
    expect(cfg).toContain('SAMEORIGIN')
    const route = readFileSync(join(__dirname, '..', 'src/app/api/order-files/[id]/download/route.ts'), 'utf8')
    expect(route).toContain("frame-ancestors 'self'")
    expect(route).not.toContain('192.168')
  })

  it('助手识别：说清游戏+部件才归属，说不清进未归属', () => {
    expect(resolveScopeFromText('ORD-2026-0001 游戏A 卡牌图稿', options)?.componentId).toBe('a-card')
    expect(resolveScopeFromText('游戏B说明书刀模', options)?.componentId).toBe('b-manual')
    expect(resolveScopeFromText('卡牌图稿', options)).toBeNull()
    expect(resolveScopeFromText('游戏A 图稿', options)).toBeNull()
  })

  it('返单映射：按游戏+部件对应新 id，对应不上不串游戏', () => {
    const target = scopeOptionsFromBom(
      bom.map((c) => ({ ...c, id: `new-${c.id}`, productGroup: `new-${c.productGroup}` })),
    )
    expect(
      mapCarryScope(
        { productName: '游戏B', componentId: 'b-card', componentType: 'card', componentLabel: '卡牌' },
        options,
        target,
      )?.componentId,
    ).toBe('new-b-card')
    expect(
      mapCarryScope(
        { productName: '游戏C', componentId: 'c-card', componentType: 'card', componentLabel: '卡牌' },
        options,
        target,
      ),
    ).toBeNull()
    expect(orderFilePath({ productName: '游戏A', componentLabel: '卡牌', componentId: 'a-card' })).toBe('游戏A / 卡牌')
    expect(orderFilePath({ productName: null, componentLabel: null, componentId: null })).toBe('整单 / 未归属')
  })

  it('迁移 0040 与服务端复核/指派/助手路由静态核查', () => {
    const root = join(__dirname, '..')
    const migration = readFileSync(join(root, 'db/migrations/0040_order_files_by_component.sql'), 'utf8')
    expect(migration).toContain('product_group')
    expect(migration).toContain('component_type')
    expect(migration).toContain("'assign'")
    const server = readFileSync(join(root, 'src/server/order-files.ts'), 'utf8')
    expect(server).toContain('所选部件不属于该订单')
    expect(server).toContain('assignOrderFiles')
    expect(server).toContain('mapCarryScope')
    const assistant = readFileSync(join(root, 'src/server/assistant-file-import.ts'), 'utf8')
    expect(assistant).toContain("route: 'order_file'")
    expect(assistant).toContain('resolveScopeFromText')
    expect(assistant).toContain('未归属')
  })
})
