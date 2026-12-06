import {
  ACCESSORY_LIST,
  collectDictKeys,
  getAccessorySchema,
  validateBom,
  type ComponentsBom,
} from '../src/config/accessoryConfig'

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

console.log('▶ Registry sanity')
check('注册了至少 2 个配件', ACCESSORY_LIST.length >= 2)
check('所有配件 code 唯一', new Set(ACCESSORY_LIST.map((a) => a.code)).size === ACCESSORY_LIST.length)
check('收集到的 dictKey 非空', collectDictKeys().length > 0)

console.log('\n▶ Card schema: 必填校验')
const cardSchema = getAccessorySchema('card')
{
  const r = cardSchema.safeParse({})
  check('空对象应失败（必填项缺失）', !r.success)
  if (!r.success) {
    const fields = r.error.issues.map((i) => i.path[0])
    check('alias 报必填', fields.includes('alias'))
    check('quantity 报必填', fields.includes('quantity'))
    check('shape 报必填', fields.includes('shape'))
  }
}

console.log('\n▶ Card schema: 级联显隐 - 隐藏字段不应触发必填')
{
  const r = cardSchema.safeParse({
    alias: '主牌组',
    quantity: 100,
    shape: 'rect',
    sizeMm: '63x88',
    paperType: '300g黑芯纸',
    colorMode: '4c-4c',
    roundedCorner: false,
    independentPack: false,
  })
  check('roundedCorner=false 时 cornerRadiusMm 隐藏 → 不必填', r.success, r.success ? '' : (r as { error: unknown }).error)
}

console.log('\n▶ Card schema: 级联显隐 - 显示时需必填')
{
  const r = cardSchema.safeParse({
    alias: '主牌组',
    quantity: 100,
    shape: 'rect',
    sizeMm: '63x88',
    paperType: '300g黑芯纸',
    colorMode: '4c-4c',
    roundedCorner: true,
    independentPack: false,
  })
  check('roundedCorner=true 时缺 cornerRadiusMm 应失败', !r.success)
  if (!r.success) {
    check('错误 path 是 cornerRadiusMm', r.error.issues.some((i) => i.path[0] === 'cornerRadiusMm'))
  }
}

console.log('\n▶ Card schema: shape=custom 时 customShapeNote 必填')
{
  const r = cardSchema.safeParse({
    alias: 'X',
    quantity: 50,
    shape: 'custom',
    sizeMm: '60x90',
    paperType: '300g',
    colorMode: '4c-4c',
    roundedCorner: false,
    independentPack: false,
  })
  check('shape=custom 时缺 customShapeNote 应失败', !r.success)
}

console.log('\n▶ Box schema: section 级 showIf')
const boxSchema = getAccessorySchema('box')
{
  // boxType=tin 时，"材质" 整段隐藏，"铁盒规格" 显示
  const r = boxSchema.safeParse({
    alias: '铁盒',
    quantity: 100,
    boxType: 'tin',
    outerSizeMm: '300x300x80',
    tinThicknessMm: 0.23,
    tinPrintMethod: 'lithograph',
    tinEmbossed: false,
    hasInsert: false,
  })
  check('boxType=tin 时不要求 outerPaper（被 section.showIf 跳过）', r.success, r.success ? '' : (r as { error: unknown }).error)
}

console.log('\n▶ Box schema: 盒型可选；无盒型时材质整段隐藏')
{
  const r = boxSchema.safeParse({
    alias: '散件盒',
    quantity: 2,
    outerSizeMm: '100x100x40',
    hasInsert: false,
  })
  check('未填 boxType 时不必填 outerPaper', r.success, r.success ? '' : (r as { error: unknown }).error)
}

console.log('\n▶ Box schema: 手填盒型（非 tin）显示材质段')
{
  const r = boxSchema.safeParse({
    alias: '礼盒',
    quantity: 1,
    boxType: '手工糊盒',
    outerSizeMm: '200x200x50',
    outerPaper: '157g铜版',
    innerCardboard: '1000g灰板',
    hasInsert: false,
  })
  check('自定义盒型字符串时要求外纸/芯纸', r.success, r.success ? '' : (r as { error: unknown }).error)
}

console.log('\n▶ validateBom: 整体 BOM 校验')
{
  const bom: ComponentsBom = {
    items: [
      {
        id: 'aaaa',
        type: 'card',
        values: {
          alias: '主牌',
          quantity: 100,
          shape: 'rect',
          sizeMm: '63x88',
          paperType: '300g',
          colorMode: '4c-4c',
          roundedCorner: true,
          cornerRadiusMm: 3.5,
          independentPack: false,
        },
      },
      {
        id: 'bbbb',
        type: 'box',
        values: {
          alias: '彩盒',
          quantity: 1,
          boxType: 'tuck',
          outerSizeMm: '300x300x80',
          outerPaper: '157g铜版',
          innerCardboard: '1200g灰板',
          hasInsert: false,
        },
      },
      {
        id: 'cccc',
        type: 'unknown',
        values: {},
      },
    ],
  }
  const r = validateBom(bom)
  check('整体校验返回 ok=false（含未知类型）', r.ok === false)
  if (!r.ok) {
    check('错误指向第三项', r.errors.some((e) => e.itemId === 'cccc'))
    check('前两项无错误', r.errors.every((e) => e.itemId !== 'aaaa' && e.itemId !== 'bbbb'))
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
