/**
 * 客户 / 供应商 CRUD 测试：
 *   - create / update / archive / restore
 *   - listCustomers/listSuppliers 的 activeOnly 过滤
 *   - 重复 code 报错
 */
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
  if (ok) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}`, detail ?? '') }
}

async function main() {
  const C = await import('../src/server/customers')
  const S = await import('../src/server/suppliers')

  const ts = Date.now()
  const customerCode = `T-CUS-${ts}`
  const supplierCode = `T-SUP-${ts}`

  console.log('▶ Customer · 全 CRUD')
  const c1 = await C.createCustomer({
    code: customerCode,
    name: '测试客户 A',
    contactPerson: 'Alice',
    email: 'alice@example.com',
    country: 'US',
    billingAddress: { city: 'New York', line1: '5th Ave 100' },
  })
  check('客户创建成功', c1.ok === true)
  if (!c1.ok) throw new Error('cannot continue')
  const customer = c1.customer
  check('billingAddress 持久化', (customer.billingAddress as { city?: string }).city === 'New York')
  check('默认 active=true', customer.active === true)

  // 重复 code 应失败
  const c2 = await C.createCustomer({ code: customerCode, name: '重复客户' })
  check('重复客户 code 应失败', c2.ok === false &&
    c2.errors[0]?.message.includes('已存在'))

  // update 部分字段
  const c3 = await C.updateCustomer({
    id: customer.id,
    contactPerson: 'Alice Updated',
    notes: '客户已升级',
    billingAddress: { city: 'Boston' },
  })
  check('updateCustomer 部分字段成功', c3.ok === true)
  if (c3.ok) {
    check('contactPerson 已更新', c3.customer.contactPerson === 'Alice Updated')
    check('billingAddress 已替换为新值', (c3.customer.billingAddress as { city?: string }).city === 'Boston')
    check('未传入的 name 保持不变', c3.customer.name === '测试客户 A')
    check('email 未传应保持原值', c3.customer.email === 'alice@example.com')
  }

  // archive
  const c4 = await C.archiveCustomer(customer.id)
  check('archiveCustomer ok', c4.ok === true && c4.ok && !c4.customer.active)

  const listActive = await C.listCustomers({ activeOnly: true })
  check('archive 后默认 list 看不到', !listActive.find((c) => c.id === customer.id))

  const listAll = await C.listCustomers({ activeOnly: false })
  check('archive 后含全部仍能看到', !!listAll.find((c) => c.id === customer.id))

  // restore
  const c5 = await C.restoreCustomer(customer.id)
  check('restoreCustomer 恢复 active=true', c5.ok === true && c5.ok && c5.customer.active)

  console.log('\n▶ Supplier · 全 CRUD')
  const s1 = await S.createSupplier({
    code: supplierCode,
    name: '测试印刷厂 B',
    category: 'printing',
    capabilities: ['卡牌印刷', '烫金'],
    rating: 4,
    contactPerson: 'Bob',
  })
  check('供应商创建成功', s1.ok === true)
  if (!s1.ok) throw new Error('cannot continue')
  const supplier = s1.supplier
  check('capabilities 持久化为数组', supplier.capabilities.length === 2 && supplier.capabilities.includes('烫金'))
  check('rating=4 持久化', supplier.rating === 4)

  // update：替换能力清单 + 改类目
  const s2 = await S.updateSupplier({
    id: supplier.id,
    category: 'metal',
    capabilities: ['铁盒', '铝盒', '压凹凸'],
    rating: 5,
  })
  check('updateSupplier 类目 + 能力 + 评级', s2.ok === true)
  if (s2.ok) {
    check('类目改为 metal', s2.supplier.category === 'metal')
    check('能力清单被替换为 3 项', s2.supplier.capabilities.length === 3)
    check('评级提升到 5', s2.supplier.rating === 5)
    check('未传入的 name 保持不变', s2.supplier.name === '测试印刷厂 B')
  }

  // category 过滤
  const onlyMetal = await S.listSuppliers({ category: 'metal' })
  check('listSuppliers category=metal 能拿到当前供应商', !!onlyMetal.find((x) => x.id === supplier.id))
  const onlyPrint = await S.listSuppliers({ category: 'printing' })
  check('listSuppliers category=printing 不再包含本供应商', !onlyPrint.find((x) => x.id === supplier.id))

  // 重复 code
  const s3 = await S.createSupplier({ code: supplierCode, name: '重复供应商', category: 'other' })
  check('重复供应商 code 应失败', s3.ok === false && s3.errors[0]?.message.includes('已存在'))

  // archive / restore
  const s4 = await S.archiveSupplier(supplier.id)
  check('archiveSupplier ok', s4.ok === true && s4.ok && !s4.supplier.active)

  const sList1 = await S.listSuppliers({ activeOnly: true })
  check('archive 后默认 list 看不到', !sList1.find((x) => x.id === supplier.id))

  const s5 = await S.restoreSupplier(supplier.id)
  check('restoreSupplier 恢复 active=true', s5.ok === true && s5.ok && s5.supplier.active)

  // 清理
  const pg = new Client({ connectionString: process.env.DATABASE_URL })
  await pg.connect()
  await pg.query('DELETE FROM erp.customers WHERE code = $1', [customerCode])
  await pg.query('DELETE FROM erp.suppliers WHERE code = $1', [supplierCode])
  await pg.end()

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('❌', e)
  process.exit(1)
})
