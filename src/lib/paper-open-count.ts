/**
 * 订纸工单「开数」口径（用户 2026-12-20 确认）：
 * 开数 = 备纸尺寸与裁切尺寸之比，即一张备纸按网格可裁出的裁切张数。
 * 横排与旋转 90° 两种排法取大；尺寸解析不了或裁切放不下时返回 null，
 * 页面显示「待确认」，不填 1 冒充。
 */

export type PaperSizeMm = { widthMm: number; heightMm: number }

export type PaperOpenCount = {
  /** 开数：一张备纸可裁出的裁切张数 */
  count: number
  cols: number
  rows: number
  /** 是否旋转 90° 排法更优 */
  rotated: boolean
}

/** 解析 "680×737" / "680x737" / "680*737mm" 等尺寸文本。 */
export function parsePaperSizeMm(value: string | null | undefined): PaperSizeMm | null {
  if (!value?.trim()) return null
  const m = value
    .replace(/[×✕]/g, 'x')
    .match(/(\d+(?:\.\d+)?)\s*[x*]\s*(\d+(?:\.\d+)?)/i)
  if (!m) return null
  const widthMm = Number(m[1])
  const heightMm = Number(m[2])
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) {
    return null
  }
  return { widthMm, heightMm }
}

export function computePaperOpenCount(
  sheetSize: string | null | undefined,
  cutSize: string | null | undefined,
): PaperOpenCount | null {
  const sheet = parsePaperSizeMm(sheetSize)
  const cut = parsePaperSizeMm(cutSize)
  if (!sheet || !cut) return null
  const normalCols = Math.floor(sheet.widthMm / cut.widthMm)
  const normalRows = Math.floor(sheet.heightMm / cut.heightMm)
  const rotatedCols = Math.floor(sheet.widthMm / cut.heightMm)
  const rotatedRows = Math.floor(sheet.heightMm / cut.widthMm)
  const normal = normalCols * normalRows
  const rotated = rotatedCols * rotatedRows
  if (normal <= 0 && rotated <= 0) return null
  return rotated > normal
    ? { count: rotated, cols: rotatedCols, rows: rotatedRows, rotated: true }
    : { count: normal, cols: normalCols, rows: normalRows, rotated: false }
}

/** 开数数值（存量 imposition 列口径）；解析不了为 null。 */
export function paperOpenCountValue(
  sheetSize: string | null | undefined,
  cutSize: string | null | undefined,
): number | null {
  return computePaperOpenCount(sheetSize, cutSize)?.count ?? null
}

/**
 * 四项对账：订纸总数量 = 印刷数量 + 生产放数 + 调机数量。
 * 三项齐全时返回合计；任一缺失返回 null（不猜）。
 */
export function paperOrderTotalSheets(input: {
  goodSheets: number | null | undefined
  productionWasteSheets: number | null | undefined
  debugSheets: number | null | undefined
}): number | null {
  if (
    input.goodSheets == null ||
    input.productionWasteSheets == null ||
    input.debugSheets == null
  ) {
    return null
  }
  return input.goodSheets + input.productionWasteSheets + input.debugSheets
}
