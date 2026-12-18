import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  accessoryLastValuesKey,
  legacyAccessoryLastValuesKey,
} from '@/lib/accessory-last-values-key'
import {
  hasComponentKind,
  resolveComponentKind,
  unknownKindLabels,
} from '@/lib/component-kind'
import { resolveScopeFromText, scopeOptionsFromBom } from '@/lib/order-file-scope'
import {
  buildProductsDraft,
  parseOrderTextByRules,
  resolveProductHistoryContext,
  type HistoryCandidate,
} from '@/lib/smart-order-entry'

// 合成数据（客户/产品均为虚构）
const NOW = new Date('2026-12-18T00:00:00Z')
const CUSTOMERS = [{ id: 'cust-a', code: 'CUSTA', name: '阿尔法游戏' }]

const migration = readFileSync(
  join(process.cwd(), 'db/migrations/0050_template_retirement_kind_code.sql'),
  'utf8',
)
const ordersServer = readFileSync(join(process.cwd(), 'src/server/orders.ts'), 'utf8')
const productsServer = readFileSync(join(process.cwd(), 'src/server/products.ts'), 'utf8')
const smartServer = readFileSync(
  join(process.cwd(), 'src/server/smart-order-entry.ts'),
  'utf8',
)

describe('kind_code 受控映射', () => {
  it('说明书的各种历史写法映射同一代码，显示名保留原写法', () => {
    for (const label of ['说明书', '规则书', '手册', 'manual', 'Rule Book', ' 说明书 ']) {
      const r = resolveComponentKind({ type: 'custom', kindLabel: label })
      expect(r.kindCode).toBe('manual')
      expect(r.known).toBe(true)
      expect(r.kindLabel).toBe(label.trim())
    }
  })

  it('盒子/卡牌/棋子/骰子/内托等种类收口，包含映射长别名优先', () => {
    expect(resolveComponentKind({ type: 'box' }).kindCode).toBe('box')
    expect(resolveComponentKind({ type: 'card' }).kindCode).toBe('card')
    expect(resolveComponentKind({ type: 'custom', kindLabel: '基础卡牌' }).kindCode).toBe('card')
    expect(resolveComponentKind({ type: 'custom', kindLabel: '木质棋子' }).kindCode).toBe('pawn')
    expect(resolveComponentKind({ type: 'custom', kindLabel: '骰子' }).kindCode).toBe('dice')
    // 内盒是内托，不是盒子
    expect(resolveComponentKind({ type: 'custom', kindLabel: '内盒' }).kindCode).toBe('insert')
    expect(resolveComponentKind({ type: 'custom', kindLabel: '游戏版图' }).kindCode).toBe('board')
  })

  it('已落库 kindCode 优先；清单外代码不信任，按标签重算', () => {
    expect(
      resolveComponentKind({ type: 'custom', kindCode: 'dice', kindLabel: '说明书' }).kindCode,
    ).toBe('dice')
    expect(
      resolveComponentKind({ type: 'custom', kindCode: 'bogus', kindLabel: '说明书' }).kindCode,
    ).toBe('manual')
  })

  it('未知种类保留 custom 不猜，并可列清单报告', () => {
    const comps = [
      { type: 'custom', kindLabel: '磁吸配件' },
      { type: 'custom', kindLabel: '磁吸配件' },
      { type: 'custom', kindLabel: '说明书' },
      { type: 'custom', kindLabel: '夜光粉' },
    ]
    expect(resolveComponentKind(comps[0])).toMatchObject({ kindCode: 'custom', known: false })
    expect(unknownKindLabels(comps)).toEqual([
      { label: '磁吸配件', count: 2 },
      { label: '夜光粉', count: 1 },
    ])
    expect(hasComponentKind(comps, 'manual')).toBe(true)
    expect(hasComponentKind(comps, 'dice')).toBe(false)
  })
})

describe('最近值键按 kind_code 并键', () => {
  it('说明书/规则书/manual 同键，card/box 沿用原键', () => {
    expect(accessoryLastValuesKey('custom', { kindLabel: '说明书' })).toBe('kind:manual')
    expect(accessoryLastValuesKey('custom', { kindLabel: '规则书' })).toBe('kind:manual')
    expect(accessoryLastValuesKey('custom', { kindLabel: 'manual' })).toBe('kind:manual')
    expect(accessoryLastValuesKey('card', {})).toBe('card')
    expect(accessoryLastValuesKey('box', {})).toBe('box')
  })

  it('未知种类保留 custom:<kindLabel>，旧键可构造兜底', () => {
    expect(accessoryLastValuesKey('custom', { kindLabel: '磁吸配件' })).toBe('custom:磁吸配件')
    expect(legacyAccessoryLastValuesKey('custom', { kindLabel: '说明书' })).toBe('custom:说明书')
  })
})

