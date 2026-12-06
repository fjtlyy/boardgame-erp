import { round2 } from '@/lib/card-cost-calc'

export type BoxKind = 'lid-base' | 'white-card'

export type BoxCostInput = {
  kind: BoxKind
  lengthCm: number
  widthCm: number
  heightCm: number
  quantity: number
  foil: boolean
  uv: boolean
}

export type BoxCostResult = {
  unfoldLengthCm: number
  unfoldWidthCm: number
  areaSqm: number
  /** 天地盒为 2（盖+底），白卡盒为 1 */
  pieces: number
  processAreaSqm: number
  unitPrice: number
  setupFee: number
  materialPerBox: number
  materialCost: number
  foilCost: number
  uvCost: number
  totalCost: number
  costPerBox: number
}

const FOIL_PER_SQM = 1.5
const UV_PER_SQM = 1.3
const LID_BASE_WASTE = 1.1
const LID_BASE_MARKUP = 1.25
const LID_BASE_PIECES = 2
const LID_BASE_PER_BOX = 0.6
const LID_BASE_SETUP = 300
const LID_BASE_MIN_QTY = 500

export function unfoldBox(lengthCm: number, widthCm: number, heightCm: number) {
  const unfoldLengthCm = lengthCm + heightCm * 2
  const unfoldWidthCm = widthCm + heightCm * 2
  const areaSqm = (unfoldLengthCm * unfoldWidthCm) / 10000
  return { unfoldLengthCm, unfoldWidthCm, areaSqm }
}

function lidBaseRate(quantity: number): { unitPrice: number; setupFee: number } {
  if (quantity < LID_BASE_MIN_QTY) {
    throw new Error('天地盒起订 500 只')
  }
  if (quantity <= 2999) return { unitPrice: 13, setupFee: LID_BASE_SETUP }
  if (quantity <= 4999) return { unitPrice: 11, setupFee: 0 }
  return { unitPrice: 9, setupFee: 0 }
}

function whiteCardRate(quantity: number): number {
  if (quantity <= 2999) return 6.5
  if (quantity <= 4999) return 5.5
  return 5
}

export function calcBoxCost(input: BoxCostInput): BoxCostResult {
  if (
    input.lengthCm <= 0 ||
    input.widthCm <= 0 ||
    input.heightCm <= 0 ||
    input.quantity <= 0
  ) {
    throw new Error('请填写有效的尺寸与数量')
  }

  const { unfoldLengthCm, unfoldWidthCm, areaSqm } = unfoldBox(
    input.lengthCm,
    input.widthCm,
    input.heightCm,
  )
  const pieces = input.kind === 'lid-base' ? LID_BASE_PIECES : 1

  let unitPrice: number
  let setupFee: number
  let materialPerBox: number

  if (input.kind === 'lid-base') {
    const rate = lidBaseRate(input.quantity)
    unitPrice = rate.unitPrice
    setupFee = rate.setupFee
    materialPerBox =
      areaSqm * unitPrice * LID_BASE_WASTE * LID_BASE_MARKUP * LID_BASE_PIECES +
      LID_BASE_PER_BOX
  } else {
    unitPrice = whiteCardRate(input.quantity)
    setupFee = 0
    materialPerBox = areaSqm * unitPrice
  }

  const materialCost = materialPerBox * input.quantity
  const processAreaSqm = areaSqm * pieces
  const foilCost = input.foil ? processAreaSqm * FOIL_PER_SQM * input.quantity : 0
  const uvCost = input.uv ? processAreaSqm * UV_PER_SQM * input.quantity : 0
  const totalCost = materialCost + setupFee + foilCost + uvCost

  return {
    unfoldLengthCm,
    unfoldWidthCm,
    areaSqm,
    pieces,
    processAreaSqm,
    unitPrice,
    setupFee,
    materialPerBox,
    materialCost: round2(materialCost),
    foilCost: round2(foilCost),
    uvCost: round2(uvCost),
    totalCost: round2(totalCost),
    costPerBox: input.quantity > 0 ? round2(totalCost / input.quantity) : 0,
  }
}
