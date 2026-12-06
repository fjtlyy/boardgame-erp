/** 卡牌排版与预印成本核算 — 物理与业务常量（Core Rules） */

export const MAX_SHEET_WIDTH_MM = 1020
export const MAX_SHEET_HEIGHT_MM = 720

export const MIN_SHEET_WIDTH_MM = 540
export const MIN_SHEET_HEIGHT_MM = 360

export const BITE_MARGIN_MM = 10
export const PULL_MARGIN_MM = 5

export const REEL_WIDTHS_MM = [550, 600, 630, 650, 680, 700, 720, 750, 1100] as const

export const FLAT_SHEETS_MM: ReadonlyArray<readonly [number, number]> = [
  [787, 1092],
  [889, 1194],
] as const

/** @deprecated 使用 MAX_COLS_ALONG_LENGTH / MAX_ROWS_ACROSS_WIDTH */
export const MAX_GRID = 11

/** 走纸向列数上限 */
export const MAX_COLS_ALONG_LENGTH = 11
/** 门幅向行数上限 */
export const MAX_ROWS_ACROSS_WIDTH = 10

export const SMALL_SET_MAX_CARDS = 56
export const LARGE_SET_MIN_CARDS = 110
export const HALF_SHEET_AREA_MM2 = 500_000

export const IMPOSITION_FOOTPRINT_MAX_W = 1000
export const IMPOSITION_FOOTPRINT_MAX_H = 700

export const RULE22_MIN_ORDER_SETS = 5000
export const RULE22_DIVISORS = [5, 6, 7, 8, 9] as const

export const DEFAULT_BLEED_PER_SIDE_MM = 1.5

export const WASTE_BASE_SHEETS = 100
export const WASTE_STEP_ORDER_SETS = 5000

export const DEBUG_SHEETS_PER_RUN = 150

/** 印刷费分段：印数 = orderSheets */
export const PRINT_TIER_LOW = 3000
export const PRINT_TIER_HIGH = 10000
export const DEFAULT_PRINT_PRICE_MID = 0.08
export const DEFAULT_PRINT_PRICE_HIGH = 0.09
