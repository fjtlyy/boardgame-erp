import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  estimateUnitVolume,
  volumeSourceLabel,
  type VolumeComponentInput,
} from '@/lib/unit-volume'
import { estimateProductGroupWeight } from '@/lib/unit-weight'

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

/** 合成数据：同名两组（合并保留两行）+ 无盒组 + 散件 */
const items: VolumeComponentInput[] = [
  {
    id: 'box-a',
    type: 'box',
    alias: '天地盒',
    productGroup: 'g-a',
    productName: '同名游戏',
    values: { quantity: 1, outerSizeMm: '297x210x70', boxType: '天地盒' },
  },
  {
    id: 'card-a',
    type: 'card',
    alias: '主牌组',
    productGroup: 'g-a',
    productName: '同名游戏',
    values: { quantity: 110, sizeMm: '63x88', paperWeight: 300 },
  },
  {
    id: 'box-b',
    type: 'box',
    alias: '白卡盒',
    productGroup: 'g-b',
    productName: '同名游戏',
    values: { quantity: 2, outerSizeMm: '150x100x40', boxType: '白卡盒', paperWeight: 300 },
  },
  {
    id: 'card-c',
    type: 'card',
    alias: '扩展牌',
    productGroup: 'g-c',
    productName: '无盒扩展',
    values: { quantity: 54, sizeMm: '63x88', paperWeight: 300 },
  },
  {
    id: 'tray-c',
    type: 'custom',
    kindCode: 'insert',
    alias: '内托',
    productGroup: 'g-c',
    productName: '无盒扩展',
    values: { quantity: 1, outerSizeMm: '100x80x30' },
  },
  {
    id: 'dice-solo',
    type: 'custom',
    kindCode: 'dice',
    alias: '散件骰子',
    productGroup: null,
    productName: null,
    values: { quantity: 6, outerSizeMm: '20x20x20' },
  },
]
const group = (key: string) =>
  items.filter((it) => (it.productGroup ?? `__solo__:${it.id}`) === key)

describe('单套预估重量按 productGroup（同名不串重）', () => {
  it('同名两组各算各的：g-b 只有白卡盒，不含 g-a 的天地盒与牌组', () => {
    const a = estimateProductGroupWeight(items, 'g-a')
    const b = estimateProductGroupWeight(items, 'g-b')
    expect(a.lines.map((l) => l.label)).toEqual(['天地盒', '主牌组'])
    expect(b.lines.map((l) => l.label)).toEqual(['白卡盒'])
    expect(a.totalG).not.toBe(b.totalG)
  })

  it('散件自成一组，只算自己', () => {
    const solo = estimateProductGroupWeight(items, '__solo__:dice-solo')
    expect(solo.lines).toHaveLength(1)
    expect(solo.totalG).toBe(30) // 骰子默认单重 5g × 6
    expect(solo.usedDefault).toBe(true)
  })

  it('缺规格标 missing，部分和不冒充全重（界面据此标不完整）', () => {
    const noSize: VolumeComponentInput[] = [
      {
        id: 'box-x',
        type: 'box',
        alias: '无尺寸盒',
        productGroup: 'g-x',
        values: { quantity: 1, boxType: '天地盒' },
      },
      {
        id: 'card-x',
        type: 'card',
        alias: '牌',
        productGroup: 'g-x',
        values: { quantity: 10, sizeMm: '63x88', paperWeight: 300 },
      },
    ]
    const w = estimateProductGroupWeight(noSize, 'g-x')
    expect(w.missing.join()).toContain('缺盒子外尺寸')
    expect(w.totalG).not.toBeNull() // 可估部分之和，界面必须标「不完整」
  })
})

