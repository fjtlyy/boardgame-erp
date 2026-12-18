import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'vitest'

import {
  isLoadableArtworkMime,
  orderArtworkFilesForComponent,
  suggestOrderComponentId,
  validateDielineProject,
  type DielineProjectComponent,
} from '../src/lib/dieline/projects'
import { validateOrderFileMeta } from '../src/lib/order-files'

const order = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'ORD-2026-0001',
  title: '游戏 A 全套',
  customerName: 'Customer A',
  status: 'draft',
  games: ['游戏 A', '游戏 B'],
  scopes: [
    {
      productGroup: 'a',
      productName: '游戏 A',
      componentId: 'a-box',
      componentType: 'box',
      label: '盒子',
    },
    {
      productGroup: 'a',
      productName: '游戏 A',
      componentId: 'a-card',
      componentType: 'card',
      label: '卡牌',
    },
    {
      productGroup: 'b',
      productName: '游戏 B',
      componentId: 'b-box',
      componentType: 'box',
      label: '盒子',
    },
  ],
}

test('project validation keeps a linked order snapshot', () => {
  const project = validateDielineProject({
    schemaVersion: 1,
    id: 'project-a',
    name: '项目 A',
    notes: '',
    components: [],
    order,
  })
  assert.equal(project?.order?.code, 'ORD-2026-0001')
  assert.deepEqual(project?.order?.games, ['游戏 A', '游戏 B'])
})

test('project validation rejects a non-uuid order id', () => {
  assert.equal(
    validateDielineProject({
      schemaVersion: 1,
      id: 'project-a',
      name: '项目 A',
      notes: '',
      components: [],
      order: { ...order, id: 'not-an-order' },
    }),
    null,
  )
})

test('migration 0042 links projects to orders without deleting projects', () => {
  const sql = readFileSync('db/migrations/0042_dieline_project_order.sql', 'utf8')
  assert.match(sql, /ADD COLUMN IF NOT EXISTS order_id uuid/)
  assert.match(sql, /REFERENCES erp\.orders\(id\) ON DELETE SET NULL/)
  assert.match(sql, /idx_dieline_projects_order/)
})

test('server validates linked order and searches by code customer game or PO', () => {
  const server = readFileSync('src/server/dieline-projects.ts', 'utf8')
  assert.match(server, /关联订单不存在或已被删除/)
  assert.match(server, /searchDielineProjectOrders/)
  assert.match(server, /o\.code ILIKE/)
  assert.match(server, /o\.components::text ILIKE/)
  assert.match(server, /po_number/)
})


test('project component auto-matches only within its game', () => {
  const component: DielineProjectComponent = {
    id: 'box-a',
    name: '外盒',
    gameName: '游戏 A',
    templateId: 'tuck_end',
    params: {},
    quantity: 1000,
    notes: '',
    updatedAt: '2026-12-18',
  }
  assert.equal(suggestOrderComponentId(component, order), 'a-box')
  assert.equal(
    suggestOrderComponentId({ ...component, gameName: '' }, order),
    undefined,
  )
  assert.equal(
    suggestOrderComponentId({ ...component, orderComponentId: 'b-box' }, order),
    'b-box',
  )
})

test('order file whitelist accepts generated DXF and JSON', () => {
  assert.equal(
    validateOrderFileMeta({
      fileName: 'game-box.dxf',
      mimeType: 'application/dxf',
      sizeBytes: 100,
    }).ok,
    true,
  )
  assert.equal(
    validateOrderFileMeta({
      fileName: 'component.json',
      mimeType: 'application/json',
      sizeBytes: 100,
    }).ok,
    true,
  )
})


test('order artwork reading only returns current artwork for the exact component', () => {
  const base = {
    category: 'artwork',
    componentId: 'a-box',
    mimeType: 'image/png',
    version: 2,
    isCurrent: true,
    deletedAt: null,
  }
  const files = [
    { ...base, id: '1', fileName: 'box-front.png' },
    { ...base, id: '2', fileName: 'box-back.png', componentId: 'b-box' },
    { ...base, id: '3', fileName: 'old.png', isCurrent: false },
    { ...base, id: '4', fileName: 'die.pdf', category: 'die' },
    { ...base, id: '5', fileName: 'deleted.png', deletedAt: '2026-12-18' },
  ]
  assert.deepEqual(
    orderArtworkFilesForComponent(files, 'a-box').map((file) => file.id),
    ['1'],
  )
  assert.equal(isLoadableArtworkMime('image/png'), true)
  assert.equal(isLoadableArtworkMime('application/pdf'), false)
})
