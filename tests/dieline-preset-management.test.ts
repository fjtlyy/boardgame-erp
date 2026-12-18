import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  duplicatePreset,
  exportPresetCollectionJson,
  filterAndSortPresets,
  importPresetCollectionJson,
  mergePresetCollections,
  renamePreset,
  uniquePresetName,
  type DielineUserPreset,
} from '../src/lib/dieline/presets'

const preset: DielineUserPreset = {
  schemaVersion: 2,
  id: 'a',
  name: '客户 A 双插盒',
  templateId: 'tuck_end',
  params: { lengthMm: 120 },
  updatedAt: '2026-12-18',
}

test('preset duplicate and rename generate unique names', () => {
  const copy = duplicatePreset(preset, [preset], '2026-12-19', 'b')
  assert.equal(copy.name, '客户 A 双插盒 副本')
  assert.equal(copy.id, 'b')
  assert.notEqual(copy.params, preset.params)

  const renamed = renamePreset(copy, preset.name, [preset, copy], '2026-12-19')
  assert.equal(renamed.name, '客户 A 双插盒 (2)')
  assert.equal(uniquePresetName('客户 A 双插盒', [preset, renamed]), '客户 A 双插盒 (3)')
})

test('preset collection export/import accepts collection, array and single preset', () => {
  const collection = exportPresetCollectionJson([preset])
  const importedCollection = importPresetCollectionJson(collection)
  assert.equal(importedCollection.ok, true)
  if (importedCollection.ok) assert.equal(importedCollection.presets.length, 1)

  const importedArray = importPresetCollectionJson(JSON.stringify([preset]))
  assert.equal(importedArray.ok, true)

  const importedSingle = importPresetCollectionJson(JSON.stringify(preset))
  assert.equal(importedSingle.ok, true)
})

test('preset collection merge regenerates ids and renames conflicts', () => {
  const merged = mergePresetCollections(
    [preset],
    [preset],
    '2026-12-19',
    (_item, index) => `imported-${index}`,
  )
  assert.equal(merged.imported.length, 1)
  assert.equal(merged.imported[0]?.id, 'imported-0')
  assert.equal(merged.imported[0]?.name, '客户 A 双插盒 (2)')
  assert.equal(merged.skipped, 0)
})

test('preset filter and sort supports name, template and updated order', () => {
  const other: DielineUserPreset = {
    ...preset,
    id: 'c',
    name: '卡牌预设',
    templateId: 'card',
    updatedAt: '2026-12-20',
  }
  assert.deepEqual(
    filterAndSortPresets([preset, other], 'card', 'updated').map((item) => item.id),
    ['c'],
  )
  assert.deepEqual(
    filterAndSortPresets([preset, other], '', 'updated').map((item) => item.id),
    ['c', 'a'],
  )
  assert.deepEqual(
    filterAndSortPresets([preset, other], '', 'template').map((item) => item.id),
    ['c', 'a'],
  )
})
