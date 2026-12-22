import 'server-only'

import { parseOrderReference, type AiActionProposal } from '@/lib/ai-actions'
import {
  isCopyOrderIntent,
  isInvoiceCommandIntent,
  isQuoteConvertIntent,
  isShipmentBatchIntent,
  isSubcontractIntent,
  isTaxRebateUpdateIntent,
  parseInvoiceCommand,
  parseQuoteHint,
  parseShipmentUpdateCommand,
  parseSubcontractCommand,
  parseTaxRebateCommand,
  pickCandidate,
} from '@/lib/ai-control'
import { ORDER_STATUS_LABELS } from '@/lib/order-status-workflow'
import { formatComponentPieces } from '@/lib/subcontract-allocation'
import {
  groupAllocationsByProduct,
  normalizeProductName,
  planComponentSplit,
  planProductSplit,
  type SplitComponentRef,
  type SplitPlan,
} from '@/lib/product-identity'

import type { AssistantReply } from './dashboard-assistant'
import {
  EXPENSE_CATEGORIES,
  getIncomingInvoiceDetail,
  listIncomingInvoices,
} from './incoming-invoices'
import { getOrder, listOrders, type OrderDetail } from './orders'
import { listQuotes } from './quote-profit'
import { listSuppliers } from './suppliers'
import { loadTaxRebates } from './tax-rebate'

/**
 * AI 全覆盖第二批指令处理：拆单 / 发货批次 / 发票财务 / 复制订单。
 * 只生成确认卡（AiActionProposal）或只读说明，绝不直接写库；
 * 执行在 mobile-actions 统一执行器，复用现有服务端逻辑与权限。
 * 指代不清（多个拆单/批次/发票）先列候选追问，不乱猜。
 */

type Ctx = {
  text: string
  today: string
  isAdmin: boolean
  contextOrderId: string | null
  lastOrders?: Array<{ id: string; code: string; title: string; customerName: string }>
  contextLabels: string[]
}

function reply(partial: Partial<AssistantReply> & Pick<AssistantReply, 'intent' | 'message'>, ctx: Ctx): AssistantReply {
  return {
    engine: 'rule',
    filterLabels: [],
    orders: [],
    orderTotal: 0,
    orderFilter: null,
    draft: null,
    actionProposal: null,
    navHref: null,
    navLabel: null,
    summaryLines: [],
    links: [],
    examples: [],
    warnings: [],
    dieline: null,
    ...partial,
    contextLabels: ctx.contextLabels,
  }
}

async function resolveOrder(ctx: Ctx): Promise<OrderDetail | null> {
  if (ctx.contextOrderId) return getOrder(ctx.contextOrderId)
  const ref = parseOrderReference(ctx.text, ctx.lastOrders ?? [])
  if (!ref) return null
  if (ref.kind === 'id') return getOrder(ref.orderId)
  const found = await listOrders({ keyword: ref.code })
  const hit = found.find((o) => o.code.toUpperCase() === ref.code.toUpperCase())
  return hit ? getOrder(hit.id) : null
}

function needOrder(ctx: Ctx, intent: AssistantReply['intent'], what: string): AssistantReply {
  return reply(
    {
      intent,
      message: `请指明${what}属于哪个订单：在订单详情页打开 AI 可省略订单号，或带上订单号再说一次。`,
      links: [{ href: '/orders', label: '去订单列表' }],
    },
    ctx,
  )
}

function ambiguous(
  ctx: Ctx,
  intent: AssistantReply['intent'],
  what: string,
  labels: string[],
): AssistantReply {
  return reply(
    {
      intent,
      message: `有多个${what}，我不猜，请指明是哪一个：`,
      summaryLines: labels.map((l, i) => `${i + 1}. ${l}`),
    },
    ctx,
  )
}

const fmt = (n: number) => n.toLocaleString('zh-CN')

// ─── 拆单 ────────────────────────────────────────────────────────────────────

