import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  artworkDrawRect,
  faceArtworkSlotsForTemplate,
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
