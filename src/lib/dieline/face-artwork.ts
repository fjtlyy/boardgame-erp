import type { V2TemplateId } from './types'

export type FaceArtworkSlot =
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'lid_top'
  | 'lid_front'
  | 'lid_back'
  | 'lid_left'
  | 'lid_right'
  | 'base_front'
  | 'base_back'
  | 'base_left'
  | 'base_right'
  | 'base_bottom'
  | 'cover'
  | 'spine'
  | 'back_cover'
  | 'inner'

export const FACE_ARTWORK_LABELS: Record<FaceArtworkSlot, string> = {
  front: '正面',
  back: '背面',
  left: '左侧',
  right: '右侧',
  top: '顶面 / 盖面',
  bottom: '底面',
  lid_top: '天盖顶面',
  lid_front: '天盖前侧',
  lid_back: '天盖后侧',
  lid_left: '天盖左侧',
  lid_right: '天盖右侧',
  base_front: '地盒前侧',
  base_back: '地盒后侧',
  base_left: '地盒左侧',
  base_right: '地盒右侧',
  base_bottom: '地盒底面',
  cover: '封面',
  spine: '书脊',
  back_cover: '封底',
  inner: '内页 / 内侧',
}

export type FaceArtworkFit = 'cover' | 'contain' | 'stretch'

export type FaceArtworkSettings = {
  fit: FaceArtworkFit
  rotation: 0 | 90 | 180 | 270
  flipX: boolean
  flipY: boolean
}

export const DEFAULT_FACE_ARTWORK_SETTINGS: FaceArtworkSettings = {
  fit: 'cover',
  rotation: 0,
  flipX: false,
  flipY: false,
}

export type FaceArtworkSide = 'outer' | 'inner'

export const FACE_ARTWORK_SIDE_LABELS: Record<FaceArtworkSide, string> = {
  outer: '外面',
  inner: '内面',
}

export type FaceArtworkKey = FaceArtworkSlot | `${FaceArtworkSlot}:inner`

export type FaceArtworkUrls = Partial<Record<FaceArtworkKey, string>>
export type FaceArtworkNames = Partial<Record<FaceArtworkKey, string>>
export type FaceArtworkSettingsBySlot = Partial<
  Record<FaceArtworkKey, FaceArtworkSettings>
>

export function faceArtworkKey(
  slot: FaceArtworkSlot,
  side: FaceArtworkSide = 'outer',
): FaceArtworkKey {
  return side === 'inner' ? `${slot}:inner` : slot
}

export function parseFaceArtworkKey(key: string): {
  slot: FaceArtworkSlot
  side: FaceArtworkSide
} {
  if (key.endsWith(':inner')) {
    return {
      slot: key.slice(0, -':inner'.length) as FaceArtworkSlot,
      side: 'inner',
    }
  }
  return { slot: key as FaceArtworkSlot, side: 'outer' }
}

export function formatFaceArtworkLabel(
  slot: FaceArtworkSlot,
  side: FaceArtworkSide = 'outer',
): string {
  return `${FACE_ARTWORK_LABELS[slot]}（${FACE_ARTWORK_SIDE_LABELS[side]}）`
}

export function countUploadedArtworkSides(
  urls: FaceArtworkUrls,
  slots: readonly FaceArtworkSlot[],
): { outer: number; inner: number; total: number } {
  let outer = 0
  let inner = 0
  for (const slot of slots) {
    if (urls[faceArtworkKey(slot, 'outer')]) outer += 1
    if (urls[faceArtworkKey(slot, 'inner')]) inner += 1
  }
  return { outer, inner, total: outer + inner }
}

const BOX_SLOTS: FaceArtworkSlot[] = ['front', 'back', 'left', 'right', 'top', 'bottom']
const FLAT_SLOTS: FaceArtworkSlot[] = ['front', 'back']
const BOOK_SLOTS: FaceArtworkSlot[] = ['cover', 'spine', 'back_cover', 'inner']

export function faceArtworkSlotsForTemplate(
  templateId: V2TemplateId,
): FaceArtworkSlot[] {
  if (templateId === 'rigid' || templateId === 'telescopic') {
    return [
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
    ]
  }
  if (
    templateId === 'perfect_bound' ||
    templateId === 'hardcover_case' ||
    templateId === 'dust_jacket' ||
    templateId === 'spiral_book' ||
    templateId === 'booklet_cover' ||
    templateId === 'book_box'
  ) {
    return BOOK_SLOTS
  }
  if (
    templateId === 'card' ||
    templateId === 'card_divider' ||
    templateId === 'board' ||
    templateId === 'player_board' ||
    templateId === 'game_map' ||
    templateId === 'hang_tag' ||
    templateId === 'label' ||
    templateId === 'business_card' ||
    templateId === 'flyer' ||
    templateId === 'postcard' ||
    templateId === 'wrapping_paper' ||
    templateId === 'single_sheet_manual' ||
    templateId === 'accordion_manual' ||
    templateId === 'leaflet'
  ) {
    return FLAT_SLOTS
  }
  return BOX_SLOTS
}

export function primaryFaceArtworkSlot(
  templateId: V2TemplateId,
): FaceArtworkSlot {
  return faceArtworkSlotsForTemplate(templateId)[0] ?? 'front'
}

export function artworkDrawRect(
  panelWidth: number,
  panelHeight: number,
  imageWidth: number,
  imageHeight: number,
  fit: FaceArtworkFit,
  rotation: FaceArtworkSettings['rotation'],
): { x: number; y: number; width: number; height: number } {
  const rotated = rotation === 90 || rotation === 270
  const effectiveImageWidth = rotated ? imageHeight : imageWidth
  const effectiveImageHeight = rotated ? imageWidth : imageHeight
  if (
    panelWidth <= 0 ||
    panelHeight <= 0 ||
    effectiveImageWidth <= 0 ||
    effectiveImageHeight <= 0 ||
    fit === 'stretch'
  ) {
    return { x: 0, y: 0, width: panelWidth, height: panelHeight }
  }
  const scale =
    fit === 'cover'
      ? Math.max(panelWidth / effectiveImageWidth, panelHeight / effectiveImageHeight)
      : Math.min(panelWidth / effectiveImageWidth, panelHeight / effectiveImageHeight)
  const width = effectiveImageWidth * scale
  const height = effectiveImageHeight * scale
  return {
    x: (panelWidth - width) / 2,
    y: (panelHeight - height) / 2,
    width,
    height,
  }
}
