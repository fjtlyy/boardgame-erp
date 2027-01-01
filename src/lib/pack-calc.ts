import { estimateOrderProductWeight, type UnitWeightEstimate } from './unit-weight'

/** 外箱单边上限（mm）。超过这个尺寸的方案不作为海运常规外箱。 */
const MAX_EDGE_MM = 1200
const MAX_ALONG = 16
const MIN_CUBE = 0.4

export type CartonQuery = {
  lengthMm: number
  widthMm: number
  heightMm: number
  quantity: number
  /** 每侧壁厚，外尺寸 = 内尺寸 + 2 × 壁厚 */
  wallMm: number
  /** 不传或小于 1 时返回全部合格方案 */
  maxKinds?: number | null
  /** 外箱长宽高上下限，毫米。不传表示这一边不限制。最大边未填时仍用 1200 mm。 */
  minLengthMm?: number | null
  maxLengthMm?: number | null
  minWidthMm?: number | null
  maxWidthMm?: number | null
  minHeightMm?: number | null
  maxHeightMm?: number | null
  /** 单件重量（克）。填写后才会按单箱重量筛选，并在结果里带上 weightG。 */
  unitWeightG?: number | null
  minCartonWeightG?: number | null
  maxCartonWeightG?: number | null
  minPerCarton?: number | null
  maxPerCarton?: number | null
}

export type CartonOption = {
  id: string
  itemL: number
  itemW: number
  itemH: number
  nL: number
  nW: number
  nH: number
  outerL: number
  outerW: number
  outerH: number
  perCarton: number
  cartonCount: number
  exact: boolean
  emptySlots: number
  utilization: number
  cubeScore: number
  /** 单箱重量（克）。未填单件重量时为 null。 */
  weightG: number | null
}

export type BoxPlacement = {
  x: number
  y: number
  z: number
  l: number
  w: number
  h: number
}

export type PalletQuery = {
  palletL: number
  palletW: number
  palletThickness: number
  maxCargoHeight: number
  /** 货物最低高度（不含托板）。不传表示不限制。 */
  minCargoHeight?: number | null
  cartonL: number
  cartonW: number
  cartonH: number
  cartonCount: number
  minCartonsPerPallet?: number | null
  maxCartonsPerPallet?: number | null
}

export type PalletPlan = {
  palletL: number
  palletW: number
  palletThickness: number
  maxCargoHeight: number
  cartonL: number
  cartonW: number
  cartonH: number
  upright: boolean
  layer: BoxPlacement[]
  perLayer: number
  /** 最上一层实际摆放的箱数。未限制箱数时等于 perLayer。 */
  topCount: number
  layers: number
  perPallet: number
  palletCount: number
  lastPalletCartons: number
  footprintUtil: number
  cargoHeight: number
  totalHeight: number
  mixed: boolean
}

export const PALLET_PRESETS = [
  { id: 'uk', name: '英标 / 工业托', lengthMm: 1200, widthMm: 1000 },
  { id: 'eur', name: '欧标托', lengthMm: 1200, widthMm: 800 },
  { id: 'asia', name: '亚标方托', lengthMm: 1100, widthMm: 1100 },
  { id: 'gma', name: '美标 GMA', lengthMm: 1219, widthMm: 1016 },
  { id: 'us', name: '美标方托', lengthMm: 1219, widthMm: 1219 },
  { id: 'au', name: '澳标', lengthMm: 1165, widthMm: 1165 },
] as const

export const CARGO_HEIGHT_PRESETS = [
  { id: '1100', label: '1100 mm', mm: 1100 },
  { id: '1500', label: '1500 mm', mm: 1500 },
  { id: '1800', label: '1800 mm', mm: 1800 },
  { id: '2100', label: '2100 mm（20GP / 40GP）', mm: 2100 },
  { id: '2400', label: '2400 mm（40HQ）', mm: 2400 },
] as const

export type PackComponent = {
  id?: string
  type: string
  kindCode?: string | null
  alias?: string | null
  productName?: string | null
  productGroup?: string | null
  productSets?: number | null
  quantity?: number | null
  values?: Record<string, unknown> | null
}