async function buildSubcontractReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parseSubcontractCommand(ctx.text, ctx.today)
  const order = await resolveOrder(ctx)
  if (!order) return needOrder(ctx, 'subcontract', '拆单')

  // 配件引用（商品分组/单套用量）与商品组：拆分优先按商品整组，也可按配件；
  // productId 来自订单行投影（第 7 批），整组身份按 ID 认领不靠名字猜
  const productIdByComponent = new Map<string, string | null>()
  for (const line of order.productLines) {
    for (const cid of line.componentIds) productIdByComponent.set(cid, line.productId)
  }
  const refs: Record<string, SplitComponentRef> = {}
  for (const it of order.components.items) {
    refs[it.id] = {
      alias: it.alias ?? null,
      type: it.type,
      perSetQty: typeof it.values.quantity === 'number' ? it.values.quantity : 1,
      productGroup: it.productGroup ?? null,
      productName: it.productName ?? null,
      productId: productIdByComponent.get(it.id) ?? null,
    }
  }
  const groups = groupAllocationsByProduct(order.allocations, refs)
  const productGroups = groups.filter((g) => !g.isSolo)

  if (cmd.mode === 'create') {
    // 1) 定拆分目标：商品级整组（默认优先）或配件级单选
    let plan: SplitPlan
    let targetLabel: string
    if (cmd.scope === 'product' && productGroups.length > 0) {
      const pick = pickCandidate(
        productGroups,
        cmd.productHint,
        (g) => g.productName ?? '未命名商品',
      )
      if (!pick.ok) {
        return pick.reason === 'none'
          ? reply(
              {
                intent: 'subcontract',
                message: `订单 ${order.code} 里没有商品「${cmd.productHint ?? ''}」，现有商品：${productGroups.map((g) => g.productName ?? '未命名商品').join('、')}。`,
              },
              ctx,
            )
          : ambiguous(
              ctx,
              'subcontract',
              '商品',
              pick.candidates.map(
                (g) => `${g.productName ?? '未命名商品'}（${g.items.length} 个配件）`,
              ),
            )
      }
      const group = pick.item
      targetLabel = `商品 ${group.productName ?? '未命名商品'} 整组（${group.items.length} 个配件）`
      if (cmd.quantity !== null && !/套/.test(ctx.text)) {
        plan = {
          mode: 'product',
          productName: group.productName,
          items: [],
          missing: ['整商品外发请按「套」说数量（如 3000 套），各配件件数会按单套用量自动换算'],
        }
      } else {
        plan = planProductSplit(group, refs, cmd.quantity)
      }
    } else {
      // 配件级：可带商品名限定（「只把 80s 的卡牌外发」），散件保持原拆分
      let allocs = cmd.componentType
        ? order.allocations.filter((a) => a.componentType === cmd.componentType)
        : order.allocations
      if (cmd.productHint) {
        const hint = normalizeProductName(cmd.productHint)
        const inProduct = allocs.filter((a) => {
          const name = refs[a.componentId]?.productName
          return name && normalizeProductName(name).includes(hint)
        })
        if (inProduct.length > 0) allocs = inProduct
      }
      const allocPick = pickCandidate(allocs, cmd.componentLabel, (a) => a.alias ?? a.componentType)
      if (!allocPick.ok) {
        if (allocPick.reason === 'none') {
          return reply(
            { intent: 'subcontract', message: `订单 ${order.code} 没有${cmd.componentLabel ?? ''}部件，无法拆单。` },
            ctx,
          )
        }
        return ambiguous(
          ctx,
          'subcontract',
          '可拆部件',
          allocPick.candidates.map(
            (a) =>
              `${refs[a.componentId]?.productName ?? '散件'}·${a.alias ?? a.componentType}：BOM ${formatComponentPieces(a.componentType, a.bomQuantity, refs[a.componentId]?.perSetQty)}，未分配 ${formatComponentPieces(a.componentType, a.unallocatedQuantity, refs[a.componentId]?.perSetQty)}`,
          ),
        )
      }
      const alloc = allocPick.item
      const ref = refs[alloc.componentId]
      const perSet = ref?.perSetQty && ref.perSetQty > 0 ? ref.perSetQty : 1
      targetLabel = `${ref?.productName ?? order.title}·${alloc.alias ?? alloc.componentType}`
      plan =
        cmd.quantity === null
          ? planComponentSplit(alloc, ref, null)
          : /套/.test(ctx.text)
            ? planComponentSplit(alloc, ref, cmd.quantity)
            : planComponentSplit(alloc, ref, cmd.quantity / perSet, cmd.quantity)
    }

    // 2) 供应商
    if (!cmd.supplierHint) {
      return reply(
        {
          intent: 'subcontract',
          message: `要把${targetLabel}拆给哪家供应商？例如「把${cmd.productHint ?? cmd.componentLabel ?? '卡牌'}整个外发给示例纸品厂 ${fmt(order.totalSets)} 套」，或「只把${cmd.productHint ?? '该商品'}的卡牌外发给示例纸品厂」。`,
        },
        ctx,
      )
    }
    const suppliers = await listSuppliers({ activeOnly: true })
    const supPick = pickCandidate(suppliers, cmd.supplierHint, (s) => s.name)
    if (!supPick.ok) {
      return supPick.reason === 'none'
        ? reply(
            { intent: 'subcontract', message: `供应商库里没找到「${cmd.supplierHint}」，请核对名称或先在供应商页新建。` },
            ctx,
          )
        : ambiguous(ctx, 'subcontract', '供应商', supPick.candidates.map((s) => `${s.name}（${s.code}）`))
    }
    const supplier = supPick.item
    const missing = plan.missing
    const proposal: AiActionProposal = {
      type: 'create_subcontract',
      title: `新建拆单 · ${order.code}`,
      summary: `为订单 ${order.code} 新建拆单草稿：${targetLabel} 分配给 ${supplier.name}`,
      diff: [
        { label: '订单', before: null, after: `${order.code} · ${order.title}` },
        { label: '供应商', before: null, after: supplier.name },
        {
          label: '拆分方式',
          before: null,
          after:
            plan.mode === 'product'
              ? `按商品整组外发（${plan.productName ?? ''} 全部配件）`
              : '按配件拆分（单个配件）',
        },
        ...plan.items.map((it) => ({
          label: it.label,
          before: `未分配 ${formatComponentPieces(it.componentType, it.unallocatedBefore, it.perSetQty)}`,
          after: `分配 ${formatComponentPieces(it.componentType, it.allocatedQuantity, it.perSetQty)}，剩余未分配 ${formatComponentPieces(it.componentType, it.unallocatedAfter, it.perSetQty)}`,
        })),
        ...(cmd.expectedDelivery
          ? [{ label: '预计交付', before: null, after: cmd.expectedDelivery }]
          : []),
        ...(cmd.amount !== null ? [{ label: '金额', before: null, after: `${fmt(cmd.amount)} USD` }] : []),
      ],
      adminOnly: false,
      missing,
      payload:
        missing.length === 0
          ? {
              orderId: order.id,
              orderCode: order.code,
              subContractId: null,
              subContractCode: null,
              supplierId: supplier.id,
              supplierName: supplier.name,
              amount: cmd.amount,
              currency: 'USD',
              expectedDelivery: cmd.expectedDelivery,
              notes: null,
              items: plan.items.map((it) => ({
                componentId: it.componentId,
                label: it.label,
                allocatedQuantity: it.allocatedQuantity,
                unitPriceIncTax: null,
                notes: null,
              })),
              originalText: ctx.text.slice(0, 2000),
              expectedBefore: null,
            }
          : null,
    }
    return reply(
      {
        intent: 'subcontract',
        message:
          missing.length === 0
            ? `已准备为 ${order.code} 新建拆单草稿（${plan.mode === 'product' ? '按商品整组' : '按配件'}），请核对确认卡，点「允许」才创建。`
            : `暂时不能这样拆单，原因在确认卡里：`,
        actionProposal: proposal,
        links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
      },
      ctx,
    )
  }

  // update：仍按单个配件定位（调整草稿拆单的某一配件分配）
  const allocs = cmd.componentType
    ? order.allocations.filter((a) => a.componentType === cmd.componentType)
    : order.allocations
  const allocPick = pickCandidate(allocs, cmd.componentLabel, (a) => a.alias ?? a.componentType)
  if (!allocPick.ok) {
    if (allocPick.reason === 'none') {
      return reply(
        { intent: 'subcontract', message: `订单 ${order.code} 没有${cmd.componentLabel ?? ''}部件，无法拆单。` },
        ctx,
      )
    }
    return ambiguous(
      ctx,
      'subcontract',
      '可拆部件',
      allocPick.candidates.map(
        (a) => `${a.alias ?? a.componentType}：BOM ${formatComponentPieces(a.componentType, a.bomQuantity, refs[a.componentId]?.perSetQty)}，未分配 ${formatComponentPieces(a.componentType, a.unallocatedQuantity, refs[a.componentId]?.perSetQty)}`,
      ),
    )
  }
  const alloc = allocPick.item
  const bomItem = order.components.items.find((it) => it.id === alloc.componentId)
  const perSet =
    bomItem && typeof bomItem.values.quantity === 'number' ? bomItem.values.quantity : 1
  const compLabel = `${bomItem?.productName ?? order.title}·${alloc.alias ?? alloc.componentType}`
  const qtyPieces =
    cmd.quantity === null ? null : /套/.test(ctx.text) ? cmd.quantity * perSet : cmd.quantity

  // update：定位可编辑子合同（拆单确认即已下发，存量草稿同口径）
  const drafts = order.subContracts.filter(
    (sc) => ['draft', 'issued'].includes(sc.status) && sc.items.some((it) => it.componentId === alloc.componentId),
  )
  const subPick = pickCandidate(drafts, cmd.supplierHint, (sc) => sc.supplierName)
  if (!subPick.ok) {
    return subPick.reason === 'none'
      ? reply(
          {
            intent: 'subcontract',
            message: `订单 ${order.code} 的${compLabel}没有可调整的拆单（已交付/已作废拆单不能改）。`,
          },
          ctx,
        )
      : ambiguous(
          ctx,
          'subcontract',
          '拆单',
          subPick.candidates.map((sc) => `${sc.code} · ${sc.supplierName} · 分配 ${fmt(sc.items.find((it) => it.componentId === alloc.componentId)?.allocatedQuantity ?? 0)}`),
        )
  }
  const sub = subPick.item
  const curItem = sub.items.find((it) => it.componentId === alloc.componentId)!
  const newQty = qtyPieces ?? curItem.allocatedQuantity
  const othersAllocated = alloc.allocatedQuantity - curItem.allocatedQuantity
  const missing: string[] = []
  if (newQty <= 0) missing.push('分配数量必须大于 0')
  if (othersAllocated + newQty > alloc.bomQuantity) {
    missing.push(
      `调整后累计分配 ${fmt(othersAllocated + newQty)} 超过 BOM 总量 ${fmt(alloc.bomQuantity)}，超分配会被拒绝`,
    )
  }
  let supplierId = sub.supplierId
  let supplierName = sub.supplierName
  if (cmd.supplierHint && !sub.supplierName.includes(cmd.supplierHint)) {
    const suppliers = await listSuppliers({ activeOnly: true })
    const supPick = pickCandidate(suppliers, cmd.supplierHint, (s) => s.name)
    if (!supPick.ok) {
      return supPick.reason === 'none'
        ? reply({ intent: 'subcontract', message: `供应商库里没找到「${cmd.supplierHint}」。` }, ctx)
        : ambiguous(ctx, 'subcontract', '供应商', supPick.candidates.map((s) => `${s.name}（${s.code}）`))
    }
    supplierId = supPick.item.id
    supplierName = supPick.item.name
  }
  const newDelivery = cmd.expectedDelivery ?? sub.expectedDelivery
  const proposal: AiActionProposal = {
    type: 'update_subcontract',
    title: `调整拆单 · ${sub.code}`,
    summary: `调整订单 ${order.code} 的草稿拆单 ${sub.code}`,
    diff: [
      { label: '拆单', before: null, after: `${sub.code} · ${order.code}` },
      ...(supplierName !== sub.supplierName
        ? [{ label: '供应商', before: sub.supplierName, after: supplierName }]
        : []),
      ...(newQty !== curItem.allocatedQuantity
        ? [
            {
              label: compLabel,
              before: `分配 ${fmt(curItem.allocatedQuantity)}`,
              after: `分配 ${fmt(newQty)}，剩余未分配 ${fmt(alloc.bomQuantity - othersAllocated - newQty)}`,
            },
          ]
        : []),
      ...(newDelivery !== sub.expectedDelivery
        ? [{ label: '预计交付', before: sub.expectedDelivery ?? '未填', after: newDelivery ?? '未填' }]
        : []),
      ...(cmd.amount !== null && cmd.amount !== sub.amount
        ? [{ label: '金额', before: sub.amount === null ? '未填' : fmt(sub.amount), after: fmt(cmd.amount) }]
        : []),
    ],
    adminOnly: false,
    missing,
    payload:
      missing.length === 0
        ? {
            orderId: order.id,
            orderCode: order.code,
            subContractId: sub.id,
            subContractCode: sub.code,
            supplierId,
            supplierName,
            amount: cmd.amount ?? sub.amount,
            currency: sub.currency,
            expectedDelivery: newDelivery,
            notes: sub.notes,
            items: sub.items.map((it) => ({
              componentId: it.componentId,
              label:
                it.componentId === alloc.componentId
                  ? compLabel
                  : (order.allocations.find((a) => a.componentId === it.componentId)?.alias ?? it.componentId),
              allocatedQuantity:
                it.componentId === alloc.componentId ? newQty : it.allocatedQuantity,
              unitPriceIncTax: it.unitPriceIncTax,
              notes: it.notes,
            })),
            originalText: ctx.text.slice(0, 2000),
            expectedBefore: {
              supplierId: sub.supplierId,
              status: sub.status,
              expectedDelivery: sub.expectedDelivery,
              items: sub.items.map((it) => ({
                componentId: it.componentId,
                allocatedQuantity: it.allocatedQuantity,
              })),
            },
          }
        : null,
  }
  return reply(
    {
      intent: 'subcontract',
      message:
        missing.length === 0
          ? `已准备调整拆单 ${sub.code}，请核对确认卡，点「允许」才保存。`
          : `暂时不能这样调整拆单，原因在确认卡里：`,
      actionProposal: proposal,
      links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
    },
    ctx,
  )
}

