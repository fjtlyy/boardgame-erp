import 'server-only'

import {
  accessorySpecEntries,
  accessorySpecPlainText,
} from '@/lib/accessory-spec-summary'
import { resolveComponentKind } from '@/lib/component-kind'
import { query } from '@/lib/db'
import { SUBCONTRACT_STATUS_LABELS, type SubcontractStatus } from '@/lib/delivery-board'
import { describeDieMatch, parseCardSizeInput } from '@/lib/die-match'
import {
  ORDER_FILE_CATEGORIES,
  ORDER_FILE_CATEGORY_LABELS,
} from '@/lib/order-files'
import { scopeOptionsFromBom } from '@/lib/order-file-scope'
import {
  buildMindmapDetail,
  type MindmapDetail,
  type MindmapLeaf,
  type MindmapPaperOrderSummary,
} from '@/lib/order-mindmap'
import { paperOrderTotalSheets } from '@/lib/paper-open-count'
import {
  PAPER_ORDER_SOURCE_LABELS,
  PAPER_ORDER_STATUS_LABELS,
  type PaperOrderSource,
  type PaperOrderStatus,
} from '@/lib/paper-order-card-link'
import {
  formatProductionDetail,
  productionDetailFromSnapshot,
} from '@/lib/production-spoilage'

import { requireUser } from './auth'
import { matchCardDies } from './card-dies'
import {
  listOrderFiles,
  missingComponentLabelsForOrder,
  type OrderFileRow,
} from './order-files'
import { getOrder } from './orders'

const SHIPMENT_STATUS_LABELS: Record<string, string> = {
  planned: '已计划',
  picking: '拣货中',
  in_transit: '运输中',
  delivered: '已签收',
  exception: '异常',
  cancelled: '已取消',
}

