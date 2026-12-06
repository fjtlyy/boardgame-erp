/**
 * 配件排序：盒 → 卡牌 → 说明 → 其它
 *   npx tsx scripts/test-sort-components.ts
 */
import {
  accessorySortRank,
  sortBomItemsWithinProducts,
  sortComponentsByAccessoryOrder,
} from '../src/lib/sort-components'

let pass = 0
let fail = 0

function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}`, detail ?? '')
  }
}

console.log('▶ rank')
check('box < card', accessorySortRank('box') < accessorySortRank('card'))
check('card < 说明书', accessorySortRank('card') < accessorySortRank('custom', '说明书'))
check(
  '说明书 < 骰子',
  accessorySortRank('custom', '说明书') < accessorySortRank('custom', '骰子'),
)
check('manual type = 说明', accessorySortRank('manual') === accessorySortRank('custom', '规则书'))
check('rulebook 识别', accessorySortRank('custom', 'Rulebook') < accessorySortRank('custom', 'token'))

console.log('\n▶ sortComponentsByAccessoryOrder')
{
  const input = [
    { id: '1', type: 'custom', alias: '骰子' },
    { id: '2', type: 'card', alias: '主牌' },
    { id: '3', type: 'custom', alias: '说明书' },
    { id: '4', type: 'box', alias: '彩盒' },
    { id: '5', type: 'card', alias: '角色牌' },
  ]
  const sorted = sortComponentsByAccessoryOrder(input, (c) => ({
    type: c.type,
    label: c.alias,
  }))
  check(
    '顺序 盒-卡-卡-说明-其它',
    sorted.map((c) => c.id).join(',') === '4,2,5,3,1',
    sorted.map((c) => c.id),
  )
  check('同类型保持相对顺序', sorted[1].id === '2' && sorted[2].id === '5')
}

console.log('\n▶ sortBomItemsWithinProducts')
{
  const items = [
    { id: 'a1', type: 'card', alias: '牌', productGroup: 'g1', values: {} },
    { id: 'a2', type: 'box', alias: '盒', productGroup: 'g1', values: {} },
    { id: 'b1', type: 'custom', alias: '说明书', productGroup: 'g2', values: { kindLabel: '说明书' } },
    { id: 'b2', type: 'box', alias: '盒', productGroup: 'g2', values: {} },
  ]
  const sorted = sortBomItemsWithinProducts(items)
  check(
    '组间顺序保留，组内重排',
    sorted.map((c) => c.id).join(',') === 'a2,a1,b2,b1',
    sorted.map((c) => c.id),
  )
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail > 0 ? 1 : 0)