// ─── 发货批次 ────────────────────────────────────────────────────────────────

async function buildShipmentBatchReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parseShipmentUpdateCommand(ctx.text, ctx.today)
  const order = await resolveOrder(ctx)
  if (!order) return needOrder(ctx, 'shipment_batch', '发货批次')
  const ships = order.shipments
  if (cmd.mode === 'query') {
    return reply(
      {
        intent: 'shipment_batch',
        message:
          ships.length === 0
            ? `订单 ${order.code} 还没有发货批次（状态：${ORDER_STATUS_LABELS[order.status]}）。`
            : `订单 ${order.code} 共 ${ships.length} 批发货，已发 ${fmt(order.shippedSets)} / ${fmt(order.totalSets)} 套：`,
        summaryLines: ships.map(
          (s) =>
            `第 ${s.batchNo} 批 ${s.code} · ${s.shipDate ?? '日期未填'} · ${s.carrier ?? '承运未填'}${s.trackingNo ? ` · 运单 ${s.trackingNo}` : ''} · ${s.status}`,
        ),
        links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
      },
      ctx,
    )
  }
  const candidates = cmd.batchNo ? ships.filter((s) => s.batchNo === cmd.batchNo) : ships
  const pick = pickCandidate(candidates, null, (s) => s.code)
  if (!pick.ok) {
    return pick.reason === 'none'
      ? reply(
          {
            intent: 'shipment_batch',
            message: cmd.batchNo
              ? `订单 ${order.code} 没有第 ${cmd.batchNo} 批发货。`
              : `订单 ${order.code} 还没有发货批次。`,
          },
          ctx,
        )
      : ambiguous(
          ctx,
          'shipment_batch',
          '发货批次',
          pick.candidates.map((s) => `第 ${s.batchNo} 批 ${s.code} · ${s.shipDate ?? '日期未填'}`),
        )
  }
  const ship = pick.item
  const totalQty = ship.items.reduce((sum, it) => sum + it.quantity, 0)
  if (cmd.mode === 'delete') {
    if (!ctx.isAdmin) {
      return reply(
        { intent: 'shipment_batch', message: '删除发货批次仅管理员可用，我不能为你操作。' },
        ctx,
      )
    }
    const proposal: AiActionProposal = {
      type: 'delete_shipment',
      title: `删除发货批次 · ${ship.code}`,
      summary: `删除订单 ${order.code} 第 ${ship.batchNo} 批发货（管理员确认）`,
      diff: [
        { label: '批次', before: `${ship.code} · ${ship.items.length} 个配件 · 共 ${fmt(totalQty)} 件`, after: '删除' },
        { label: '连带影响', before: null, after: '订单已发量与发货状态按剩余批次重算；已关联出口单证/供应商发票/退税记录的批次会被拒绝' },
      ],
      adminOnly: true,
      missing: [],
      payload: {
        orderId: order.id,
        orderCode: order.code,
        shipmentId: ship.id,
        shipmentCode: ship.code,
        batchNo: ship.batchNo,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore: { status: ship.status, itemCount: ship.items.length, totalQuantity: totalQty },
      },
    }
    return reply(
      {
        intent: 'shipment_batch',
        message: `已准备删除第 ${ship.batchNo} 批发货 ${ship.code}，请核对确认卡，点「允许」才删除。`,
        actionProposal: proposal,
      },
      ctx,
    )
  }
  // update
  const changes: {
    shipDate?: string | null
    carrier?: string | null
    trackingNo?: string | null
    items?: Array<{ componentId: string; alias: string; quantity: number }>
  } = {}
  const diff: Array<{ label: string; before: string | null; after: string }> = [
    { label: '批次', before: null, after: `${ship.code} · 第 ${ship.batchNo} 批 · ${order.code}` },
  ]
  if (cmd.shipDate) {
    changes.shipDate = cmd.shipDate
    diff.push({ label: '发货日期', before: ship.shipDate ?? '未填', after: cmd.shipDate })
  }
  if (cmd.carrier) {
    changes.carrier = cmd.carrier
    diff.push({ label: '承运方式', before: ship.carrier ?? '未填', after: cmd.carrier })
  }
  if (cmd.trackingNo) {
    changes.trackingNo = cmd.trackingNo
    diff.push({ label: '运单号', before: ship.trackingNo ?? '未填', after: cmd.trackingNo })
  }
  const missing: string[] = []
  if (cmd.sets !== null) {
    // 按套数等比折算各配件（与登记发货同一口径），单配件批次直接改量
    if (ship.items.length === 1) {
      const it = ship.items[0]
      const alloc = order.allocations.find((a) => a.componentId === it.componentId)
      const bomItem = order.components.items.find((b) => b.id === it.componentId)
      const perSet =
        bomItem && typeof bomItem.values.quantity === 'number' ? bomItem.values.quantity : 1
      const newQty = cmd.sets * perSet
      changes.items = [{ componentId: it.componentId, alias: alloc?.alias ?? it.componentId, quantity: newQty }]
      diff.push({
        label: alloc?.alias ?? '配件数量',
        before: `${fmt(it.quantity)} 件`,
        after: `${fmt(newQty)} 件（${fmt(cmd.sets)} 套）`,
      })
    } else {
      missing.push('该批次有多个配件，改套数请到订单页逐配件调整，避免折算口径出错')
    }
  }
  if (Object.keys(changes).length === 0 && missing.length === 0) {
    return reply(
      {
        intent: 'shipment_batch',
        message: '没识别到要改的字段。可以说「把第一批发货运单号改成 SF123」「上一批发货日期改到明天」。',
      },
      ctx,
    )
  }
  const proposal: AiActionProposal = {
    type: 'update_shipment',
    title: `修改发货批次 · ${ship.code}`,
    summary: `修改订单 ${order.code} 第 ${ship.batchNo} 批发货`,
    diff,
    adminOnly: false,
    missing,
    payload:
      missing.length === 0
        ? {
            orderId: order.id,
            orderCode: order.code,
            shipmentId: ship.id,
            shipmentCode: ship.code,
            batchNo: ship.batchNo,
            changes,
            originalText: ctx.text.slice(0, 2000),
            expectedBefore: {
              shipDate: ship.shipDate,
              carrier: ship.carrier,
              trackingNo: ship.trackingNo,
              status: ship.status,
              items: ship.items.map((it) => ({ componentId: it.componentId, quantity: it.quantity })),
            },
          }
        : null,
  }
  return reply(
    {
      intent: 'shipment_batch',
      message:
        missing.length === 0
          ? `已准备修改第 ${ship.batchNo} 批发货，请核对确认卡，点「允许」才保存。`
          : '暂时不能这样改，原因在确认卡里：',
      actionProposal: proposal,
      links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
    },
    ctx,
  )
}

