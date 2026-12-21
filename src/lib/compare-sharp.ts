// 新旧版本对比「不失真放大」的纯函数：页码夹边、页面在窗格内的
// contain 盒、画布 backing 分辨率（含像素上限）、窗格坐标↔页面坐标。
// 渲染本身在 PdfSharpPage 组件里用 pdf.js 按当前倍率重绘当前页；
// 这里只算数，可单测。批注坐标存页面坐标（0~1，相对页面盒），与倍率无关。

export type PageBox = { x: number; y: number; w: number; h: number }

/** 画布像素上限：约 16MP（4096×4096），超限降倍率防内存爆。 */
export const COMPARE_CANVAS_MAX_PIXELS = 16_777_216
export const COMPARE_CANVAS_MAX_DIMENSION = 8192

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 请求页码夹到 [1, numPages]；numPages 未知（null/0）时只保证 ≥1。 */
export function clampComparePage(page: number, numPages: number | null | undefined): number {
  const p = Number.isFinite(page) ? Math.floor(page) : 1
  if (!numPages || numPages < 1) return Math.max(1, p)
  return clamp(p, 1, numPages)
}

/**
 * 左右同步翻页时单侧实际显示页：页数不同各自夹边。
 * clamped=true 表示该侧页数不足、显示的是其最后一页（界面要提示）。
 */
export function resolvePanePage(
  requested: number,
  numPages: number | null | undefined,
): { page: number; clamped: boolean } {
  const page = clampComparePage(requested, numPages)
  return { page, clamped: !!numPages && numPages >= 1 && page !== Math.floor(requested) }
}

/**
 * 页面（宽高比 aspect=w/h）在窗格内 contain 的盒子，坐标为窗格比例（0~1）。
 * aspect 未知/非法时整窗格（回退内嵌预览时批注仍按整窗格，兼容旧坐标）。
 */
export function containPageBox(paneW: number, paneH: number, aspect: number | null | undefined): PageBox {
  if (!(paneW > 0) || !(paneH > 0) || !aspect || !(aspect > 0) || !Number.isFinite(aspect)) {
    return { x: 0, y: 0, w: 1, h: 1 }
  }
  const paneAspect = paneW / paneH
  if (aspect >= paneAspect) {
    const h = paneAspect / aspect
    return { x: 0, y: (1 - h) / 2, w: 1, h }
  }
  const w = aspect / paneAspect
  return { x: (1 - w) / 2, y: 0, w, h: 1 }
}

/** 窗格比例坐标 → 页面坐标（0~1，可超出表示点在留白处，调用方再夹）。 */
export function paneToPagePoint(box: PageBox, p: { x: number; y: number }): { x: number; y: number } {
  return { x: (p.x - box.x) / box.w, y: (p.y - box.y) / box.h }
}

/** 页面坐标 → 窗格比例坐标（paneToPagePoint 的逆）。 */
export function pageToPanePoint(box: PageBox, p: { x: number; y: number }): { x: number; y: number } {
  return { x: box.x + p.x * box.w, y: box.y + p.y * box.h }
}

export type CanvasRenderPlan = {
  /** 传给 pdf.js getViewport 的 scale（页面 pt → 画布像素）。 */
  viewportScale: number
  width: number
  height: number
  /** 是否因像素/边长上限被降倍率（界面提示清晰度封顶）。 */
  capped: boolean
}

/**
 * 画布 backing 分辨率计划：100% 时页面 contain 铺满窗格，
 * 放大 viewScale 倍、乘设备像素比后按此重绘，矢量内容不失真。
 * 超过像素上限或单边上限时等比降倍率并标 capped。
 */
export function planCanvasRender(input: {
  paneW: number
  paneH: number
  pageW: number
  pageH: number
  viewScale: number
  dpr?: number
  maxPixels?: number
  maxDimension?: number
}): CanvasRenderPlan {
  const { paneW, paneH, pageW, pageH } = input
  const dpr = clamp(input.dpr && input.dpr > 0 ? input.dpr : 1, 1, 3)
  const maxPixels = input.maxPixels ?? COMPARE_CANVAS_MAX_PIXELS
  const maxDimension = input.maxDimension ?? COMPARE_CANVAS_MAX_DIMENSION
  if (!(paneW > 0) || !(paneH > 0) || !(pageW > 0) || !(pageH > 0)) {
    return { viewportScale: 1, width: 1, height: 1, capped: false }
  }
  const fitScale = Math.min(paneW / pageW, paneH / pageH)
  let scale = fitScale * clamp(input.viewScale || 1, 0.1, 32) * dpr
  let capped = false
  const byPixels = Math.sqrt(maxPixels / (pageW * pageH))
  const byDimension = maxDimension / Math.max(pageW, pageH)
  const cap = Math.min(byPixels, byDimension)
  if (scale > cap) {
    scale = cap
    capped = true
  }
  return {
    viewportScale: scale,
    width: Math.max(1, Math.round(pageW * scale)),
    height: Math.max(1, Math.round(pageH * scale)),
    capped,
  }
}
