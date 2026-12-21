import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clampComparePage,
  containPageBox,
  pageToPanePoint,
  paneToPagePoint,
  planCanvasRender,
  resolvePanePage,
} from '@/lib/compare-sharp'

describe('compare-sharp 页码同步夹边', () => {
  it('页码夹到总页数内，未知总页数只保证 ≥1', () => {
    expect(clampComparePage(3, 2)).toBe(2)
    expect(clampComparePage(0, 5)).toBe(1)
    expect(clampComparePage(9, null)).toBe(9)
    expect(clampComparePage(Number.NaN, 5)).toBe(1)
  })

  it('左右页数不同各自夹边并标 clamped', () => {
    expect(resolvePanePage(3, 2)).toEqual({ page: 2, clamped: true })
    expect(resolvePanePage(3, 5)).toEqual({ page: 3, clamped: false })
    expect(resolvePanePage(3, null)).toEqual({ page: 3, clamped: false })
  })
})

describe('compare-sharp 页面盒与坐标', () => {
  it('横版页面在方窗格内上下留白，竖版左右留白', () => {
    const wide = containPageBox(400, 400, 2)
    expect(wide).toEqual({ x: 0, y: 0.25, w: 1, h: 0.5 })
    const tall = containPageBox(400, 400, 0.5)
    expect(tall).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 })
    expect(containPageBox(400, 400, null)).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })

  it('窗格↔页面坐标互逆，页面中心对页面中心', () => {
    const box = containPageBox(800, 400, 1)
    const page = paneToPagePoint(box, { x: 0.5, y: 0.5 })
    expect(page).toEqual({ x: 0.5, y: 0.5 })
    expect(pageToPanePoint(box, page)).toEqual({ x: 0.5, y: 0.5 })
    // 留白处换算出页面外坐标，调用方夹到 0~1
    expect(paneToPagePoint(box, { x: 0, y: 0.5 }).x).toBeLessThan(0)
  })
})

describe('compare-sharp 画布分辨率计划', () => {
  it('放大倍率越高 backing 越大，400% 约为 100% 的 4 倍边长', () => {
    const base = { paneW: 600, paneH: 400, pageW: 842, pageH: 595, dpr: 1 }
    const at100 = planCanvasRender({ ...base, viewScale: 1 })
    const at400 = planCanvasRender({ ...base, viewScale: 4 })
    expect(at100.capped).toBe(false)
    expect(at400.width).toBeGreaterThan(at100.width * 3.9)
    expect(at400.height).toBeGreaterThan(at100.height * 3.9)
  })

  it('超像素上限降倍率并标 capped，边长不超上限', () => {
    const plan = planCanvasRender({
      paneW: 1200, paneH: 900, pageW: 2384, pageH: 1684, viewScale: 8, dpr: 2,
    })
    expect(plan.capped).toBe(true)
    expect(plan.width * plan.height).toBeLessThanOrEqual(16_777_216 * 1.01)
    expect(Math.max(plan.width, plan.height)).toBeLessThanOrEqual(8192)
  })

  it('非法尺寸回退 1×1 不崩', () => {
    expect(planCanvasRender({ paneW: 0, paneH: 0, pageW: 0, pageH: 0, viewScale: 2 }).width).toBe(1)
  })
})

describe('compare-sharp 接线（静态核查）', () => {
  const dialog = readFileSync(
    join(process.cwd(), 'src/app/(dashboard)/orders/[id]/VersionAnnotationDialog.tsx'), 'utf8')
  const sharpPage = readFileSync(
    join(process.cwd(), 'src/app/(dashboard)/orders/[id]/PdfSharpPage.tsx'), 'utf8')

  it('pdf.js 分段加载、按倍率防抖重绘、失败回退内嵌预览', () => {
    expect(sharpPage).toContain("import('pdfjs-dist')")
    expect(sharpPage).toContain('rangeChunkSize')
    expect(sharpPage).toContain('disableAutoFetch: true')
    expect(sharpPage).toContain('withCredentials: true')
    expect(sharpPage).toContain('planCanvasRender')
    expect(dialog).toContain('已回退内嵌预览')
    expect(dialog).toContain('上一页')
    expect(dialog).toContain('下一页')
  })

  it('批注按当前页过滤、坐标按页面盒换算', () => {
    expect(dialog).toContain('i.page === page')
    expect(dialog).toContain('paneToPagePoint')
    expect(dialog).toContain('containPageBox')
  })
})