// ─── 发票 ────────────────────────────────────────────────────────────────────

async function buildInvoiceReply(ctx: Ctx): Promise<AssistantReply> {
  if (!ctx.isAdmin) {
    return reply(
      { intent: 'invoice_action', message: '发票确认/匹配仅管理员可用，我不能为你操作。' },
      ctx,
    )
  }
  const cmd = parseInvoiceCommand(ctx.text)
  const { items } = await listIncomingInvoices({ status: 'pending' })
  if (cmd.mode === 'explain') {
    if (items.length === 0) {
      return reply({ intent: 'invoice_action', message: '没有待确认的进项发票。' }, ctx)
    }
    return reply(
      {
        intent: 'invoice_action',
        message: `待确认发票 ${items.length} 张，逐张说明如下（确认前不会入账）：`,
        summaryLines: items.map((inv) => {
          const basis =
            inv.invoiceType === 'supplier'
              ? `供应商抬头${inv.supplierName ? `，已匹配供应商 ${inv.supplierName}` : '，尚未匹配供应商'}${inv.orderCode ? `，关联订单 ${inv.orderCode}` : '，未关联订单'}`
              : `无供应商抬头，按费用发票待确认${inv.expenseCategory ? `，类别 ${inv.expenseCategory}` : '，类别未定'}`
          return `${inv.sellerName} · ¥${(inv.totalCents / 100).toFixed(2)} · ${inv.invoiceDate} · ${basis}`
        }),
        links: [{ href: '/incoming-invoices', label: '打开进项发票' }],
      },
      ctx,
    )
  }
  const hint = cmd.hint
  const candidates = hint
    ? items.filter(
        (inv) =>
          inv.sellerName.includes(hint) ||
          (hint === '无抬头' && inv.invoiceType === 'expense') ||
          (inv.expenseCategory ?? '').includes(hint) ||
          inv.invoiceNumber.includes(hint),
      )
    : items
  const pick = pickCandidate(candidates, null, (inv) => inv.sellerName)
  if (!pick.ok) {
    return pick.reason === 'none'
      ? reply(
          {
            intent: 'invoice_action',
            message: hint ? `待确认发票里没有符合「${hint}」的。` : '没有待确认的进项发票。',
          },
          ctx,
        )
      : ambiguous(
          ctx,
          'invoice_action',
          '待确认发票',
          pick.candidates.map(
            (inv) => `${inv.sellerName} · ¥${(inv.totalCents / 100).toFixed(2)} · ${inv.invoiceDate}`,
          ),
        )
  }
  const inv = pick.item
  const detail = await getIncomingInvoiceDetail(inv.id)
  if (!detail) {
    return reply({ intent: 'invoice_action', message: '发票不存在或已被删除。' }, ctx)
  }
  const expectedBefore = {
    status: detail.status,
    supplierId: detail.supplierId ?? null,
    orderId: detail.orderId ?? null,
    expenseCategory: detail.expenseCategory ?? null,
    totalCents: detail.totalCents,
  }
  if (cmd.mode === 'confirm') {
    const missing: string[] = []
    if (detail.invoiceType === 'supplier' && !detail.supplierId) {
      missing.push('供应商发票尚未匹配供应商，确认会被拒绝；请先改匹配供应商')
    }
    const proposal: AiActionProposal = {
      type: 'confirm_invoice',
      title: `确认发票 · ${inv.sellerName}`,
      summary: `确认待确认发票 ${inv.invoiceNumber} 入账（管理员确认）`,
      diff: [
        { label: '发票', before: null, after: `${inv.sellerName} · ${inv.invoiceNumber} · ¥${(inv.totalCents / 100).toFixed(2)}` },
        {
          label: '匹配依据',
          before: null,
          after:
            detail.invoiceType === 'supplier'
              ? `供应商抬头${inv.supplierName ? `，供应商 ${inv.supplierName}` : ''}${inv.orderCode ? `，订单 ${inv.orderCode}` : ''}`
              : `无抬头费用发票，类别 ${detail.expenseCategory ?? '其他'}`,
        },
        { label: '状态', before: '待确认', after: '已确认入账' },
      ],
      adminOnly: true,
      missing,
      payload:
        missing.length === 0
          ? {
              invoiceId: inv.id,
              invoiceNumber: inv.invoiceNumber,
              sellerName: inv.sellerName,
              originalText: ctx.text.slice(0, 2000),
              expectedBefore,
            }
          : null,
    }
    return reply(
      {
        intent: 'invoice_action',
        message:
          missing.length === 0
            ? '已准备确认这张发票，请核对确认卡，点「允许」才入账。'
            : '暂时不能确认，原因在确认卡里：',
        actionProposal: proposal,
        links: [{ href: '/incoming-invoices', label: '打开进项发票' }],
      },
      ctx,
    )
  }
  // update_match
  const changes: {
    expenseCategory?: string | null
    supplierId?: string | null
    supplierName?: string | null
    orderId?: string | null
    orderCode?: string | null
  } = {}
  const diff: Array<{ label: string; before: string | null; after: string }> = [
    { label: '发票', before: null, after: `${inv.sellerName} · ${inv.invoiceNumber} · ¥${(inv.totalCents / 100).toFixed(2)}` },
  ]
  const missing: string[] = []
  if (cmd.expenseCategory) {
    if (!(EXPENSE_CATEGORIES as readonly string[]).includes(cmd.expenseCategory)) {
      missing.push(`费用类别只能是：${EXPENSE_CATEGORIES.join('、')}`)
    } else {
      changes.expenseCategory = cmd.expenseCategory
      diff.push({ label: '费用类别', before: detail.expenseCategory ?? '未定', after: cmd.expenseCategory })
    }
  }
  if (cmd.targetOrderCode) {
    const found = await listOrders({ keyword: cmd.targetOrderCode })
    const hit = found.find((o) => o.code.toUpperCase() === cmd.targetOrderCode!.toUpperCase())
    if (!hit) {
      missing.push(`未找到订单 ${cmd.targetOrderCode}，不能改匹配`)
    } else {
      changes.orderId = hit.id
      changes.orderCode = hit.code
      diff.push({ label: '关联订单', before: inv.orderCode ?? '未关联', after: hit.code })
    }
  }
  if (cmd.supplierHint) {
    const suppliers = await listSuppliers({ activeOnly: true })
    const supPick = pickCandidate(suppliers, cmd.supplierHint, (s) => s.name)
    if (!supPick.ok) {
      return supPick.reason === 'none'
        ? reply({ intent: 'invoice_action', message: `供应商库里没找到「${cmd.supplierHint}」。` }, ctx)
        : ambiguous(ctx, 'invoice_action', '供应商', supPick.candidates.map((s) => `${s.name}（${s.code}）`))
    }
    changes.supplierId = supPick.item.id
    changes.supplierName = supPick.item.name
    diff.push({ label: '关联供应商', before: inv.supplierName ?? '未匹配', after: supPick.item.name })
  }
  if (Object.keys(changes).length === 0 && missing.length === 0) {
    return reply(
      {
        intent: 'invoice_action',
        message: '没识别到要改的匹配。可以说「无抬头那张记到运费物流」「把纸张发票改匹配到 BG-2026-001」。',
      },
      ctx,
    )
  }
  const proposal: AiActionProposal = {
    type: 'update_invoice',
    title: `发票改匹配 · ${inv.sellerName}`,
    summary: `修改发票 ${inv.invoiceNumber} 的匹配/归类（管理员确认，金额税额服务端重算校验）`,
    diff,
    adminOnly: true,
    missing,
    payload:
      missing.length === 0
        ? {
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            sellerName: inv.sellerName,
            originalText: ctx.text.slice(0, 2000),
            expectedBefore,
            changes,
          }
        : null,
  }
  return reply(
    {
      intent: 'invoice_action',
      message:
        missing.length === 0
          ? '已准备修改发票匹配，请核对确认卡，点「允许」才保存。'
          : '暂时不能这样改，原因在确认卡里：',
      actionProposal: proposal,
      links: [{ href: '/incoming-invoices', label: '打开进项发票' }],
    },
    ctx,
  )
}

