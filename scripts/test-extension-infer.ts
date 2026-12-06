import {
  buildPeerNameValueTypeMap,
  inferExtensionValueType,
} from '../src/lib/extension-attr-infer'
import type { ExtensionAttrNode } from '../src/config/accessory-extensions-schema'

let pass = 0
let fail = 0
function check(name: string, ok: boolean) {
  if (ok) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}`)
  }
}

const roots: ExtensionAttrNode[] = [
  {
    id: 'a',
    name: '颜色',
    valueType: 'text',
    value: '红',
    children: [
      {
        id: 'b',
        name: '色号',
        valueType: 'text',
        value: '',
        children: [],
      },
    ],
  },
  { id: 'c', name: '每包张数', valueType: 'number', value: 54, children: [] },
  { id: 'd', name: '封面图', valueType: 'image', value: 'https://x', children: [] },
]

const m = buildPeerNameValueTypeMap(roots, 'x')
check('peer 映射 颜色→text', m.get('颜色') === 'text')
check('peer 排除自身 id（颜色行不映射到自己）', buildPeerNameValueTypeMap(roots, 'a').get('颜色') === undefined)
check('peer 同树其它行 封面图→image', buildPeerNameValueTypeMap(roots, 'x').get('封面图') === 'image')

check('推断 数量→number', inferExtensionValueType('数量') === 'number')
check('推断 是否覆膜→boolean', inferExtensionValueType('是否覆膜') === 'boolean')
check('推断 形状→text', inferExtensionValueType('形状') === 'text')
check('推断 未知→null', inferExtensionValueType('foobar') === null)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
