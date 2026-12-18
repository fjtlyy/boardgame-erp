import { describe, expect, it } from 'vitest'

import {
  applyMaterialToParams,
  BUILTIN_MATERIALS,
  sanitizeCustomMaterials,
  toggleFavoriteTemplate,
} from '@/lib/dieline/materials'
import {
  defaultParamsByTemplate,
  parseSavedToolState,
} from '@/lib/dieline/presets'

describe('dieline material library and favorites', () => {
  it('includes the user defaults and common board/corrugated materials', () => {
    const byId = Object.fromEntries(BUILTIN_MATERIALS.map((material) => [material.id, material]))
    expect(byId['white-card-300'].gsm).toBe(300)
    expect(byId['coated-card-300'].gsm).toBe(300)
    expect(byId['coated-paper-128'].gsm).toBe(128)
    expect(byId['greyboard-15'].thicknessMm).toBe(1.5)
    expect(byId['greyboard-20'].thicknessMm).toBe(2)
    expect(byId['greyboard-25'].thicknessMm).toBe(2.5)
    expect(byId['corrugated-b'].thicknessMm).toBe(3)
    expect(byId['corrugated-a'].thicknessMm).toBe(5)
    expect(new Set(BUILTIN_MATERIALS.map((material) => material.id)).size).toBe(
      BUILTIN_MATERIALS.length,
    )
  })

  it('applies suggested thickness only to a compatible parameter', () => {
    const whiteCard = BUILTIN_MATERIALS.find((material) => material.id === 'white-card-300')!
    const greyboard = BUILTIN_MATERIALS.find((material) => material.id === 'greyboard-25')!
    const corrugated = BUILTIN_MATERIALS.find((material) => material.id === 'corrugated-b')!

    expect(applyMaterialToParams({ thicknessMm: 0.5 }, whiteCard)).toMatchObject({
      compatible: true,
      appliedKeys: ['thicknessMm'],
      params: { thicknessMm: 0.4 },
    })
    expect(applyMaterialToParams({ boardThicknessMm: 2 }, greyboard).params).toEqual({
      boardThicknessMm: 2.5,
    })
    expect(applyMaterialToParams({ fluteThicknessMm: 1.5 }, corrugated).params).toEqual({
      fluteThicknessMm: 3,
    })
    expect(applyMaterialToParams({ paperThicknessMm: 0.12 }, greyboard)).toMatchObject({
      compatible: false,
      appliedKeys: [],
      params: { paperThicknessMm: 0.12 },
    })
    expect(applyMaterialToParams({ widthMm: 63 }, whiteCard).compatible).toBe(false)
  })

  it('sanitizes custom materials and rejects duplicates or invalid thickness', () => {
    const materials = sanitizeCustomMaterials([
      {
        id: 'custom-1',
        name: '特种纸 350g',
        category: '特种纸',
        gsm: 350,
        thicknessMm: 0.45,
        note: '打样确认',
      },
      {
        id: 'custom-1',
        name: '重复',
        category: '特种纸',
        thicknessMm: 0.4,
      },
      {
        id: 'white-card-300',
        name: '冒充内置',
        category: '纸卡',
        thicknessMm: 0.4,
      },
      {
        id: 'custom-bad',
        name: '过厚',
        category: '自定义',
        thicknessMm: 99,
      },
    ])
    expect(materials).toHaveLength(1)
    expect(materials[0]).toMatchObject({ id: 'custom-1', custom: true, thicknessMm: 0.45 })
  })

  it('toggles favorites without duplicates', () => {
    expect(toggleFavoriteTemplate([], 'drawer')).toEqual(['drawer'])
    expect(toggleFavoriteTemplate(['drawer'], 'board')).toEqual(['drawer', 'board'])
    expect(toggleFavoriteTemplate(['drawer', 'board'], 'drawer')).toEqual(['board'])
  })

  it('restores favorites, custom materials and per-template material choices', () => {
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'drawer',
        paramsByTemplate: defaultParamsByTemplate(),
        layers: {},
        pdfMode: 'annotated',
        category: 'favorites',
        search: '',
        favorites: ['drawer', 'board', 'drawer', 'not-a-template'],
        customMaterials: [
          {
            id: 'custom-1',
            name: '特种纸 350g',
            category: '特种纸',
            gsm: 350,
            thicknessMm: 0.45,
            note: '打样确认',
          },
        ],
        materialByTemplate: {
          drawer: 'greyboard-20',
          board: 'custom-1',
          card: 'missing-material',
          unknown: 'white-card-300',
        },
      }),
    )
    expect(restored?.category).toBe('favorites')
    expect(restored?.favorites).toEqual(['drawer', 'board'])
    expect(restored?.customMaterials).toHaveLength(1)
    expect(restored?.materialByTemplate).toEqual({
      drawer: 'greyboard-20',
      board: 'custom-1',
    })
  })

  it('keeps older schema-v3 state compatible', () => {
    const restored = parseSavedToolState(
      JSON.stringify({
        schemaVersion: 3,
        templateId: 'tuck_end',
        paramsByTemplate: defaultParamsByTemplate(),
        layers: {},
        pdfMode: 'annotated',
        category: 'all',
        search: '',
      }),
    )
    expect(restored?.favorites).toEqual([])
    expect(restored?.customMaterials).toEqual([])
    expect(restored?.materialByTemplate).toEqual({})
  })
})