// ─── 复制订单 / 退税 / 报价转单 ──────────────────────────────────────────────

async function buildCopyOrderReply(ctx: Ctx): Promise<AssistantReply> {
  const order = await resolveOrder(ctx)
  if (!order) return needOrder(ctx, 'copy_order', '要复制的订单')
  const games = [...new Set(order.components.items.map((it) => it.productName ?? order.title))]
  const proposal: AiActionProposal = {
    type: 'copy_order',
    title: `复制订单 · ${order.code}`,
    summary: `复制订单 ${order.code} 为新草稿订单`,
    diff: [
      { label: '来源订单', before: null, after: `${order.code} · ${order.title}（${order.customerName}）` },
      { label: '带入', before: null, after: `客户、币种、游戏与部件规格（${games.join('、')}），文件以引用带入` },
      { label: '清空待填', before: null, after: 'PO 号、预计出货、订单金额清空，新单为草稿请重新核对套数' },
    ],
    adminOnly: false,
    missing: [],
    payload: {
      sourceOrderId: order.id,
      sourceOrderCode: order.code,
      sourceTitle: order.title,
      customerName: order.customerName,
      originalText: ctx.text.slice(0, 2000),
    },
  }
  return reply(
    {
      intent: 'copy_order',
      message: `已准备复制订单 ${order.code} 为新草稿，请核对确认卡，点「允许」才创建。`,
      actionProposal: proposal,
      links: [{ href: `/orders/${order.id}`, label: `查看 ${order.code}` }],
    },
    ctx,
  )
}