describe('AI 建单按 kind_code 补齐', () => {
  it('历史说明书写「规则书」也认 manual，明示说明书规格覆盖同一部件不重复生成', () => {
    const history: HistoryCandidate[] = [
      {
        productName: 'ALPHA',
        orderId: 'order-alpha',
        orderCode: 'ORD-ALPHA',
        orderTitle: 'ALPHA 量产',
        orderDate: '2026-11-01',
        customerId: 'cust-a',
        customerName: '阿尔法游戏',
        sameCustomer: true,
        sets: 9999,
        currency: 'USD',
        totalAmount: 88888,
        components: [
          {
            type: 'card',
            alias: '卡牌',
            values: { alias: '卡牌', quantity: 40, sizeMm: '57 x 87', paperType: 'ALPHA卡纸' },
          },
          {
            type: 'box',
            alias: '外盒',
            values: { alias: '外盒', quantity: 1, outerSizeMm: 'ALPHA盒尺寸' },
          },
          {
            type: 'custom',
            alias: '规则书',
            values: {
              alias: '规则书',
              kindLabel: '规则书',
              quantity: 1,
              sizeMm: 'ALPHA说明书尺寸',
              fold: 'ALPHA折法',
            },
          },
        ],
      },
    ]
    const text =
      '给阿尔法游戏创建一个订单产品数量如下: ALPHA 1,000 units BETA: 2,000 units。说明书尺寸 100x140mm。'
    const { fields, sources } = parseOrderTextByRules(text, { customers: CUSTOMERS, now: NOW })
    const resolved = resolveProductHistoryContext(history, {
      customerId: 'cust-a',
      productNames: ['ALPHA', 'BETA'],
      referenceName: null,
      now: NOW,
    })
    const { products } = buildProductsDraft(fields, sources, resolved.context)
    const comps = products[0].components
    expect(comps.map((c) => c.kindCode)).toEqual(['card', 'box', 'manual'])
    const manuals = comps.filter((c) => c.kindCode === 'manual')
    expect(manuals).toHaveLength(1)
    expect(manuals[0].values.kindLabel).toBe('规则书')
    expect(manuals[0].values.fold).toBe('ALPHA折法')
  })
})

describe('文件归属按 kind_code', () => {
  it('规则书部件可被「说明书文件」一句话归属', () => {
    const options = scopeOptionsFromBom([
      { id: 'c1', type: 'card', alias: '卡牌', values: {}, productGroup: 'g1', productName: 'ALPHA' },
      {
        id: 'c2',
        type: 'custom',
        alias: '规则书',
        values: { kindLabel: '规则书' },
        productGroup: 'g1',
        productName: 'ALPHA',
      },
    ])
    expect(options.find((o) => o.componentId === 'c2')?.kindCode).toBe('manual')
    expect(resolveScopeFromText('ALPHA 说明书文件', options)?.componentId).toBe('c2')
    expect(resolveScopeFromText('ALPHA 卡牌文件', options)?.componentId).toBe('c1')
  })
})

describe('模板退役（停写 + 停读通用）', () => {
  it('订单保存不再写 product_templates', () => {
    expect(ordersServer).not.toContain('touchProductTemplateInTx')
    expect(ordersServer).toContain('touchProductIdentityInTx')
  })

  it('兼容读取改走商品库，无客户不回退通用模板', () => {
    expect(productsServer).not.toContain('FROM erp.product_templates')
    expect(productsServer).toContain('if (!trimmed || !customerId) return null')
    expect(smartServer).not.toContain('FROM erp.product_templates')
  })

  it('改名/合并入口管理员 + 审计 + 别名留痕', () => {
    expect(productsServer).toContain('export async function renameCustomerProduct')
    expect(productsServer).toContain('export async function mergeCustomerProducts')
    expect(productsServer).toContain('merged_into_id')
    expect(productsServer).toContain('rememberProductNameAliasInTx')
    expect(productsServer).toContain('不能跨客户合并商品')
  })
})

describe('迁移 0050', () => {
  it('模板合并进商品库后归档，通用行隔离标注', () => {
    expect(migration).toContain('INSERT INTO erp.products')
    expect(migration).toContain('ON CONFLICT (customer_id, normalized_name) DO NOTHING')
    expect(migration).toContain('retired_at')
    expect(migration).toContain('generic-archived')
    expect(migration).toContain('WHERE retired_at IS NULL')
  })

  it('kindCode 回填订单/商品库/模板且不 bump updated_at', () => {
    expect(migration).toContain('erp.component_kind_code')
    expect(migration).toContain('DISABLE TRIGGER trg_orders_updated_at')
    expect(migration).toContain('ENABLE TRIGGER trg_orders_updated_at')
    expect(migration).toContain("'kindCode'")
  })

  it('最近值旧键改 kind:<code>，未知种类不动', () => {
    expect(migration).toContain("'kind:' || v_code")
    expect(migration).toContain("IF v_code = 'custom' THEN")
  })
})
