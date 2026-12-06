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

export type ImpositionScheme = {
  id: string
  label: string
  ruleTag: ImpositionRuleTag
  steps: ImpositionStep[]
  paperWidthMm: number
  paperLengthMm: number
  numPlates: number
  sheetsPerSet: number
  blankCardsPerSet: number
  paperUtilization: number
  commonBackMode: CommonBackMode
  printRuns: number
  orderSheets: number
  debugSheets: number
  totalSheets: number
  cols: number
  rows: number
  capacity: number
}

export type ImpositionInput = {
  cardWidthMm: number
  cardHeightMm: number
  cardsPerSet: number
  bleedPerSideMm: number
  orderSets: number
  commonBack: boolean
  rotate90?: boolean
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