async function buildTaxRebateReply(ctx: Ctx): Promise<AssistantReply> {
  if (!ctx.isAdmin) {
    return reply(
      { intent: 'tax_rebate_update', message: '退税登记仅管理员可用，我不能为你操作。' },
      ctx,
    )
  }
  const cmd = parseTaxRebateCommand(ctx.text, ctx.today)
  if (!cmd.status) {
    return reply(
      { intent: 'tax_rebate_update', message: '没识别到退税动作。可以说「这单退税已申报」「退税到账 12000」。' },
      ctx,
    )
  }
  const order = await resolveOrder(ctx)
  const data = await loadTaxRebates({})
  const records = data.records.filter((r) => !order || r.orderId === order.id)
  const actionable = records.filter((r) =>
    cmd.status === 'declared'
      ? r.status === 'pending'
      : cmd.status === 'reviewed'
        ? r.status === 'declared'
        : r.status !== 'received',
  )
  const pick = pickCandidate(actionable, null, (r) => r.orderCode)
  if (!pick.ok) {
    return pick.reason === 'none'
      ? reply(
          {
            intent: 'tax_rebate_update',
            message: order
              ? `订单 ${order.code} 没有可登记到该状态的退税记录（可能尚未生成退税跟踪，或已到该状态）。`
              : '没有可登记到该状态的退税记录。',
            links: [{ href: '/tax-rebates', label: '打开退税跟踪' }],
          },
          ctx,
        )
      : ambiguous(
          ctx,
          'tax_rebate_update',
          '退税记录',
          pick.candidates.map((r) => `${r.orderCode} · ${r.orderTitle} · 状态 ${r.status}`),
        )
  }
  const rec = pick.item
  const date = cmd.date ?? ctx.today
  const statusLabel = { declared: '已申报', reviewed: '审核中', received: '已到账' }[cmd.status]
  const missing: string[] = []
  if (cmd.status === 'received' && cmd.receivedAmountCents === null && rec.receivedAmountCents === null) {
    missing.push('退税到账需要金额，例如「退税到账 12000」')
  }
  const proposal: AiActionProposal = {
    type: 'update_tax_rebate',
    title: `退税登记 · ${rec.orderCode}`,
    summary: `退税记录 ${rec.orderCode} 登记为${statusLabel}（管理员确认）`,
    diff: [
      { label: '退税记录', before: null, after: `${rec.orderCode} · ${rec.orderTitle}` },
      { label: '状态', before: rec.status, after: statusLabel },
      { label: '日期', before: null, after: date },
      ...(cmd.receivedAmountCents !== null
        ? [{ label: '到账金额', before: rec.receivedAmountCents === null ? '未填' : `¥${(rec.receivedAmountCents / 100).toFixed(2)}`, after: `¥${(cmd.receivedAmountCents / 100).toFixed(2)}` }]
        : []),
    ],
    adminOnly: true,
    missing,
    payload:
      missing.length === 0
        ? {
            recordId: rec.id,
            orderId: rec.orderId,
            orderCode: rec.orderCode,
            status: cmd.status,
            date,
            receivedAmountCents: cmd.receivedAmountCents,
            originalText: ctx.text.slice(0, 2000),
            expectedBefore: { status: rec.status, receivedAmountCents: rec.receivedAmountCents },
          }
        : null,
  }
  return reply(
    {
      intent: 'tax_rebate_update',
      message:
        missing.length === 0
          ? '已准备登记退税，请核对确认卡，点「允许」才保存。'
          : '暂时不能登记，原因在确认卡里：',
      actionProposal: proposal,
      links: [{ href: '/tax-rebates', label: '打开退税跟踪' }],
    },
    ctx,
  )
}

