import { describe,it,expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { visibleUploadCategories } from '@/lib/order-files'
describe('upload buttons follow category filter',()=>{
 it('all shows every category, specific shows only itself',()=>{
  expect(visibleUploadCategories('all')).toEqual(['die','artwork','sample_photo','customer_confirm','contract','other'])
  expect(visibleUploadCategories('sample_photo')).toEqual(['sample_photo'])
  expect(visibleUploadCategories('die')).toEqual(['die'])
 })
 it('panel uses filter for buttons and missing badges',()=>{
  const s=readFileSync('src/app/(dashboard)/orders/[id]/OrderFilesPanel.tsx','utf8')
  expect(s).toContain('visibleUploadCategories(filter)')
  expect(s).toContain("compMissing.filter((c)=>filter==='all'||c===filter)")
  expect(s).not.toContain("category: 'artwork' }, '上传印刷稿件'")
 })
})
