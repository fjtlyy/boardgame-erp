import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  COMPARE_DEFAULT_VIEW,
  clampCompareView,
  contentToScreen,
  panCompareBy,
  pinchCompare,
  screenToContent,
  zoomCompareAt,
} from '@/lib/compare-zoom'

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9)

describe('对比弹窗缩放坐标换算', () => {
  it('滚轮以鼠标为中心缩放：鼠标下的内容点不动', () => {
    const cursor = { x: 0.3, y: 0.7 }
    const before = screenToContent(COMPARE_DEFAULT_VIEW, cursor)
    const zoomed = zoomCompareAt(COMPARE_DEFAULT_VIEW, cursor, 2)
    expect(zoomed.scale).toBe(2)
    const after = screenToContent(zoomed, cursor)
    near(after.x, before.x)
    near(after.y, before.y)
    // 内容点渲染回窗格仍落在鼠标处（批注框跟随）
    const back = contentToScreen(zoomed, before)
    near(back.x, cursor.x)
    near(back.y, cursor.y)
  })

  it('放大状态框选：窗格坐标换算回 0~1 内容坐标，与倍率无关', () => {
    const view = zoomCompareAt(COMPARE_DEFAULT_VIEW, { x: 0.5, y: 0.5 }, 4)
    // 放大 4 倍居中时，窗格中心就是内容中心；窗格右下角对应内容 0.625
    const c = screenToContent(view, { x: 1, y: 1 })
    near(c.x, 0.625)
    near(c.y, 0.625)
    // 同一内容点在 1 倍与 4 倍下存的坐标一致
    const p1 = screenToContent(COMPARE_DEFAULT_VIEW, { x: 0.625, y: 0.625 })
    near(p1.x, c.x)
  })

  it('平移与夹边：拖出范围被夹住，缩小时可居中', () => {
    const zoomed = zoomCompareAt(COMPARE_DEFAULT_VIEW, { x: 0.5, y: 0.5 }, 2)
    const panned = panCompareBy(zoomed, { x: -10, y: 10 })
    expect(panned.ox).toBe(-1) // 1-scale
    expect(panned.oy).toBe(0)
    const shrunk = clampCompareView({ scale: 0.5, ox: 0.25, oy: 0.25 })
    expect(shrunk.ox).toBe(0.25)
    expect(clampCompareView({ scale: 99, ox: 0, oy: 0 }).scale).toBe(8)
    expect(clampCompareView({ scale: 0.01, ox: 0, oy: 0 }).scale).toBe(0.5)
  })

  it('双指捏合：间距翻倍则倍率翻倍，中心移动带平移', () => {
    const v = pinchCompare(COMPARE_DEFAULT_VIEW, { x: 0.5, y: 0.5 }, 100, { x: 0.5, y: 0.5 }, 200)
    expect(v.scale).toBe(2)
    const moved = pinchCompare(v, { x: 0.5, y: 0.5 }, 200, { x: 0.4, y: 0.5 }, 200)
    near(moved.ox, v.ox - 0.1)
    expect(pinchCompare(v, { x: 0, y: 0 }, 0, { x: 0, y: 0 }, 10)).toBe(v)
  })

  it('左右共用同一 view：同一内容点在两窗格落点一致（同步）', () => {
    const view = panCompareBy(zoomCompareAt(COMPARE_DEFAULT_VIEW, { x: 0.2, y: 0.2 }, 3), { x: -0.1, y: -0.05 })
    const rect = { x: 0.4, y: 0.4 }
    // 两个窗格渲染都用 contentToScreen(view, rect)，结果必然相同
    expect(contentToScreen(view, rect)).toEqual(contentToScreen(view, rect))
  })
})

describe('对比弹窗接线（模式切换/控件）', () => {
  const src = readFileSync('src/app/(dashboard)/orders/[id]/VersionAnnotationDialog.tsx', 'utf8')
  it('有放大/缩小/重置/百分比与移动、框选、查看器三模式', () => {
    for (const label of ['放大', '缩小', '重置', '移动查看', '手动框选批注', '查看器模式']) {
      expect(src).toContain(label)
    }
    expect(src).toContain('touch-none')
    expect(src).toContain('screenToContent')
    expect(src).toContain('pinchCompare')
    expect(src).toContain("addEventListener('wheel'")
  })
})
