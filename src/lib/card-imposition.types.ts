import type { MakereadyFace } from './print-makeready'
import type {
  ProductionSpoilageResult,
  SpoilageDifficultyKey,
  SpoilageProcessKey,
} from './production-spoilage'

export type { MakereadyFace }

export type ImpositionStep = {
  plateIndex: number
  cols: number
  rows: number
  cardsOnPlate: number
  blankCards: number
  setsPerImpression: number
  impressions: number
}

export type CommonBackMode = 'none' | 'full' | 'firstPlateOnly'

export type ImpositionRuleTag = 'small_1outN' | 'multi_even' | 'multi_rule22' | 'manual'

export type GrainDirection = 'along_cut_length' | 'unknown'

export type ImpositionScheme = {
  id: string
  label: string
  ruleTag: ImpositionRuleTag
  steps: ImpositionStep[]
  /** 兼容旧字段：门幅（reel width） */
  paperWidthMm: number
  /** 兼容旧字段：裁切长（cut length） */
  paperLengthMm: number
  reelWidthMm: number
  cutLengthMm: number
  grainDirection: GrainDirection
  rotate90: boolean
  tunedPreferred: boolean
  numPlates: number
  sheetsPerSet: number
  blankCardsPerSet: number
  blankCardsPerImpression: number
  paperUtilization: number
  commonBackMode: CommonBackMode
  printRuns: number
  /** 印刷数量：成品净印张（不含生产放数与调机数量） */
  goodSheets: number
  /** 生产放数（后道固定 + 变动损耗） */
  productionWasteSheets: number
  /** 印刷数量 + 变动损耗（内部计价基数，兼容旧 orderSheets 口径） */
  orderSheets: number
  /** 调机数量（仅印刷机上机调机：胶印逐面） */
  debugSheets: number
  /** 生产放数新公式明细（构成/变动率/综合损耗率） */
  spoilage?: ProductionSpoilageResult
  /** 调机构成：逐印刷面（正面各版/背面）印数、专色数、调机张数 */
  makereadyFaces: MakereadyFace[]
  /** 专色数量待确认时为 true（暂按 0 专色估算） */
  makereadyPending: boolean
  totalSheets: number
  cols: number
  rows: number
  capacity: number
  /** 成本层回填的完整估算总成本（元）；纯拼版枚举时为空 */
  estimatedTotalCost?: number
}

export type ImpositionInput = {
  cardWidthMm: number
  cardHeightMm: number
  cardsPerSet: number
  bleedPerSideMm: number
  orderSets: number
  commonBack: boolean
  /** 正面专色数；null=待确认暂按 0 */
  spotColorCountFront?: number | null
  spotColorCountBack?: number | null
  rotate90?: boolean
  /** auto=同时比较两种方向；normal/rotated=强制方向。旧 rotate90=true 等价 rotated。 */
  rotationMode?: 'auto' | 'normal' | 'rotated'
  /** 表面处理文字（识别过油/覆膜等后道工序） */
  finish?: string | null
  /** 纸张名称（识别黑芯/特种纸难度） */
  paperName?: string | null
  paperWeightGsm?: number | null
  /** 部件规格 values（识别工序/难度/显式勾选数组） */
  specValues?: Record<string, unknown> | null
  /** 显式后道工序勾选（优先于文字识别；模切理牌默认启用） */
  processes?: SpoilageProcessKey[]
  /** 显式难度标签勾选 */
  difficultyFlags?: SpoilageDifficultyKey[]
  manualLayout?: boolean
  manualCols?: number
  manualRows?: number
  schemeId?: string
}

/** 默认方案 + 全部候选（planImposition 返回值，兼容旧字段） */
export type ImpositionPlan = ImpositionScheme & {
  cardWidthMm: number
  cardHeightMm: number
  wLayoutMm: number
  lLayoutMm: number
  wasteSheets: number
  schemes: ImpositionScheme[]
  defaultSchemeId: string
}