export type OrderBox = {
  componentId: string
  label: string
  productName: string | null
  lengthMm: number
  widthMm: number
  heightMm: number
  quantity: number
  /** 按订单部件规格估算的单盒重量（分项+依据+缺失提示） */
  weightEstimate: UnitWeightEstimate
  /** 产品层实称单盒重（克），服务端带入；有值时优先于估算 */
  actualUnitWeightG?: number | null
  /** 实测来源标注，如「验货实测，来自订单 XXX，2027-01-05」 */
  actualWeightSourceLabel?: string | null
  /** 规格已变，实测可能过期（仍带入但标注，请重新称重核对） */
  actualWeightStale?: boolean
  productGroup?: string | null
}

export function parseSizeMm(raw: string): { l: number; w: number; h: number } | null {
  const parts = raw
    .trim()
    .split(/[x×*]/i)
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length !== 3) return null
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return null
  return { l: nums[0], w: nums[1], h: nums[2] }
}

function positive(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

export function extractOrderBoxes(items: PackComponent[]): OrderBox[] {
  const out: OrderBox[] = []
  for (const item of items) {
    if (item.type !== 'box') continue
    const raw = item.values?.outerSizeMm
    if (typeof raw !== 'string') continue
    const size = parseSizeMm(raw)
    if (!size) continue
    const perSet = positive(item.values?.quantity) ?? positive(item.quantity)
    if (!perSet) continue
    const sets = positive(item.productSets) ?? 1
    const quantity = Math.round(perSet * sets)
    if (quantity < 1) continue
    const aliasFromValues = typeof item.values?.alias === 'string' ? item.values.alias.trim() : ''
    const label = [item.productName?.trim(), item.alias?.trim() || aliasFromValues].filter(Boolean).join(' · ') || '盒子'
    out.push({
      componentId: item.id || `box-${out.length}`,
      label,
      productName: item.productName?.trim() || null,
      lengthMm: size.l,
      widthMm: size.w,
      heightMm: size.h,
      quantity,
      productGroup: item.productGroup?.trim() || null,
      weightEstimate: estimateOrderProductWeight(items, item.productName),
    })
  }
  return out
}

function permutations(l: number, w: number, h: number): [number, number, number][] {
  const raw: [number, number, number][] = [
    [l, w, h],
    [l, h, w],
    [w, l, h],
    [w, h, l],
    [h, l, w],
    [h, w, l],
  ]
  const seen = new Set<string>()
  const out: [number, number, number][] = []
  for (const p of raw) {
    const key = p.join('×')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

function cubeScore(l: number, w: number, h: number) {
  const max = Math.max(l, w, h)
  const min = Math.min(l, w, h)
  return max > 0 ? min / max : 0
}

function optionScore(option: CartonOption) {
  return option.cubeScore * 0.55 + option.utilization * 0.45
}

function limitOf(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value
}

function enumerateCartons(input: CartonQuery): CartonOption[] {
  const lengthMm = input.lengthMm
  const widthMm = input.widthMm
  const heightMm = input.heightMm
  const quantity = Math.floor(input.quantity)
  const wall = input.wallMm
  if (!(lengthMm > 0 && widthMm > 0 && heightMm > 0 && quantity >= 1 && wall >= 0)) return []

  const capL = limitOf(input.maxLengthMm) ?? MAX_EDGE_MM
  const capW = limitOf(input.maxWidthMm) ?? MAX_EDGE_MM
  const capH = limitOf(input.maxHeightMm) ?? MAX_EDGE_MM
  const minL = limitOf(input.minLengthMm)
  const minW = limitOf(input.minWidthMm)
  const minH = limitOf(input.minHeightMm)
  const minPer = limitOf(input.minPerCarton)
  const maxPer = limitOf(input.maxPerCarton)
  const unitWeight = limitOf(input.unitWeightG)
  const minWeight = limitOf(input.minCartonWeightG)
  const maxWeight = limitOf(input.maxCartonWeightG)

  const found: CartonOption[] = []
  for (const [itemL, itemW, itemH] of permutations(lengthMm, widthMm, heightMm)) {
    const maxL = Math.min(MAX_ALONG, Math.floor((capL - 2 * wall) / itemL))
    const maxW = Math.min(MAX_ALONG, Math.floor((capW - 2 * wall) / itemW))
    const maxH = Math.min(MAX_ALONG, Math.floor((capH - 2 * wall) / itemH))
    for (let nL = 1; nL <= maxL; nL++) {
      for (let nW = 1; nW <= maxW; nW++) {
        for (let nH = 1; nH <= maxH; nH++) {
          const perCarton = nL * nW * nH
          if (quantity > 4 && perCarton === 1) continue
          if (minPer && perCarton < minPer) continue
          if (maxPer && perCarton > maxPer) continue
          const weightG = unitWeight ? perCarton * unitWeight : null
          if (weightG != null && minWeight && weightG < minWeight) continue
          if (weightG != null && maxWeight && weightG > maxWeight) continue
          const remainder = quantity % perCarton
          const exact = remainder === 0
          const lastFill = exact ? perCarton : remainder
          const emptySlots = perCarton - lastFill
          const emptyRatio = emptySlots / perCarton
          if (!exact && emptyRatio > 0.25) continue

          const outerL = Math.round(nL * itemL + 2 * wall)
          const outerW = Math.round(nW * itemW + 2 * wall)
          const outerH = Math.round(nH * itemH + 2 * wall)
          if (outerL > capL || outerW > capW || outerH > capH) continue
          if (minL && outerL < minL) continue
          if (minW && outerW < minW) continue
          if (minH && outerH < minH) continue
          if (outerL <= 0 || outerW <= 0 || outerH <= 0) continue

          const outerVol = outerL * outerW * outerH
          const utilization = (perCarton * itemL * itemW * itemH) / outerVol
          found.push({
            id: `${itemL}x${itemW}x${itemH}-${nL}x${nW}x${nH}`,
            itemL,
            itemW,
            itemH,
            nL,
            nW,
            nH,
            outerL,
            outerW,
            outerH,
            perCarton,
            cartonCount: Math.ceil(quantity / perCarton),
            exact,
            emptySlots,
            utilization,
            cubeScore: cubeScore(outerL, outerW, outerH),
            weightG,
          })
        }
      }
    }
  }
  return found
}

function dedupe(options: CartonOption[], lengthMm: number, widthMm: number, heightMm: number) {
  const best = new Map<string, CartonOption>()
  for (const option of options) {
    const dims = [option.outerL, option.outerW, option.outerH].sort((a, b) => b - a).join('x')
    const key = `${dims}|${option.perCarton}`
    const prev = best.get(key)
    if (!prev || preferOrientation(option, prev, lengthMm, widthMm, heightMm)) best.set(key, option)
  }
  return [...best.values()]
}

function preferOrientation(
  next: CartonOption,
  prev: CartonOption,
  lengthMm: number,
  widthMm: number,
  heightMm: number,
) {
  const nextNatural = next.itemL === lengthMm && next.itemW === widthMm && next.itemH === heightMm
  const prevNatural = prev.itemL === lengthMm && prev.itemW === widthMm && prev.itemH === heightMm
  if (nextNatural !== prevNatural) return nextNatural
  return optionScore(next) > optionScore(prev)
}

function rank(options: CartonOption[]) {
  return [...options].sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1
    const score = optionScore(b) - optionScore(a)
    if (Math.abs(score) > 1e-9) return score
    return a.cartonCount - b.cartonCount
  })
}

export function suggestCartons(input: CartonQuery): CartonOption[] {
  const raw = enumerateCartons(input)
  let qualified = raw.filter((option) => option.cubeScore >= MIN_CUBE)
  if (qualified.length < 3) qualified = raw.filter((option) => option.cubeScore >= 0.25)
  if (qualified.length === 0) qualified = raw
  const ranked = rank(dedupe(qualified, input.lengthMm, input.widthMm, input.heightMm))
  const limit = input.maxKinds
  if (typeof limit === 'number' && limit >= 1) return ranked.slice(0, Math.floor(limit))
  return ranked
}

function layoutLayer(palletL: number, palletW: number, cartonL: number, cartonW: number, cartonH: number): BoxPlacement[] {
  const nL = Math.floor(palletL / cartonL)
  const nW = Math.floor(palletW / cartonW)
  if (nL < 1 || nW < 1) return []

  const main: BoxPlacement[] = []
  for (let z = 0; z < nW; z++) {
    for (let x = 0; x < nL; x++) {
      main.push({ x: x * cartonL, y: 0, z: z * cartonW, l: cartonL, w: cartonW, h: cartonH })
    }
  }

  const extraX: BoxPlacement[] = []
  const remL = palletL - nL * cartonL
  const extraXN = Math.floor(remL / cartonW)
  const extraXZ = Math.floor(palletW / cartonL)
  if (extraXN >= 1 && extraXZ >= 1) {
    for (let z = 0; z < extraXZ; z++) {
      for (let x = 0; x < extraXN; x++) {
        extraX.push({
          x: nL * cartonL + x * cartonW,
          y: 0,
          z: z * cartonL,
          l: cartonW,
          w: cartonL,
          h: cartonH,
        })
      }
    }
  }

  const extraZ: BoxPlacement[] = []
  const remW = palletW - nW * cartonW
  const extraZN = Math.floor(palletL / cartonW)
  const extraZZ = Math.floor(remW / cartonL)
  if (extraZN >= 1 && extraZZ >= 1) {
    for (let z = 0; z < extraZZ; z++) {
      for (let x = 0; x < extraZN; x++) {
        extraZ.push({
          x: x * cartonW,
          y: 0,
          z: nW * cartonW + z * cartonL,
          l: cartonW,
          w: cartonL,
          h: cartonH,
        })
      }
    }
  }

  const extra = extraX.length >= extraZ.length ? extraX : extraZ
  return main.concat(extra)
}

export function planPallet(input: PalletQuery): PalletPlan | null {
  const { palletL, palletW, palletThickness, maxCargoHeight, cartonL, cartonW, cartonH, cartonCount } = input
  if (!(palletL > 0 && palletW > 0 && palletThickness >= 0 && maxCargoHeight > 0)) return null
  if (!(cartonL > 0 && cartonW > 0 && cartonH > 0 && cartonCount >= 1)) return null

  let best: PalletPlan | null = null
  for (const [footL, footW, vertical] of permutations(cartonL, cartonW, cartonH)) {
    const layer = layoutLayer(palletL, palletW, footL, footW, vertical)
    if (layer.length === 0) continue
    let layers = Math.floor(maxCargoHeight / vertical)
    if (layers < 1) continue
    const perLayer = layer.length
    let topCount = perLayer
    const maxBoxes = limitOf(input.maxCartonsPerPallet)
    if (maxBoxes && perLayer * layers > maxBoxes) {
      const full = Math.floor(maxBoxes / perLayer)
      const remainder = maxBoxes % perLayer
      if (remainder === 0) {
        layers = full
        topCount = perLayer
      } else {
        layers = full + 1
        topCount = remainder
      }
    }
    if (layers < 1 || topCount < 1) continue
    const perPallet = (layers - 1) * perLayer + topCount
    const minBoxes = limitOf(input.minCartonsPerPallet)
    if (minBoxes && perPallet < minBoxes) continue
    const cargoHeight = layers * vertical
    const minCargo = limitOf(input.minCargoHeight)
    if (minCargo && cargoHeight < minCargo) continue
    const placed = topCount === perLayer ? layer : layer.slice(0, topCount)
    const footprintBoxes = layers === 1 ? placed : layer
    const area = footprintBoxes.reduce((sum, box) => sum + box.l * box.w, 0)
    const footprintUtil = area / (palletL * palletW)
    const upright = vertical === cartonH
    const plan: PalletPlan = {
      palletL,
      palletW,
      palletThickness,
      maxCargoHeight,
      cartonL: footL,
      cartonW: footW,
      cartonH: vertical,
      upright,
      layer,
      perLayer,
      topCount,
      layers,
      perPallet,
      palletCount: Math.ceil(cartonCount / perPallet),
      lastPalletCartons: cartonCount % perPallet || perPallet,
      footprintUtil,
      cargoHeight,
      totalHeight: cargoHeight + palletThickness,
      mixed: layer.some((box) => box.l !== footL || box.w !== footW),
    }
    if (!best || perPallet > best.perPallet) {
      best = plan
      continue
    }
    if (perPallet < best.perPallet) continue
    if (footprintUtil > best.footprintUtil + 1e-6) {
      best = plan
      continue
    }
    if (Math.abs(footprintUtil - best.footprintUtil) <= 1e-6 && upright && !best.upright) best = plan
  }
  return best
}
