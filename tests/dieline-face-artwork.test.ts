import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  artworkDrawRect,
  countUploadedArtworkSides,
  faceArtworkKey,
  faceArtworkSlotsForTemplate,
  formatFaceArtworkLabel,
  parseFaceArtworkKey,
  primaryFaceArtworkSlot,
} from '../src/lib/dieline/face-artwork'

test('face artwork slots match rigid, book, flat and box templates', () => {
  assert.deepEqual(faceArtworkSlotsForTemplate('rigid'), [
    'lid_top',
    'lid_front',
    'lid_back',
    'lid_left',
    'lid_right',
    'base_front',
    'base_back',
    'base_left',
    'base_right',
    'base_bottom',
  ])
  assert.deepEqual(faceArtworkSlotsForTemplate('perfect_bound'), [
    'cover',
    'spine',
    'back_cover',
    'inner',
  ])
  assert.deepEqual(faceArtworkSlotsForTemplate('card'), ['front', 'back'])
  assert.deepEqual(faceArtworkSlotsForTemplate('tuck_end'), [
    'front',
    'back',
    'left',
    'right',
    'top',
    'bottom',
  ])
  assert.equal(primaryFaceArtworkSlot('rigid'), 'lid_top')
})

test('artwork draw rect supports cover, contain, stretch and rotation', () => {
  assert.deepEqual(artworkDrawRect(100, 50, 100, 100, 'cover', 0), {
    x: 0,
    y: -25,
    width: 100,
    height: 100,
  })
  assert.deepEqual(artworkDrawRect(100, 50, 100, 100, 'contain', 0), {
    x: 25,
    y: 0,
    width: 50,
    height: 50,
  })
  assert.deepEqual(artworkDrawRect(100, 50, 20, 80, 'stretch', 0), {
    x: 0,
    y: 0,
    width: 100,
    height: 50,
  })
  assert.deepEqual(artworkDrawRect(100, 50, 100, 50, 'contain', 90), {
    x: 37.5,
    y: 0,
    width: 25,
    height: 50,
  })
})

test('face artwork outer/inner key helpers', () => {
  assert.equal(faceArtworkKey('front'), 'front')
  assert.equal(faceArtworkKey('front', 'outer'), 'front')
  assert.equal(faceArtworkKey('front', 'inner'), 'front:inner')

  assert.deepEqual(parseFaceArtworkKey('front'), { slot: 'front', side: 'outer' })
  assert.deepEqual(parseFaceArtworkKey('front:inner'), { slot: 'front', side: 'inner' })

  assert.equal(formatFaceArtworkLabel('front', 'outer'), '正面（外面）')
  assert.equal(formatFaceArtworkLabel('top', 'inner'), '顶面 / 盖面（内面）')

  const counts = countUploadedArtworkSides(
    { front: 'blob:1', back: 'blob:2', 'front:inner': 'blob:3' },
    ['front', 'back', 'left', 'right'],
  )
  assert.deepEqual(counts, { outer: 2, inner: 1, total: 3 })
})