function todayShanghai(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

type DielineComponentRow = {
  project_name: string
  name: string
  game_name: string
  template_id: string
  params: Record<string, unknown> | null
  quantity: number
}

/** 关联到该订单的刀线项目部件（0041/0042 未迁移时降级为空，不拖垮导图） */
async function listLinkedDielineComponents(orderId: string): Promise<DielineComponentRow[]> {
  try {
    const r = await query<DielineComponentRow>(
      `SELECT p.name AS project_name, c.name, c.game_name, c.template_id,
              c.params, c.quantity
       FROM erp.dieline_projects p
       JOIN erp.dieline_project_components c ON c.project_id = p.id
       WHERE p.order_id = $1
       ORDER BY p.updated_at DESC, c.sort_order`,
      [orderId],
    )
    return r.rows
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    if (code === '42P01' || code === '42703') return []
    throw e
  }
}

type LinkedPaperOrderRow = {
  component_id: string
  id: string
  code: string
  plate_name: string | null
  status: string | null
  source: string | null
  paper_name: string | null
  paper_weight_gsm: number | null
  sheet_size: string | null
  cut_size: string | null
  imposition: number | null
  front_plates: number | null
  back_plates: number | null
  order_sets: number | null
  cards_per_set: number | null
  total_cards: string | number | null
  good_sheets: number | null
  print_sheets: number | null
  print_quantity: string | null
  production_waste_sheets: number | null
  debug_sheets: number | null
  total_sheets: number | null
  paper_total: number | null
  order_quantity_sheets: number | null
  order_reams: number | null
  paper_reams: string | number | null
  paper_weight_kg: string | number | null
  delivery_date: string | null
  is_stale: boolean | null
  stale_reason: string | null
  generation_basis: Record<string, unknown> | null
}

function toFiniteNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function mapPaperOrderRow(row: LinkedPaperOrderRow): MindmapPaperOrderSummary {
  const status = (row.status as PaperOrderStatus) ?? 'legacy'
  const source = row.source ? (row.source as PaperOrderSource) : null
  const goodSheets = row.good_sheets ?? row.print_sheets ?? null
  const totalSheets =
    row.total_sheets ??
    paperOrderTotalSheets({
      goodSheets,
      productionWasteSheets: row.production_waste_sheets,
      debugSheets: row.debug_sheets,
    }) ??
    row.paper_total ??
    null
  const productionDetail = productionDetailFromSnapshot(
    row.generation_basis?.spoilage,
    row.production_waste_sheets,
  )
  return {
    id: row.id,
    code: row.code,
    plateName: row.plate_name ?? null,
    status,
    statusLabel: PAPER_ORDER_STATUS_LABELS[status] ?? row.status ?? '历史存量',
    sourceLabel: source ? (PAPER_ORDER_SOURCE_LABELS[source] ?? row.source) : null,
    paperName: row.paper_name ?? null,
    paperWeightGsm: row.paper_weight_gsm ?? null,
    sheetSize: row.sheet_size ?? null,
    cutSize: row.cut_size ?? null,
    imposition: row.imposition ?? null,
    frontPlates: row.front_plates ?? null,
    backPlates: row.back_plates ?? null,
    orderSets: row.order_sets ?? null,
    cardsPerSet: row.cards_per_set ?? null,
    totalCards: toFiniteNumber(row.total_cards),
    goodSheets,
    printQuantityText: row.print_quantity ?? null,
    productionWasteSheets: row.production_waste_sheets ?? null,
    productionWasteDetail: productionDetail ? formatProductionDetail(productionDetail) : null,
    debugSheets: row.debug_sheets ?? null,
    totalSheets,
    orderQuantitySheets: row.order_quantity_sheets ?? null,
    orderReams: row.order_reams ?? null,
    paperReams: toFiniteNumber(row.paper_reams),
    paperWeightKg: toFiniteNumber(row.paper_weight_kg),
    deliveryDate: row.delivery_date ?? null,
    isStale: Boolean(row.is_stale),
    staleReason: row.stale_reason ?? null,
  }
}

/**
 * 查询关联到该订单各配件的订纸工单（兼容 0061 多卡关联表与主关联列，排除已取消）。
 * 严禁 SELECT 任何金额/成本字段；未迁移时降级为空 Map，不拖垮导图。
 */
async function listLinkedPaperOrdersForOrder(
  orderId: string,
): Promise<Map<string, MindmapPaperOrderSummary[]>> {
  const byComponent = new Map<string, MindmapPaperOrderSummary[]>()
  let rows: LinkedPaperOrderRow[] = []
  try {
    const r = await query<LinkedPaperOrderRow>(
      `SELECT DISTINCT ON (link.component_id, po.id)
         link.component_id,
         po.id, po.code, po.plate_name, po.status, po.source,
         po.paper_name, po.paper_weight_gsm, po.sheet_size, po.cut_size, po.imposition,
         po.front_plates, po.back_plates,
         po.order_sets, po.cards_per_set, po.total_cards::text AS total_cards,
         po.good_sheets, po.print_sheets, po.print_quantity,
         po.production_waste_sheets, po.debug_sheets,
         po.total_sheets, po.paper_total,
         po.order_quantity_sheets, po.order_reams,
         po.paper_reams::text AS paper_reams,
         po.paper_weight_kg::text AS paper_weight_kg,
         po.delivery_date::text AS delivery_date,
         po.is_stale, po.stale_reason, po.generation_basis
       FROM (
         SELECT paper_order_id, component_id
         FROM erp.paper_order_card_links
         WHERE order_id = $1
         UNION
         SELECT id AS paper_order_id, component_id
         FROM erp.paper_orders
         WHERE order_id = $1 AND component_id IS NOT NULL
       ) link
       JOIN erp.paper_orders po ON po.id = link.paper_order_id
       WHERE COALESCE(po.status, 'legacy') <> 'cancelled'
       ORDER BY link.component_id, po.id, po.created_at DESC`,
      [orderId],
    )
    rows = r.rows
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    if (code !== '42P01' && code !== '42703') throw e
    try {
      const fallback = await query<LinkedPaperOrderRow>(
        `SELECT component_id, id, code, plate_name, status, source,
                paper_name, paper_weight_gsm, sheet_size, cut_size, imposition,
                front_plates, back_plates,
                order_sets, cards_per_set, total_cards::text AS total_cards,
                good_sheets, print_sheets, print_quantity,
                production_waste_sheets, debug_sheets,
                total_sheets, paper_total,
                order_quantity_sheets, order_reams,
                paper_reams::text AS paper_reams,
                paper_weight_kg::text AS paper_weight_kg,
                delivery_date::text AS delivery_date,
                is_stale, stale_reason, generation_basis
         FROM erp.paper_orders
         WHERE order_id = $1 AND component_id IS NOT NULL
           AND COALESCE(status, 'legacy') <> 'cancelled'
         ORDER BY created_at DESC`,
        [orderId],
      )
      rows = fallback.rows
    } catch (e2) {
      const code2 = (e2 as { code?: string } | null)?.code
      if (code2 === '42P01' || code2 === '42703') return byComponent
      throw e2
    }
  }

  for (const row of rows) {
    if (!row.id || !row.code || !row.component_id) continue
    const list = byComponent.get(row.component_id) ?? []
    list.push(mapPaperOrderRow(row))
    byComponent.set(row.component_id, list)
  }
  return byComponent
}

/**
 * 订单思维导图深层明细（选中订单时按需加载）。
 * 只返回订单详情页同口径可见的数据；不含订单金额、拆单金额/单价——
 * 金额只在订单列表场景由列表节点本身带入，助手场景不显示。
 */
export async function getOrderMindmapDetail(orderId: string): Promise<MindmapDetail | null> {
  await requireUser()
  const order = await getOrder(orderId)
  if (!order) return null
  const today = todayShanghai()

  const scopeOptions = scopeOptionsFromBom(order.components.items)
  const labelByComponentId = new Map(scopeOptions.map((o) => [o.componentId, o.label]))

  const subcontracts = order.subContracts.map((sc) => ({
    id: sc.id,
    code: sc.code,
    supplierName: sc.supplierName,
    statusLabel:
      SUBCONTRACT_STATUS_LABELS[sc.status as SubcontractStatus] ?? sc.status,
    expectedDelivery: sc.expectedDelivery,
    componentLabels: [
      ...new Set(
        sc.items
          .map((item) => labelByComponentId.get(item.componentId))
          .filter((v): v is string => Boolean(v)),
      ),
    ],
    overdue:
      sc.status !== 'delivered' &&
      sc.status !== 'cancelled' &&
      sc.expectedDelivery !== null &&
      sc.expectedDelivery < today,
  }))

  const shipments = order.shipments.map((s) => ({
    id: s.id,
    code: s.code,
    batchNo: s.batchNo,
    statusLabel: SHIPMENT_STATUS_LABELS[s.status] ?? s.status,
    shipDate: s.shipDate,
    carrier: s.carrier,
    trackingNo: s.trackingNo,
    totalQuantity: s.items.reduce((sum, item) => sum + item.quantity, 0),
  }))

  let filesMigrated = true
  let currentFiles: OrderFileRow[] = []
  const [filesRes, missingRes, dielineComponents, paperOrdersByComponent] = await Promise.all([
    listOrderFiles(orderId, { currentOnly: true }).catch(() => {
      filesMigrated = false
      return [] as OrderFileRow[]
    }),
    missingComponentLabelsForOrder(orderId, order.status).catch(() => [] as string[]),
    listLinkedDielineComponents(orderId),
    listLinkedPaperOrdersForOrder(orderId),
  ])
  const components = order.components.items.map((it) => ({
    id: it.id,
    label: labelByComponentId.get(it.id) ?? it.type,
    productName: it.productName ?? null,
    spec: truncate(accessorySpecPlainText(it.type, it.values ?? {}), 120),
    specItems: accessorySpecEntries(it.type, it.values ?? {}),
    paperOrders: paperOrdersByComponent.get(it.id) ?? [],
    quantityPerSet:
      typeof it.values?.quantity === 'number' ? (it.values.quantity as number) : null,
    productSets: it.productSets ?? null,
  }))
  currentFiles = filesRes
  const missingLabels = filesMigrated ? missingRes : []
  const countsByCategory = ORDER_FILE_CATEGORIES.map((category) => ({
    category,
    label: ORDER_FILE_CATEGORY_LABELS[category],
    count: currentFiles.filter((f) => f.category === category).length,
  }))

  // 刀模：刀线项目部件 + 刀模类别文件 + 卡牌部件尺寸的现有刀模匹配（全量展示不截断）
  const dieLeaves: MindmapLeaf[] = []
  for (const [i, c] of dielineComponents.entries()) {
    const dieModel =
      typeof c.params?.dieModel === 'string' && c.params.dieModel
        ? c.params.dieModel
        : null
    dieLeaves.push({
      id: `die:project:${i}`,
      title: c.game_name ? `${c.game_name} · ${c.name}` : c.name,
      sub: truncate(
        [
          `刀线项目「${c.project_name}」`,
          `模板 ${c.template_id}`,
          dieModel ? `采用卡牌刀模 ${dieModel}` : '',
          c.quantity > 1 ? `数量 ${c.quantity}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        110,
      ),
      href: '/tools/box-3d',
    })
  }
  const dieFiles = currentFiles.filter((f) => f.category === 'die')
  if (dieFiles.length > 0) {
    dieLeaves.push({
      id: 'die:files',
      title: '刀模文件',
      sub: truncate(
        `当前版本 ${dieFiles.length} 个 · ${dieFiles.map((f) => f.fileName).join('、')}`,
        90,
      ),
      href: `/order-files?q=${encodeURIComponent(order.code)}&category=die`,
    })
  }
  const cardSizes = new Map<string, { widthMm: number; heightMm: number; label: string }>()
  for (const it of order.components.items) {
    const resolvedKind = resolveComponentKind({
      type: it.type,
      kindCode: (it as { kindCode?: string | null }).kindCode ?? null,
      alias: it.alias ?? null,
      values: it.values ?? {},
    })
    if (resolvedKind.kindCode !== 'card') continue
    const sizeText = typeof it.values?.sizeMm === 'string' ? it.values.sizeMm : ''
    const size = parseCardSizeInput(sizeText)
    if (!size) continue
    const key = `${size.widthMm}x${size.heightMm}`
    if (!cardSizes.has(key)) {
      cardSizes.set(key, { ...size, label: labelByComponentId.get(it.id) ?? '卡牌' })
    }
  }
  const cardMatchLeaves = await Promise.all(
    [...cardSizes.values()].map(async (size): Promise<MindmapLeaf | null> => {
      try {
        const { result } = await matchCardDies(size)
        return {
          id: `die:card:${size.widthMm}x${size.heightMm}`,
          title: `${size.label}刀模 ${size.widthMm}×${size.heightMm}`,
          sub: truncate(describeDieMatch(result).join(' '), 110),
          warn: result.kind !== 'exact',
          href: '/card-dies',
        }
      } catch {
        // 刀模库未迁移等情况下跳过匹配叶，不拖垮导图
        return null
      }
    }),
  )
  for (const leaf of cardMatchLeaves) {
    if (leaf) dieLeaves.push(leaf)
  }

  const dieSummaryParts: string[] = []
  if (dielineComponents.length) dieSummaryParts.push(`刀线部件 ${dielineComponents.length}`)
  if (dieFiles.length) dieSummaryParts.push(`刀模文件 ${dieFiles.length}`)
  if (cardSizes.size) dieSummaryParts.push(`卡牌尺寸 ${cardSizes.size} 种`)

  return buildMindmapDetail({
    orderId: order.id,
    orderCode: order.code,
    components,
    subcontracts,
    shipments,
    files: {
      migrated: filesMigrated,
      countsByCategory,
      totalCurrent: currentFiles.length,
      missingLabels,
    },
    dieLeaves,
    dieSummary: dieSummaryParts.length ? dieSummaryParts.join(' · ') : '暂无刀模信息',
  })
}