async function buildQuoteConvertReply(ctx: Ctx): Promise<AssistantReply> {
  if (!ctx.isAdmin) {
    return reply(
      { intent: 'quote_convert', message: '报价转订单仅管理员可用，我不能为你操作。' },
      ctx,
    )
  }
  const hint = parseQuoteHint(ctx.text)
  const quotes = (await listQuotes()).filter((q) => !q.convertedOrderId)
  const candidates = hint
    ? quotes.filter(
        (q) => q.code.toUpperCase() === hint.toUpperCase() || q.gameName.includes(hint) || hint.includes(q.gameName),
      )
    : quotes
  const pick = pickCandidate(candidates, null, (q) => q.gameName)
  if (!pick.ok) {
    return pick.reason === 'none'
      ? reply({ intent: 'quote_convert', message: '没有可转订单的报价（可能都已转单，或指代没匹配上）。' }, ctx)
      : ambiguous(
          ctx,
          'quote_convert',
          '报价',
          pick.candidates.map((q) => `${q.code} · ${q.gameName} · ${fmt(q.sets)} 套 · ${q.status}`),
        )
  }
  const quote = pick.item
  const missing: string[] = []
  if (!quote.customerId) missing.push('该报价未关联客户，请先在报价中选择客户再转订单')
  const proposal: AiActionProposal = {
    type: 'convert_quote',
    title: `报价转订单 · ${quote.code}`,
    summary: `把报价 ${quote.code}（${quote.gameName}）转成草稿订单（管理员确认）`,
    diff: [
      { label: '报价', before: null, after: `${quote.code} · ${quote.gameName} · ${fmt(quote.sets)} 套` },
      { label: '客户', before: null, after: quote.customerName ?? '未关联' },
      { label: '结果', before: quote.status, after: '新建草稿订单，报价标记已转单' },
    ],
    adminOnly: true,
    missing,
    payload:
      missing.length === 0
        ? {
            quoteId: quote.id,
            quoteCode: quote.code,
            gameName: quote.gameName,
            originalText: ctx.text.slice(0, 2000),
            expectedBefore: { status: quote.status, convertedOrderId: quote.convertedOrderId },
          }
        : null,
  }
  return reply(
    {
      intent: 'quote_convert',
      message:
        missing.length === 0
          ? '已准备把报价转成草稿订单，请核对确认卡，点「允许」才创建。'
          : '暂时不能转单，原因在确认卡里：',
      actionProposal: proposal,
      links: [{ href: '/quotes', label: '打开报价与利润' }],
    },
    ctx,
  )
}

/** 第二批指令入口：命中返回回复，未命中返回 null 交回原有意图链 */
export async function buildBatch2Reply(ctx: Ctx): Promise<AssistantReply | null> {
  const { text } = ctx
  if (isCopyOrderIntent(text)) return buildCopyOrderReply(ctx)
  if (isQuoteConvertIntent(text)) return buildQuoteConvertReply(ctx)
  if (isTaxRebateUpdateIntent(text)) return buildTaxRebateReply(ctx)
  if (isInvoiceCommandIntent(text)) return buildInvoiceReply(ctx)
  if (isSubcontractIntent(text)) return buildSubcontractReply(ctx)
  if (isShipmentBatchIntent(text)) return buildShipmentBatchReply(ctx)
  return null
}
