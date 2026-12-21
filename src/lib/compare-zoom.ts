// 新旧版本对比弹窗的局部放大/缩小/移动坐标换算（纯函数，可单测）。
//
// 视图模型：内容层（内嵌 PDF + 蓝/黄批注框）整体做 CSS transform：
//   translate(ox*100%, oy*100%) scale(scale)，transform-origin: 0 0。
// ox/oy 是相对窗格宽/高的比例（不是像素），所以左右两个窗格、叠加窗格
// 共用同一份 view 就能同步缩放平移，看同一局部；窗格尺寸不同也按比例对齐。
// 批注坐标存的是内容坐标（0~1），渲染在变换层内用百分比定位，自动跟随缩放；
// 放大状态下框选时用 screenToContent 把窗格坐标换算回内容坐标，存的仍是 0~1。

export type CompareView = { scale: number; ox: number; oy: number }
export type NormPoint = { x: number; y: number }

export const COMPARE_MIN_SCALE = 0.5
export const COMPARE_MAX_SCALE = 8
export const COMPARE_DEFAULT_VIEW: CompareView = { scale: 1, ox: 0, oy: 0 }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 限制倍率，并把偏移夹在「内容不完全离开窗格」的范围内（放大时贴边、缩小时居中范围）。 */
export function clampCompareView(view: CompareView): CompareView {
  const scale = clamp(view.scale, COMPARE_MIN_SCALE, COMPARE_MAX_SCALE)
  const lo = Math.min(0, 1 - scale)
  const hi = Math.max(0, 1 - scale)
  return { scale, ox: clamp(view.ox, lo, hi), oy: clamp(view.oy, lo, hi) }
}

/** 内容坐标（0~1）→ 窗格坐标（0~1，放大时可超出）。 */
export function contentToScreen(view: CompareView, p: NormPoint): NormPoint {
  return { x: view.ox + view.scale * p.x, y: view.oy + view.scale * p.y }
}

/** 窗格坐标 → 内容坐标；放大框选批注靠它换算，存下的坐标与倍率无关。 */
export function screenToContent(view: CompareView, p: NormPoint): NormPoint {
  return { x: (p.x - view.ox) / view.scale, y: (p.y - view.oy) / view.scale }
}

/** 以窗格内某点（鼠标/双指中心）为中心缩放：该点下的内容位置保持不动。 */
export function zoomCompareAt(view: CompareView, point: NormPoint, factor: number): CompareView {
  const scale = clamp(view.scale * factor, COMPARE_MIN_SCALE, COMPARE_MAX_SCALE)
  const ratio = scale / view.scale
  return clampCompareView({
    scale,
    ox: point.x - (point.x - view.ox) * ratio,
    oy: point.y - (point.y - view.oy) * ratio,
  })
}

/** 拖动平移：delta 为相对窗格宽/高的比例。 */
export function panCompareBy(view: CompareView, delta: NormPoint): CompareView {
  return clampCompareView({ scale: view.scale, ox: view.ox + delta.x, oy: view.oy + delta.y })
}

/**
 * 双指捏合：prevMid/prevDist 为上一帧双指中心（窗格比例坐标）与间距（像素），
 * mid/dist 为当前帧。先按间距比以当前中心缩放，再按中心移动量平移。
 */
export function pinchCompare(
  view: CompareView,
  prevMid: NormPoint,
  prevDist: number,
  mid: NormPoint,
  dist: number,
): CompareView {
  if (!(prevDist > 0) || !(dist > 0)) return view
  const zoomed = zoomCompareAt(view, mid, dist / prevDist)
  return panCompareBy(zoomed, { x: mid.x - prevMid.x, y: mid.y - prevMid.y })
}
