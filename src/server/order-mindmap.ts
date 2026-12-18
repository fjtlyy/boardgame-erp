import 'server-only'

import { accessorySpecPlainText } from '@/lib/accessory-spec-summary'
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
} from '@/lib/order-mindmap'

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
       ORDER BY p.updated_at DESC, c.sort_order
       LIMIT 24`,
      [orderId],
    )
    return r.rows
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    if (code === '42P01' || code === '42703') return []
    throw e
  }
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
  const components = order.components.items.map((it) => ({
    id: it.id,
    label: labelByComponentId.get(it.id) ?? it.type,
    productName: it.productName ?? null,
    spec: truncate(accessorySpecPlainText(it.type, it.values ?? {}), 72),
    quantityPerSet:
      typeof it.values?.quantity === 'number' ? (it.values.quantity as number) : null,
    productSets: it.productSets ?? null,
  }))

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
  const [filesRes, missingRes, dielineComponents] = await Promise.all([
    listOrderFiles(orderId, { currentOnly: true }).catch(() => {
      filesMigrated = false
      return [] as OrderFileRow[]
    }),
    missingComponentLabelsForOrder(orderId, order.status).catch(() => [] as string[]),
    listLinkedDielineComponents(orderId),
  ])
  currentFiles = filesRes
  const missingLabels = filesMigrated ? missingRes : []
  const countsByCategory = ORDER_FILE_CATEGORIES.map((category) => ({
    category,
    label: ORDER_FILE_CATEGORY_LABELS[category],
    count: currentFiles.filter((f) => f.category === category).length,
  }))

  // 刀模：刀线项目部件 + 刀模类别文件 + 卡牌部件尺寸的现有刀模匹配
  const dieLeaves: MindmapLeaf[] = []
  for (const [i, c] of dielineComponents.slice(0, 6).entries()) {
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
        90,
      ),
      href: '/tools/box-3d',
    })
  }
  if (dielineComponents.length > 6) {
    dieLeaves.push({
      id: 'die:project:more',
      title: `另有 ${dielineComponents.length - 6} 个刀线项目部件`,
      sub: '到刀线工具查看关联项目',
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
    [...cardSizes.values()].slice(0, 3).map(async (size): Promise<MindmapLeaf | null> => {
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