describe('单套预估体积口径', () => {
  it('自动只按盒外尺寸：297×210×70 = 4365.9 cm³（4.37 L）', () => {
    const v = estimateUnitVolume(group('g-a'), null)
    expect(v.source).toBe('box')
    expect(v.volumeCm3).toBeCloseTo(4365.9, 1)
    expect(v.liters).toBeCloseTo(4.37, 2)
    expect(volumeSourceLabel(v.source)).toContain('只按盒外尺寸')
  })

  it('多盒/盒单套用量>1：体积乘用量（150×100×40×2 = 1200 cm³）', () => {
    const v = estimateUnitVolume(group('g-b'), null)
    expect(v.volumeCm3).toBe(1200)
    expect(v.lines[0].perSetQty).toBe(2)
  })

  it('无盒自动不猜：null + 点名可指定/手输', () => {
    const v = estimateUnitVolume(group('g-c'), null)
    expect(v.volumeCm3).toBeNull()
    expect(v.missing.join()).toContain('无盒子')
  })

  it('指定配件：各配件外尺寸体积相加（内托 100×80×30=240 cm³）', () => {
    const v = estimateUnitVolume(group('g-c'), {
      mode: 'components',
      componentIds: ['tray-c'],
    })
    expect(v.source).toBe('components')
    expect(v.volumeCm3).toBe(240)
    expect(volumeSourceLabel(v.source)).toContain('体积相加')
  })

  it('指定多配件含缺三维尺寸者：整体标不完整，不给部分和', () => {
    const v = estimateUnitVolume(group('g-c'), {
      mode: 'components',
      componentIds: ['tray-c', 'card-c'], // 卡牌只有二维尺寸
    })
    expect(v.volumeCm3).toBeNull()
    expect(v.missing.join()).toContain('扩展牌')
    expect(v.lines).toHaveLength(1) // 已算出的分项保留供核对
  })

  it('指定配件已不在本商品内：报错点名，不静默忽略', () => {
    const v = estimateUnitVolume(group('g-c'), {
      mode: 'components',
      componentIds: ['box-a'],
    })
    expect(v.volumeCm3).toBeNull()
    expect(v.missing.join()).toContain('已不在本商品内')
  })

  it('手输长宽高覆盖有盒自动口径', () => {
    const v = estimateUnitVolume(group('g-a'), {
      mode: 'manual',
      lengthMm: 200,
      widthMm: 150,
      heightMm: 50,
    })
    expect(v.source).toBe('manual')
    expect(v.volumeCm3).toBe(1500)
  })

  it('盒缺外尺寸：null + 点名缺盒外尺寸', () => {
    const v = estimateUnitVolume(
      [{ id: 'b', type: 'box', alias: '盒', values: { quantity: 1 } }],
      null,
    )
    expect(v.volumeCm3).toBeNull()
    expect(v.missing.join()).toContain('缺盒外尺寸')
  })
})

describe('批1 迁移与页面接线（防复发扫描）', () => {
  it('迁移 0076：订单商品级表 + 形状 CHECK + order_product 审计实体，幂等写法', () => {
    const sql = read('db/migrations/0076_order_product_volume_setting.sql')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.order_product_volume_settings')
    expect(sql).toContain('PRIMARY KEY (order_id, product_group)')
    expect(sql).toContain("mode IN ('components', 'manual')")
    expect(sql).toContain('cardinality(component_ids) >= 1')
    expect(sql).toContain("'order_product'")
    expect(sql).not.toContain('0034') // held 邮箱批不引入
  })

  it('订单详情：一张「商品明细」卡、锚点 #components 保留（批2 已加真验货入口）', () => {
    const page = read('src/app/(dashboard)/orders/[id]/page.tsx')
    expect(page).toContain('id="components"')
    expect(page).toContain('>商品明细</CardTitle>')
    expect(page).not.toContain('>配件规格明细</CardTitle>')
    expect(page).not.toContain('>商品 / 配件分配明细</CardTitle>')
    expect(page).toContain('AccessorySpecsInline')
    expect(page).toContain('单套预估重量')
    expect(page).toContain('单套预估体积')
    expect(page).toContain('（不完整）')
    // 批2 已加验货录入真入口（InspectionEditor），不再是批1 的无按钮状态
    expect(page).toContain('验货录入')
    expect(page).toContain('InspectionEditor')
  })

  it('服务端：权限 requireUser、服务端复核组内配件、审计 order_product', () => {
    const server = read('src/server/order-product-detail.ts')
    expect(server).toContain('await requireUser()')
    expect(server).not.toContain('requireAdmin')
    expect(server).toContain("entityType: 'order_product'")
    expect(server).toContain('指定的配件不属于本商品')
    expect(server).toContain('体积指定表未迁移（0076）')
  })
})
