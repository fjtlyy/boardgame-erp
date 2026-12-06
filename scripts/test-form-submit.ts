/**
 * 端到端：直接调用 server action 函数，测试
 *   1) 合法 values 通过 Zod
 *   2) 非法 values 被拦截（缺必填 / 隐藏字段不必填）
 *   3) datalist 字段被自动 upsert 到 erp.dictionary
 */

// 在 tsx 运行时把 server-only 替换为 noop（仅在测试脚本里）
import Module from 'node:module'
import { resolve as pathResolve } from 'node:path'
type ResolveFn = (request: unknown, ...rest: unknown[]) => unknown
const _origResolve = (Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename
;(Module as unknown as { _resolveFilename: ResolveFn })._resolveFilename = function (
  request: unknown,
  ...rest: unknown[]
) {
  if (request === 'server-only') return pathResolve(__dirname, '_test-noop-server-only.cjs')
  return _origResolve.apply(this, [request, ...rest])
}

import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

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

async function main() {
  // 注意：动态 import，避免在 dotenv 加载前被 eager evaluate
  const { validateAndPersistAccessoryValues } = await import('../src/server/components')
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()

  console.log('▶ 合法卡牌 values：圆角=true 含半径，独立包装=false')
  const okPaper = `测试纸-${Date.now()}`
  const okFinish = `测试工艺-${Date.now()}`
  const r1 = await validateAndPersistAccessoryValues('card', {
    alias: '主牌组',
    quantity: 100,
    shape: 'rect',
    sizeMm: '63x88',
    paperType: okPaper,
    paperWeight: 300,
    colorMode: '4c-4c',
    finish: okFinish,
    roundedCorner: true,
    cornerRadiusMm: 3.5,
    independentPack: false,
  })
  check('合法 values 应通过校验 (ok=true)', r1.ok === true)
  if (r1.ok) {
    check('返回的 values 不包含未知字段', !('unknown' in (r1.values as Record<string, unknown>)))
    check('touchedDictKeys 包含 card.paperType + card.finish',
      r1.touchedDictKeys.includes('card.paperType') && r1.touchedDictKeys.includes('card.finish'))
  }

  // 验证 dictionary 中有这两个新值
  const dict1 = await client.query<{ value: string; usage_count: number }>(
    `SELECT value, usage_count FROM erp.dictionary WHERE group_key='card.paperType' AND value=$1`,
    [okPaper],
  )
  check('paperType 新值被写入字典', dict1.rowCount === 1, dict1.rows[0])

  const dict2 = await client.query<{ value: string; usage_count: number }>(
    `SELECT value, usage_count FROM erp.dictionary WHERE group_key='card.finish' AND value=$1`,
    [okFinish],
  )
  check('finish 新值被写入字典', dict2.rowCount === 1, dict2.rows[0])

  // 二次提交相同值，usage_count 应 +1
  await validateAndPersistAccessoryValues('card', {
    alias: '主牌组',
    quantity: 100,
    shape: 'rect',
    sizeMm: '63x88',
    paperType: okPaper,
    colorMode: '4c-4c',
    roundedCorner: false,
    independentPack: false,
  })
  const dict1b = await client.query<{ usage_count: number }>(
    `SELECT usage_count FROM erp.dictionary WHERE group_key='card.paperType' AND value=$1`,
    [okPaper],
  )
  check('再次提交同值 usage_count=2', dict1b.rows[0]?.usage_count === 2)

  console.log('\n▶ 卡牌：独立包装=false 且 packType/cardsPerPack 为表单默认空串')
  const rPack = await validateAndPersistAccessoryValues('card', {
    alias: '主牌组',
    quantity: 100,
    shape: 'rect',
    sizeMm: '63x88',
    paperType: okPaper,
    paperWeight: 300,
    colorMode: '4c-4c',
    finish: okFinish,
    roundedCorner: true,
    cornerRadiusMm: 3.5,
    independentPack: false,
    packType: '',
    cardsPerPack: '',
  })
  check('空串占位 + 隐藏条件字段应通过 Zod', rPack.ok === true, rPack.ok ? '' : (rPack as { errors: unknown }).errors)

  console.log('\n▶ 非法 values：缺 alias / quantity / shape')
  const r2 = await validateAndPersistAccessoryValues('card', {})
  check('空 values 应失败 (ok=false)', r2.ok === false)
  if (!r2.ok) {
    const paths = r2.errors.map((e) => e.path[0])
    check('错误包含 alias', paths.includes('alias'))
    check('错误包含 quantity', paths.includes('quantity'))
    check('错误包含 shape', paths.includes('shape'))
  }

  console.log('\n▶ 非法 values：圆角=true 缺半径（级联校验）')
  const r3 = await validateAndPersistAccessoryValues('card', {
    alias: 'X',
    quantity: 1,
    shape: 'rect',
    sizeMm: '60x90',
    paperType: '300g',
    colorMode: '4c-4c',
    roundedCorner: true,
    independentPack: false,
  })
  check('roundedCorner=true 缺半径应失败', r3.ok === false)
  if (!r3.ok) {
    check('错误指向 cornerRadiusMm', r3.errors.some((e) => e.path[0] === 'cornerRadiusMm'))
  }

  console.log('\n▶ Box: section 级 showIf 隐藏的字段不应触发必填')
  const r4 = await validateAndPersistAccessoryValues('box', {
    alias: '铁盒A',
    quantity: 50,
    boxType: 'tin',
    outerSizeMm: '300x300x80',
    tinThicknessMm: 0.23,
    tinPrintMethod: 'lithograph',
    tinEmbossed: false,
    hasInsert: false,
  })
  check('boxType=tin 时不要求 outerPaper（section 隐藏）', r4.ok === true, r4.ok ? '' : (r4 as { errors: unknown }).errors)

  // 清理新写入的字典条目
  await client.query(
    `DELETE FROM erp.dictionary WHERE (group_key, value) IN (('card.paperType', $1), ('card.finish', $2))`,
    [okPaper, okFinish],
  )
  await client.end()

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('❌', e)
  process.exit(1)
})
