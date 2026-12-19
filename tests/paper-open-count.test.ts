import { describe, expect, it } from 'vitest'

import {
  computePaperOpenCount,
  paperOpenCountValue,
  paperOrderTotalSheets,
} from '@/lib/paper-open-count'

describe('订纸开数（备纸尺寸与裁切尺寸之比）', () => {
  it('尺寸相等开数 1', () => {
    expect(computePaperOpenCount('680×737', '680×737')).toEqual({
      count: 1, cols: 1, rows: 1, rotated: false,
    })
  })

  it('备纸两倍开数 2', () => {
    expect(paperOpenCountValue('1360×737', '680×737')).toBe(2)
    expect(paperOpenCountValue('680×1474', '680×737')).toBe(2)
  })

  it('网格取整：680×737 裁 63×88 为 10×8=80', () => {
    expect(computePaperOpenCount('680×737', '63×88')?.count).toBe(80)
  })

  it('旋转排法更优时取旋转', () => {
    // 正排 1×1=1，旋转 2×1=2
    const r = computePaperOpenCount('1000×700', '600×400')
    expect(r?.count).toBe(2)
    expect(r?.rotated).toBe(true)
  })

  it('解析不了或放不下返回 null，不填 1 冒充', () => {
    expect(paperOpenCountValue('', '680×737')).toBeNull()
    expect(paperOpenCountValue('680×737', '待确认')).toBeNull()
    expect(paperOpenCountValue('300×400', '680×737')).toBeNull()
    expect(paperOpenCountValue(null, null)).toBeNull()
  })

  it('四项对账：印刷数量+生产放数+调机数量=订纸总数量', () => {
    expect(paperOrderTotalSheets({
      goodSheets: 22016, productionWasteSheets: 369, debugSheets: 450,
    })).toBe(22835)
    expect(paperOrderTotalSheets({
      goodSheets: 22016, productionWasteSheets: null, debugSheets: 450,
    })).toBeNull()
  })
})
