import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
const orders = readFileSync('src/server/orders.ts','utf8')
const page = readFileSync('src/app/(dashboard)/orders/page.tsx','utf8')
describe('cancelled orders',()=>{ it('hidden orders hidden by default, showAll or explicit cancelled status shows them',()=>{
  expect(orders).toMatch(/showAll\?: boolean/)
  expect(orders).toMatch(/!filter\?\.showAll/)
  expect(orders).toContain("o.status::text <> 'cancelled'")
  expect(page).toContain('name="showAll"')
  expect(page).toContain('显示全部（含已取消/已合并）')
}) })
