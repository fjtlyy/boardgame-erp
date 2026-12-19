import type { MakereadyFace } from './print-makeready'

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
  /** 成品所需上机纸（不含生产放数与调机纸） */
  goodSheets: number
  /** 生产放数对应的上机纸 */
  productionWasteSheets: number
  /** 成品 + 生产放数（兼容旧 orderSheets 口径） */
  orderSheets: number
  debugSheets: number
  /** 上机跑纸构成：逐上机面（正面各版/背面）印数、专色数、跑纸张数 */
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
