import 'server-only'

import { z } from 'zod'

import type { ComponentItem } from '@/config/accessory-types'
import { accessorySpecPlainText } from '@/lib/accessory-spec-summary'
import {
  cardQuantityForScope,
  componentSpecWithCardQuantity,
  isCardComponent,
} from '@/lib/contract-card-quantity'
import { currencyCodeSchema } from '@/lib/db-audit-batch1'
import {
  allocateBatchAmountCents,
  buildDeclarationElements,
  buildDocumentNumbers,
  computePacking,
  computeTotals,
  missingFields,
  normalizeProductKey,
  roundTo,
  splitAmountByWeights,
  suggestHsCode,
  validateDocuments,
  validateTotals,
  type CustomsHeader,
  type CustomsLine,
  type CustomsTotals,
} from '@/lib/customs-declaration'
import type { CustomsExportMeta } from '@/lib/customs-export'
import { query, withTransaction } from '@/lib/db'

export type CustomsDeclarationView = {
  id: string | null
  shipmentId: string
  meta: CustomsExportMeta
  header: CustomsHeader
  lines: CustomsLine[]
  totals: CustomsTotals
  missing: string[]
  warnings: string[]
}

type ShipmentContext = {
  shipment: {
    id: string
    code: string
    batch_no: number
    carrier: string | null
    tracking_no: string | null
    ship_date: string | null
    estimated_arrival: string | null
    ship_address: Record<string, unknown>
    order_id: string
  }
  order: {
    id: string
    code: string
    title: string
    currency: string
    total_amount: string | null
    components: { items?: ComponentItem[] }
    customer_id: string
    customer_name: string
    customer_phone: string | null
    customer_country: string | null
    order_created_date: string | null
    expected_ship_date: string | null
    billing_address: Record<string, unknown>
  }
  itemsByShipment: Map<string, Array<{ componentId: string; quantity: number }>>
}

async function loadContext(shipmentId: string): Promise<ShipmentContext | null> {
  const r = await query<{
    shipment_id: string
    shipment_code: string
    batch_no: number
    carrier: string | null
    tracking_no: string | null
    ship_date: string | null
    estimated_arrival: string | null
    ship_address: Record<string, unknown>
    order_id: string
    order_code: string
    order_title: string
    currency: string
    total_amount: string | null
    components: { items?: ComponentItem[] }
    customer_id: string
    customer_name: string
    customer_phone: string | null
    customer_country: string | null
    order_created_date: string | null
    expected_ship_date: string | null
    billing_address: Record<string, unknown>
  }>(
    `SELECT s.id AS shipment_id, s.code AS shipment_code, s.batch_no, s.carrier,
            s.tracking_no, s.ship_date::text AS ship_date,
            s.estimated_arrival::text AS estimated_arrival, s.ship_address,
            o.id AS order_id, o.code AS order_code, o.title AS order_title,
            o.currency, o.total_amount::text AS total_amount, o.components,
            c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone,
            c.country AS customer_country,
            o.created_at::date::text AS order_created_date,
            o.expected_ship_date::text AS expected_ship_date,
            c.billing_address
     FROM erp.shipments s
     JOIN erp.orders o ON o.id = s.order_id
     JOIN erp.customers c ON c.id = o.customer_id
     WHERE s.id = $1`,
    [shipmentId],
  )
  const row = r.rows[0]
  if (!row) return null

  const items = await query<{
    shipment_id: string
    component_id: string
    quantity: number
  }>(
    `SELECT si.shipment_id, si.component_id, si.quantity
     FROM erp.shipment_items si
     JOIN erp.shipments s ON s.id = si.shipment_id
     WHERE si.order_id = $1 AND s.batch_no <= $2
     ORDER BY s.batch_no, si.created_at`,
    [row.order_id, row.batch_no],
  )
  const itemsByShipment = new Map<string, Array<{ componentId: string; quantity: number }>>()
  for (const it of items.rows) {
    const arr = itemsByShipment.get(it.shipment_id) ?? []
    arr.push({ componentId: it.component_id, quantity: it.quantity })
    itemsByShipment.set(it.shipment_id, arr)
  }

  return {
    shipment: {
      id: row.shipment_id,
      code: row.shipment_code,
      batch_no: row.batch_no,
      carrier: row.carrier,
      tracking_no: row.tracking_no,
      ship_date: row.ship_date,
      estimated_arrival: row.estimated_arrival,
      ship_address: row.ship_address ?? {},
      order_id: row.order_id,
    },
    order: {
      id: row.order_id,
      code: row.order_code,
      title: row.order_title,
      currency: row.currency,
      total_amount: row.total_amount,
      components: row.components ?? { items: [] },
      customer_id: row.customer_id,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_country: row.customer_country,
      order_created_date: row.order_created_date,
      expected_ship_date: row.expected_ship_date,
      billing_address: row.billing_address ?? {},
    },
    itemsByShipment,
  }
}

type ProductGroup = {
  key: string
  name: string
  isSolo: boolean
  components: ComponentItem[]
  orderUnits: number
}

/** BOM 按商品组归并；散件自成一组（单位=件）。 */
function productGroups(ctx: ShipmentContext): ProductGroup[] {
  const items = Array.isArray(ctx.order.components.items) ? ctx.order.components.items : []
  const map = new Map<string, ProductGroup>()
  for (const it of items) {
    const group = it.productGroup?.trim()
    const isSolo = !group
    const key = group || `solo:${it.id}`
    const name =
      it.productName?.trim() || it.alias?.trim() || ctx.order.title
    const cur =
      map.get(key) ??
      ({ key, name, isSolo, components: [], orderUnits: 0 } satisfies ProductGroup)
    cur.components.push(it)
    if (isSolo) {
      cur.orderUnits =
        (typeof it.quantity === 'number' ? it.quantity : 1) *
        (typeof it.productSets === 'number' ? it.productSets : 1)
    } else {
      cur.orderUnits = Math.max(
        cur.orderUnits,
        typeof it.productSets === 'number' ? it.productSets : 1,
      )
    }
    map.set(key, cur)
  }
  return Array.from(map.values())
}

/** 某批次在某商品组发了多少套（散件=件数）：组内配件取 min(floor(发货件数/单套用量))。 */
function shippedUnits(
  group: ProductGroup,
  shipmentItems: Array<{ componentId: string; quantity: number }>,
): { units: number; incomplete: boolean } {
  const byComponent = new Map(shipmentItems.map((i) => [i.componentId, i.quantity]))
  if (group.isSolo) {
    const c = group.components[0]
    return { units: byComponent.get(c.id) ?? 0, incomplete: false }
  }
  let units = Number.POSITIVE_INFINITY
  let present = 0
  for (const c of group.components) {
    const shipped = byComponent.get(c.id)
    if (shipped === undefined) continue
    present += 1
    const perSet = typeof c.quantity === 'number' && c.quantity > 0 ? c.quantity : 1
    units = Math.min(units, Math.floor(shipped / perSet))
  }
  if (!Number.isFinite(units)) return { units: 0, incomplete: false }
  return { units, incomplete: present < group.components.length }
}

function addressText(addr: Record<string, unknown>): string | null {
  const parts = ['recipient', 'line1', 'line2', 'city', 'state', 'zip', 'country']
    .map((k) => (typeof addr[k] === 'string' ? (addr[k] as string).trim() : ''))
    .filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

type PackingProfileRow = {
  english_name: string | null
  brand: string | null
  legal_unit: string | null
  declaration_elements: string | null
  product_key: string
  customer_id: string | null
  hs_code: string | null
  unit: string
  sets_per_carton: number | null
  carton_gross_kg: string | null
  carton_net_kg: string | null
  carton_length_cm: string | null
  carton_width_cm: string | null
  carton_height_cm: string | null
}

const num = (v: string | null): number | null => (v === null ? null : Number(v))

async function loadProfiles(customerId: string): Promise<Map<string, PackingProfileRow>> {
  const r = await query<PackingProfileRow>(
    `SELECT english_name, brand, legal_unit, declaration_elements,
            product_key, customer_id, hs_code, unit, sets_per_carton,
            carton_gross_kg::text, carton_net_kg::text,
            carton_length_cm::text, carton_width_cm::text, carton_height_cm::text
     FROM erp.packing_profiles
     WHERE customer_id = $1 OR customer_id IS NULL`,
    [customerId],
  )
  const map = new Map<string, PackingProfileRow>()
  // 通用先放，客户专属覆盖
  for (const row of r.rows.filter((x) => x.customer_id === null)) map.set(row.product_key, row)
  for (const row of r.rows.filter((x) => x.customer_id !== null)) map.set(row.product_key, row)
  return map
}

type SettingsRow = {
  domestic_shipper: string | null
  domestic_shipper_code: string | null
  trade_mode: string | null
  exemption_nature: string | null
  incoterm: string | null
  transport_mode: string | null
  origin_country: string | null
  seller_name: string | null
  seller_address: string | null
  seller_uscc: string | null
  seller_customs_code: string | null
  seller_phone: string | null
  agent_name: string | null
  agent_name_en: string | null
  agent_address: string | null
  agent_address_en: string | null
  agent_uscc: string | null
  agent_customs_code: string | null
  agent_phone: string | null
  customs_contact_name: string | null
  customs_contact_phone: string | null
  payment_terms: string | null
  transport_method: string | null
  packaging_type: string | null
  other_packaging: string | null
  brand: string | null
  declaration_elements_template: string | null
  domestic_source_place: string | null
  marks_remark: string | null
}

async function loadSettings(): Promise<SettingsRow | null> {
  const r = await query<SettingsRow>(
    `SELECT domestic_shipper, domestic_shipper_code, trade_mode, exemption_nature,
            incoterm, transport_mode, origin_country,
            seller_name, seller_address, seller_uscc, seller_customs_code, seller_phone,
            agent_name, agent_name_en, agent_address, agent_address_en,
            agent_uscc, agent_customs_code, agent_phone,
            customs_contact_name, customs_contact_phone,
            payment_terms, transport_method, packaging_type, other_packaging,
            brand, declaration_elements_template, domestic_source_place, marks_remark
     FROM erp.customs_settings WHERE id = 1`,
  )
  return r.rows[0] ?? null
}

/** 生成草稿内容（不落库）：汇总本批明细、金额分摊、箱规带入、待补清单。 */
export async function buildCustomsDraft(
  shipmentId: string,
): Promise<CustomsDeclarationView | null> {
  const ctx = await loadContext(shipmentId)
  if (!ctx) return null
  const groups = productGroups(ctx)
  const batchItems = ctx.itemsByShipment.get(ctx.shipment.id) ?? []
  const previousShipments = Array.from(ctx.itemsByShipment.entries()).filter(
    ([id]) => id !== ctx.shipment.id,
  )

  const orderTotalUnits = groups.reduce((a, g) => a + g.orderUnits, 0)
  let batchUnits = 0
  let shippedBeforeUnits = 0
  const groupBatch = groups.map((g) => {
    const batch = shippedUnits(g, batchItems)
    batchUnits += batch.units
    for (const [, items] of previousShipments) {
      shippedBeforeUnits += shippedUnits(g, items).units
    }
    return { group: g, ...batch }
  })

  const orderTotalCents =
    ctx.order.total_amount === null
      ? null
      : Math.round(Number(ctx.order.total_amount) * 100)
  const batchAmountCents = allocateBatchAmountCents({
    orderTotalCents,
    orderTotalUnits,
    shippedBeforeUnits,
    batchUnits,
  })
  const activeGroups = groupBatch.filter((g) => g.units > 0)
  const lineAmounts =
    batchAmountCents === null
      ? activeGroups.map(() => null)
      : splitAmountByWeights(
          batchAmountCents,
          activeGroups.map((g) => g.units),
        )

  const [profiles, settings] = await Promise.all([
    loadProfiles(ctx.order.customer_id),
    loadSettings(),
  ])
  const shipCountry =
    (typeof ctx.shipment.ship_address.country === 'string' &&
      ctx.shipment.ship_address.country.trim()) ||
    ctx.order.customer_country
  const shipCity =
    typeof ctx.shipment.ship_address.city === 'string'
      ? ctx.shipment.ship_address.city.trim() || null
      : null

  const warnings: string[] = []
  const lines: CustomsLine[] = activeGroups.map((g, idx) => {
    const productKey = normalizeProductKey(g.group.name)
    const profile = profiles.get(productKey)
    const shippedByComponent = new Map(batchItems.map((i) => [i.componentId, i.quantity]))
    const shippedCardComponents = g.group.components.filter(
      (c) => isCardComponent(c) && (shippedByComponent.get(c.id) ?? 0) > 0,
    )
    const shippedCardIds = new Set(shippedCardComponents.map((c) => c.id))
    const specParts = g.group.components.map((c) => {
      const label = c.alias?.trim() || c.type
      const text = accessorySpecPlainText(c.type, c.values ?? {})
      if (shippedCardIds.has(c.id)) return componentSpecWithCardQuantity(label, text, c)
      if (isCardComponent(c)) {
        const stripped = text
          .split(/[；;]/)
          .map((x) => x.trim())
          .filter((x) => x && x !== '—' && !/^(?:数量|张数|卡牌数量)\s*[:：]/.test(x))
          .join('；')
        return stripped ? `${label}：${stripped}` : label
      }
      return text && text !== '—' ? `${label}：${text}` : label
    })
    const spec = specParts.join('；').slice(0, 1000)
    const packingInput = {
      quantity: g.units,
      setsPerCarton: profile?.sets_per_carton ?? null,
      cartonGrossKg: num(profile?.carton_gross_kg ?? null),
      cartonNetKg: num(profile?.carton_net_kg ?? null),
      cartonLengthCm: num(profile?.carton_length_cm ?? null),
      cartonWidthCm: num(profile?.carton_width_cm ?? null),
      cartonHeightCm: num(profile?.carton_height_cm ?? null),
    }
    const packing = computePacking(packingInput)
    const totalAmountCents = lineAmounts[idx]
    if (g.incomplete) {
      warnings.push(
        `「${g.group.name}」本批次只发了部分配件，套数按已发配件折算，请核对是否整套出货`,
      )
    }
    const hsSuggestion = suggestHsCode(
      g.group.name,
      g.group.components.map((c) => c.type),
    )
    const brand = profile?.brand ?? settings?.brand ?? '无品牌'
    // 卡牌数量只看本批实际发货的本游戏卡牌部件，不串其他游戏；
    // 本批没发卡牌（如只发盒子）则为 null，合同显示 —
    const cardQty = cardQuantityForScope(
      shippedCardComponents,
      g.units,
      shippedCardComponents.reduce((sum, c) => sum + (shippedByComponent.get(c.id) ?? 0), 0) || null,
    )
    return {
      productKey,
      itemName: g.group.name,
      englishName: profile?.english_name ?? null,
      brand,
      declarationElements:
        profile?.declaration_elements ??
        buildDeclarationElements(
          settings?.declaration_elements_template ?? null,
          brand,
          g.group.name,
        ),
      spec: spec || null,
      hsCode: profile?.hs_code ?? hsSuggestion,
      quantity: g.units,
      unit: profile?.unit ?? (g.group.isSolo ? '件' : '套'),
      cardsPerSet: cardQty.cardsPerSet,
      cardTotal: cardQty.cardTotal,
      legalQuantity: g.units,
      legalUnit: profile?.legal_unit ?? '副',
      finalDestination: shipCountry || null,
      domesticSourcePlace: settings?.domestic_source_place ?? null,
      unitPrice:
        totalAmountCents === null || g.units <= 0
          ? null
          : roundTo(totalAmountCents / 100 / g.units, 4),
      totalAmountCents,
      originCountry: settings?.origin_country ?? '中国',
      exemption: settings?.exemption_nature ?? '一般征税',
      setsPerCarton: packingInput.setsPerCarton,
      cartonCount: packing.cartonCount,
      tailQuantity: packing.tailQuantity,
      cartonGrossKg: packingInput.cartonGrossKg,
      cartonNetKg: packingInput.cartonNetKg,
      cartonLengthCm: packingInput.cartonLengthCm,
      cartonWidthCm: packingInput.cartonWidthCm,
      cartonHeightCm: packingInput.cartonHeightCm,
      totalGrossKg: packing.totalGrossKg,
      totalNetKg: packing.totalNetKg,
      totalVolumeCbm: packing.totalVolumeCbm,
      source: [
        '数量：本批次发货明细自动汇总',
        totalAmountCents === null
          ? '金额：订单总金额缺失，待手动填写'
          : '金额：按累计发货套数比例分摊订单总金额',
        profile ? '箱规：箱规档案带入' : '箱规：待填写（保存后记入箱规档案）',
        !profile?.hs_code && hsSuggestion
          ? 'HS 编码：系统建议，以报关行确认为准'
          : 'HS 编码：箱规档案',
      ].join('；'),
      notes: null,
    }
  })

  if (orderTotalCents === null) {
    warnings.push('订单总金额未填写，本批金额无法自动分摊，请手动填写各行总价')
  }
  if (activeGroups.length > 1 && batchAmountCents !== null) {
    warnings.push('订单含多个商品且无单品价格，本批金额按各商品套数比例拆分，请核对')
  }

  const numbers = buildDocumentNumbers(ctx.order.code, ctx.shipment.batch_no)
  const header: CustomsHeader = {
    domesticShipper: settings?.agent_name ?? settings?.domestic_shipper ?? null,
    domesticShipperCode: settings?.agent_uscc ?? settings?.domestic_shipper_code ?? null,
    overseasConsignee: ctx.order.customer_name,
    consigneeAddress:
      addressText(ctx.shipment.ship_address) ?? addressText(ctx.order.billing_address),
    buyerPhone:
      (typeof ctx.shipment.ship_address.phone === 'string' &&
        ctx.shipment.ship_address.phone.trim()) ||
      ctx.order.customer_phone,
    transportMode: settings?.transport_mode ?? null,
    tradeMode: settings?.trade_mode ?? '一般贸易',
    exemptionNature: settings?.exemption_nature ?? '一般征税',
    incoterm: settings?.incoterm ?? 'CIF',
    tradeCountry: shipCountry || null,
    destinationCountry: shipCountry || null,
    destinationPort: shipCity ?? (shipCountry || null),
    exitCustoms: null,
    departurePort: null,
    transportTool: ctx.shipment.carrier,
    billNo: ctx.shipment.tracking_no,
    licenseNo: null,
    currency: ctx.order.currency,
    marks: settings?.marks_remark ?? null,
    attachedDocuments: null,
    remark: `订单 ${ctx.order.code} 第 ${ctx.shipment.batch_no} 批`,
    amountBasis:
      batchAmountCents === null
        ? '订单总金额缺失，金额待手动填写'
        : `按累计发货套数比例分摊订单总金额（本批 ${batchUnits}/${orderTotalUnits} 套，累计取整差额法）；运费/保费为 CIF 总价构成，不另行加总`,
    status: 'draft',
    contractNo: numbers.contractNo,
    invoiceNo: numbers.invoiceNo,
    packingNo: numbers.packingNo,
    documentDate: ctx.shipment.ship_date ?? new Date().toISOString().slice(0, 10),
    contractDate: ctx.order.order_created_date,
    arrivalDate: ctx.shipment.estimated_arrival ?? ctx.order.expected_ship_date,
    sellerName: settings?.seller_name ?? '宁波皓驰进出口贸易有限公司',
    sellerAddress: settings?.seller_address ?? null,
    sellerUscc: settings?.seller_uscc ?? null,
    sellerCustomsCode: settings?.seller_customs_code ?? null,
    sellerPhone: settings?.seller_phone ?? null,
    agentName: settings?.agent_name ?? settings?.domestic_shipper ?? null,
    agentNameEn: settings?.agent_name_en ?? null,
    agentAddress: settings?.agent_address ?? null,
    agentAddressEn: settings?.agent_address_en ?? null,
    agentUscc: settings?.agent_uscc ?? settings?.domestic_shipper_code ?? null,
    agentCustomsCode: settings?.agent_customs_code ?? null,
    agentPhone: settings?.agent_phone ?? null,
    freightCents: null,
    insuranceCents: null,
    miscCents: 0,
    packagingType: settings?.packaging_type ?? '纸制或纤维板制盒/箱',
    otherPackaging: settings?.other_packaging ?? null,
    paymentTerms: settings?.payment_terms ?? 'TT',
    transportMethod: settings?.transport_method ?? 'Best Way',
    customsContactName: settings?.customs_contact_name ?? null,
    customsContactPhone: settings?.customs_contact_phone ?? null,
    specialRelationship: false,
    priceImpact: false,
    royaltyPayment: false,
  }

  return {
    id: null,
    shipmentId,
    meta: metaOf(ctx),
    header,
    lines,
    totals: computeTotals(lines),
    missing: missingFields(header, lines),
    warnings: [...warnings, ...validateDocuments(header, lines)],
  }
}

function metaOf(ctx: ShipmentContext): CustomsExportMeta {
  return {
    shipmentCode: ctx.shipment.code,
    batchNo: ctx.shipment.batch_no,
    orderCode: ctx.order.code,
    orderTitle: ctx.order.title,
    customerName: ctx.order.customer_name,
    shipDate: ctx.shipment.ship_date,
    carrier: ctx.shipment.carrier,
    trackingNo: ctx.shipment.tracking_no,
  }
}

type DeclarationRow = {
  id: string
  status: 'draft' | 'confirmed'
  domestic_shipper: string | null
  domestic_shipper_code: string | null
  overseas_consignee: string | null
  consignee_address: string | null
  buyer_phone: string | null
  transport_mode: string | null
  trade_mode: string | null
  exemption_nature: string | null
  incoterm: string | null
  trade_country: string | null
  destination_country: string | null
  destination_port: string | null
  exit_customs: string | null
  departure_port: string | null
  transport_tool: string | null
  bill_no: string | null
  license_no: string | null
  currency: string
  marks: string | null
  attached_documents: string | null
  remark: string | null
  amount_basis: string | null
  contract_no: string | null
  invoice_no: string | null
  packing_no: string | null
  document_date: string | null
  contract_date: string | null
  arrival_date: string | null
  seller_name: string | null
  seller_address: string | null
  seller_uscc: string | null
  seller_customs_code: string | null
  seller_phone: string | null
  agent_name: string | null
  agent_name_en: string | null
  agent_address: string | null
  agent_address_en: string | null
  agent_uscc: string | null
  agent_customs_code: string | null
  agent_phone: string | null
  freight_cents: string | null
  insurance_cents: string | null
  misc_cents: string | null
  packaging_type: string | null
  other_packaging: string | null
  payment_terms: string | null
  transport_method: string | null
  customs_contact_name: string | null
  customs_contact_phone: string | null
  special_relationship: boolean
  price_impact: boolean
  royalty_payment: boolean
  total_amount_cents: string | null
  total_cartons: number | null
  total_gross_kg: string | null
  total_net_kg: string | null
  total_volume_cbm: string | null
}

type LineRow = {
  product_key: string | null
  item_name: string
  english_name: string | null
  brand: string | null
  declaration_elements: string | null
  spec: string | null
  hs_code: string | null
  quantity: string
  unit: string
  cards_per_set: string | null
  card_total: string | null
  legal_quantity: string | null
  legal_unit: string | null
  final_destination: string | null
  domestic_source_place: string | null
  unit_price: string | null
  total_amount_cents: string | null
  origin_country: string | null
  exemption: string | null
  sets_per_carton: number | null
  carton_count: number | null
  tail_quantity: number | null
  carton_gross_kg: string | null
  carton_net_kg: string | null
  carton_length_cm: string | null
  carton_width_cm: string | null
  carton_height_cm: string | null
  total_gross_kg: string | null
  total_net_kg: string | null
  total_volume_cbm: string | null
  source: string | null
  notes: string | null
}

const HEADER_COLUMNS = [
  'domestic_shipper', 'domestic_shipper_code', 'overseas_consignee',
  'consignee_address', 'buyer_phone', 'transport_mode', 'trade_mode',
  'exemption_nature', 'incoterm', 'trade_country', 'destination_country',
  'destination_port', 'exit_customs', 'departure_port', 'transport_tool',
  'bill_no', 'license_no', 'currency', 'marks', 'attached_documents',
  'remark', 'amount_basis', 'contract_no', 'invoice_no', 'packing_no',
  'document_date', 'contract_date', 'arrival_date',
  'seller_name', 'seller_address', 'seller_uscc', 'seller_customs_code',
  'seller_phone', 'agent_name', 'agent_name_en', 'agent_address',
  'agent_address_en', 'agent_uscc', 'agent_customs_code', 'agent_phone',
  'freight_cents', 'insurance_cents', 'misc_cents', 'packaging_type',
  'other_packaging', 'payment_terms', 'transport_method',
  'customs_contact_name', 'customs_contact_phone',
  'special_relationship', 'price_impact', 'royalty_payment',
] as const

function headerValues(h: CustomsHeader): unknown[] {
  return [
    h.domesticShipper, h.domesticShipperCode, h.overseasConsignee,
    h.consigneeAddress, h.buyerPhone, h.transportMode, h.tradeMode,
    h.exemptionNature, h.incoterm, h.tradeCountry, h.destinationCountry,
    h.destinationPort, h.exitCustoms, h.departurePort, h.transportTool,
    h.billNo, h.licenseNo, h.currency.toUpperCase(), h.marks,
    h.attachedDocuments, h.remark, h.amountBasis, h.contractNo, h.invoiceNo,
    h.packingNo, h.documentDate, h.contractDate, h.arrivalDate,
    h.sellerName, h.sellerAddress, h.sellerUscc, h.sellerCustomsCode,
    h.sellerPhone, h.agentName, h.agentNameEn, h.agentAddress,
    h.agentAddressEn, h.agentUscc, h.agentCustomsCode, h.agentPhone,
    h.freightCents, h.insuranceCents, h.miscCents, h.packagingType,
    h.otherPackaging, h.paymentTerms, h.transportMethod,
    h.customsContactName, h.customsContactPhone,
    h.specialRelationship, h.priceImpact, h.royaltyPayment,
  ]
}

function headerFromRow(row: DeclarationRow): CustomsHeader {
  return {
    domesticShipper: row.domestic_shipper,
    domesticShipperCode: row.domestic_shipper_code,
    overseasConsignee: row.overseas_consignee,
    consigneeAddress: row.consignee_address,
    buyerPhone: row.buyer_phone,
    transportMode: row.transport_mode,
    tradeMode: row.trade_mode,
    exemptionNature: row.exemption_nature,
    incoterm: row.incoterm,
    tradeCountry: row.trade_country,
    destinationCountry: row.destination_country,
    destinationPort: row.destination_port,
    exitCustoms: row.exit_customs,
    departurePort: row.departure_port,
    transportTool: row.transport_tool,
    billNo: row.bill_no,
    licenseNo: row.license_no,
    currency: row.currency,
    marks: row.marks,
    attachedDocuments: row.attached_documents,
    remark: row.remark,
    amountBasis: row.amount_basis,
    status: row.status,
    contractNo: row.contract_no,
    invoiceNo: row.invoice_no,
    packingNo: row.packing_no,
    documentDate: row.document_date,
    contractDate: row.contract_date,
    arrivalDate: row.arrival_date,
    sellerName: row.seller_name,
    sellerAddress: row.seller_address,
    sellerUscc: row.seller_uscc,
    sellerCustomsCode: row.seller_customs_code,
    sellerPhone: row.seller_phone,
    agentName: row.agent_name,
    agentNameEn: row.agent_name_en,
    agentAddress: row.agent_address,
    agentAddressEn: row.agent_address_en,
    agentUscc: row.agent_uscc,
    agentCustomsCode: row.agent_customs_code,
    agentPhone: row.agent_phone,
    freightCents: row.freight_cents === null ? null : Number(row.freight_cents),
    insuranceCents: row.insurance_cents === null ? null : Number(row.insurance_cents),
    miscCents: row.misc_cents === null ? null : Number(row.misc_cents),
    packagingType: row.packaging_type,
    otherPackaging: row.other_packaging,
    paymentTerms: row.payment_terms,
    transportMethod: row.transport_method,
    customsContactName: row.customs_contact_name,
    customsContactPhone: row.customs_contact_phone,
    specialRelationship: row.special_relationship,
    priceImpact: row.price_impact,
    royaltyPayment: row.royalty_payment,
  }
}

/** 读取已保存单证数据；不存在返回 null。 */
export async function getCustomsDeclaration(
  shipmentId: string,
): Promise<CustomsDeclarationView | null> {
  const ctx = await loadContext(shipmentId)
  if (!ctx) return null
  const head = await query<DeclarationRow>(
    `SELECT id, status,
            ${HEADER_COLUMNS.filter((c) => !['document_date','contract_date','arrival_date','freight_cents','insurance_cents','misc_cents'].includes(c)).join(', ')},
            document_date::text AS document_date,
            contract_date::text AS contract_date,
            arrival_date::text AS arrival_date,
            freight_cents::text AS freight_cents,
            insurance_cents::text AS insurance_cents,
            misc_cents::text AS misc_cents,
            total_amount_cents::text, total_cartons,
            total_gross_kg::text, total_net_kg::text, total_volume_cbm::text
     FROM erp.customs_declarations WHERE shipment_id = $1`,
    [shipmentId],
  )
  const row = head.rows[0]
  if (!row) return null
  const lineRows = await query<LineRow>(
    `SELECT product_key, item_name, english_name, brand, declaration_elements,
            spec, hs_code, quantity::text, unit, cards_per_set::text, card_total::text,
            legal_quantity::text, legal_unit,
            final_destination, domestic_source_place,
            unit_price::text, total_amount_cents::text, origin_country, exemption,
            sets_per_carton, carton_count, tail_quantity,
            carton_gross_kg::text, carton_net_kg::text,
            carton_length_cm::text, carton_width_cm::text, carton_height_cm::text,
            total_gross_kg::text, total_net_kg::text, total_volume_cbm::text,
            source, notes
     FROM erp.customs_declaration_lines
     WHERE declaration_id = $1 ORDER BY line_no`,
    [row.id],
  )
  const header = headerFromRow(row)
  const lines: CustomsLine[] = lineRows.rows.map((l) => ({
    productKey: l.product_key,
    itemName: l.item_name,
    englishName: l.english_name,
    brand: l.brand,
    declarationElements: l.declaration_elements,
    spec: l.spec,
    hsCode: l.hs_code,
    quantity: Number(l.quantity),
    unit: l.unit,
    cardsPerSet: num(l.cards_per_set),
    cardTotal: num(l.card_total),
    legalQuantity: num(l.legal_quantity),
    legalUnit: l.legal_unit,
    finalDestination: l.final_destination,
    domesticSourcePlace: l.domestic_source_place,
    unitPrice: num(l.unit_price),
    totalAmountCents: l.total_amount_cents === null ? null : Number(l.total_amount_cents),
    originCountry: l.origin_country,
    exemption: l.exemption,
    setsPerCarton: l.sets_per_carton,
    cartonCount: l.carton_count,
    tailQuantity: l.tail_quantity,
    cartonGrossKg: num(l.carton_gross_kg),
    cartonNetKg: num(l.carton_net_kg),
    cartonLengthCm: num(l.carton_length_cm),
    cartonWidthCm: num(l.carton_width_cm),
    cartonHeightCm: num(l.carton_height_cm),
    totalGrossKg: num(l.total_gross_kg),
    totalNetKg: num(l.total_net_kg),
    totalVolumeCbm: num(l.total_volume_cbm),
    source: l.source,
    notes: l.notes,
  }))
  const storedTotals: CustomsTotals = {
    totalAmountCents:
      row.total_amount_cents === null ? null : Number(row.total_amount_cents),
    totalCartons: row.total_cartons,
    totalGrossKg: num(row.total_gross_kg),
    totalNetKg: num(row.total_net_kg),
    totalVolumeCbm: num(row.total_volume_cbm),
  }
  return {
    id: row.id,
    shipmentId,
    meta: metaOf(ctx),
    header,
    lines,
    totals: computeTotals(lines),
    missing: missingFields(header, lines),
    warnings: [...validateTotals(lines, storedTotals), ...validateDocuments(header, lines)],
  }
}

const nullableText = z.string().trim().max(2000).nullable().optional()
const nullableNumber = z.number().finite().nullable().optional()
const nullableCents = z.number().int().nullable().optional()
const nullableDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional()

export const saveCustomsSchema = z.object({
  header: z.object({
    domesticShipper: nullableText,
    domesticShipperCode: nullableText,
    overseasConsignee: nullableText,
    consigneeAddress: nullableText,
    buyerPhone: nullableText,
    transportMode: nullableText,
    tradeMode: nullableText,
    exemptionNature: nullableText,
    incoterm: nullableText,
    tradeCountry: nullableText,
    destinationCountry: nullableText,
    destinationPort: nullableText,
    exitCustoms: nullableText,
    departurePort: nullableText,
    transportTool: nullableText,
    billNo: nullableText,
    licenseNo: nullableText,
    currency: currencyCodeSchema,
    marks: nullableText,
    attachedDocuments: nullableText,
    remark: nullableText,
    amountBasis: nullableText,
    status: z.enum(['draft', 'confirmed']).default('draft'),
    contractNo: nullableText,
    invoiceNo: nullableText,
    packingNo: nullableText,
    documentDate: nullableDate,
    contractDate: nullableDate,
    arrivalDate: nullableDate,
    sellerName: nullableText,
    sellerAddress: nullableText,
    sellerUscc: nullableText,
    sellerCustomsCode: nullableText,
    sellerPhone: nullableText,
    agentName: nullableText,
    agentNameEn: nullableText,
    agentAddress: nullableText,
    agentAddressEn: nullableText,
    agentUscc: nullableText,
    agentCustomsCode: nullableText,
    agentPhone: nullableText,
    freightCents: nullableCents,
    insuranceCents: nullableCents,
    miscCents: nullableCents,
    packagingType: nullableText,
    otherPackaging: nullableText,
    paymentTerms: nullableText,
    transportMethod: nullableText,
    customsContactName: nullableText,
    customsContactPhone: nullableText,
    specialRelationship: z.boolean().default(false),
    priceImpact: z.boolean().default(false),
    royaltyPayment: z.boolean().default(false),
  }),
  lines: z
    .array(
      z.object({
        productKey: nullableText,
        itemName: z.string().trim().min(1).max(300),
        englishName: nullableText,
        brand: nullableText,
        declarationElements: nullableText,
        spec: nullableText,
        hsCode: nullableText,
        quantity: z.number().positive(),
        unit: z.string().trim().min(1).max(20),
        cardsPerSet: z.number().positive().nullable().optional(),
        cardTotal: z.number().min(0).nullable().optional(),
        legalQuantity: nullableNumber,
        legalUnit: nullableText,
        finalDestination: nullableText,
        domesticSourcePlace: nullableText,
        unitPrice: nullableNumber,
        totalAmountCents: z.number().int().nullable().optional(),
        originCountry: nullableText,
        exemption: nullableText,
        setsPerCarton: z.number().int().positive().nullable().optional(),
        cartonCount: z.number().int().min(0).nullable().optional(),
        tailQuantity: z.number().int().min(0).nullable().optional(),
        cartonGrossKg: nullableNumber,
        cartonNetKg: nullableNumber,
        cartonLengthCm: nullableNumber,
        cartonWidthCm: nullableNumber,
        cartonHeightCm: nullableNumber,
        totalGrossKg: nullableNumber,
        totalNetKg: nullableNumber,
        totalVolumeCbm: nullableNumber,
        source: nullableText,
        notes: nullableText,
      }),
    )
    .min(1),
  /** 保存时把卖方/代理/常用默认值记为出口单证设置，后续批次自动带入 */
  saveAsDefault: z.boolean().optional(),
})

export type SaveCustomsInput = z.infer<typeof saveCustomsSchema>

function normalizeHeader(input: SaveCustomsInput['header']): CustomsHeader {
  const t = (v: string | null | undefined) => v ?? null
  return {
    domesticShipper: t(input.domesticShipper),
    domesticShipperCode: t(input.domesticShipperCode),
    overseasConsignee: t(input.overseasConsignee),
    consigneeAddress: t(input.consigneeAddress),
    buyerPhone: t(input.buyerPhone),
    transportMode: t(input.transportMode),
    tradeMode: t(input.tradeMode),
    exemptionNature: t(input.exemptionNature),
    incoterm: t(input.incoterm),
    tradeCountry: t(input.tradeCountry),
    destinationCountry: t(input.destinationCountry),
    destinationPort: t(input.destinationPort),
    exitCustoms: t(input.exitCustoms),
    departurePort: t(input.departurePort),
    transportTool: t(input.transportTool),
    billNo: t(input.billNo),
    licenseNo: t(input.licenseNo),
    currency: input.currency.toUpperCase(),
    marks: t(input.marks),
    attachedDocuments: t(input.attachedDocuments),
    remark: t(input.remark),
    amountBasis: t(input.amountBasis),
    status: input.status,
    contractNo: t(input.contractNo),
    invoiceNo: t(input.invoiceNo),
    packingNo: t(input.packingNo),
    documentDate: t(input.documentDate),
    contractDate: t(input.contractDate),
    arrivalDate: t(input.arrivalDate),
    sellerName: t(input.sellerName),
    sellerAddress: t(input.sellerAddress),
    sellerUscc: t(input.sellerUscc),
    sellerCustomsCode: t(input.sellerCustomsCode),
    sellerPhone: t(input.sellerPhone),
    agentName: t(input.agentName),
    agentNameEn: t(input.agentNameEn),
    agentAddress: t(input.agentAddress),
    agentAddressEn: t(input.agentAddressEn),
    agentUscc: t(input.agentUscc),
    agentCustomsCode: t(input.agentCustomsCode),
    agentPhone: t(input.agentPhone),
    freightCents: input.freightCents ?? null,
    insuranceCents: input.insuranceCents ?? null,
    miscCents: input.miscCents ?? null,
    packagingType: t(input.packagingType),
    otherPackaging: t(input.otherPackaging),
    paymentTerms: t(input.paymentTerms),
    transportMethod: t(input.transportMethod),
    customsContactName: t(input.customsContactName),
    customsContactPhone: t(input.customsContactPhone),
    specialRelationship: input.specialRelationship,
    priceImpact: input.priceImpact,
    royaltyPayment: input.royaltyPayment,
  }
}

/**
 * 保存单证数据（管理员，调用方校验）：单头合计由明细重算写入（勾稽），
 * 箱规完整的行 upsert 到箱规档案（客户维度），后续批次自动带入。
 */
export async function saveCustomsDeclaration(
  shipmentId: string,
  input: SaveCustomsInput,
  userId: string,
): Promise<{ id: string; warnings: string[] }> {
  const ctx = await loadContext(shipmentId)
  if (!ctx) throw new Error('发货批次不存在')
  const lines: CustomsLine[] = input.lines.map((l) => ({
    productKey: l.productKey ?? normalizeProductKey(l.itemName),
    itemName: l.itemName,
    englishName: l.englishName ?? null,
    brand: l.brand ?? null,
    declarationElements: l.declarationElements ?? null,
    spec: l.spec ?? null,
    hsCode: l.hsCode ?? null,
    quantity: l.quantity,
    unit: l.unit,
    cardsPerSet: l.cardsPerSet ?? null,
    cardTotal:
      l.cardTotal ??
      (l.cardsPerSet !== null && l.cardsPerSet !== undefined
        ? l.quantity * l.cardsPerSet
        : null),
    legalQuantity: l.legalQuantity ?? null,
    legalUnit: l.legalUnit ?? null,
    finalDestination: l.finalDestination ?? null,
    domesticSourcePlace: l.domesticSourcePlace ?? null,
    unitPrice: l.unitPrice ?? null,
    totalAmountCents: l.totalAmountCents ?? null,
    originCountry: l.originCountry ?? null,
    exemption: l.exemption ?? null,
    setsPerCarton: l.setsPerCarton ?? null,
    cartonCount: l.cartonCount ?? null,
    tailQuantity: l.tailQuantity ?? null,
    cartonGrossKg: l.cartonGrossKg ?? null,
    cartonNetKg: l.cartonNetKg ?? null,
    cartonLengthCm: l.cartonLengthCm ?? null,
    cartonWidthCm: l.cartonWidthCm ?? null,
    cartonHeightCm: l.cartonHeightCm ?? null,
    totalGrossKg: l.totalGrossKg ?? null,
    totalNetKg: l.totalNetKg ?? null,
    totalVolumeCbm: l.totalVolumeCbm ?? null,
    source: l.source ?? '手动填写',
    notes: l.notes ?? null,
  }))
  const header = normalizeHeader(input.header)
  const totals = computeTotals(lines)
  const warnings = [
    ...validateTotals(lines, totals),
    ...validateDocuments(header, lines),
  ]

  const id = await withTransaction(async (client) => {
    const cols = HEADER_COLUMNS
    const placeholders = cols.map((_, i) => `$${i + 4}`).join(',')
    const updates = cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')
    const tailStart = cols.length + 4
    const head = await client.query<{ id: string }>(
      `INSERT INTO erp.customs_declarations
         (shipment_id, order_id, status, ${cols.join(', ')},
          total_amount_cents, total_cartons, total_gross_kg, total_net_kg,
          total_volume_cbm, created_by, updated_by)
       VALUES ($1,$2,$3,${placeholders},
               $${tailStart},$${tailStart + 1},$${tailStart + 2},$${tailStart + 3},
               $${tailStart + 4},$${tailStart + 5},$${tailStart + 5})
       ON CONFLICT (shipment_id) DO UPDATE SET
         status = EXCLUDED.status, ${updates},
         total_amount_cents = EXCLUDED.total_amount_cents,
         total_cartons = EXCLUDED.total_cartons,
         total_gross_kg = EXCLUDED.total_gross_kg,
         total_net_kg = EXCLUDED.total_net_kg,
         total_volume_cbm = EXCLUDED.total_volume_cbm,
         updated_by = EXCLUDED.updated_by
       RETURNING id`,
      [
        shipmentId, ctx.order.id, header.status,
        ...headerValues(header),
        totals.totalAmountCents, totals.totalCartons,
        totals.totalGrossKg, totals.totalNetKg, totals.totalVolumeCbm,
        userId,
      ],
    )
    const declarationId = head.rows[0].id
    await client.query(
      'DELETE FROM erp.customs_declaration_lines WHERE declaration_id = $1',
      [declarationId],
    )
    for (const [i, l] of lines.entries()) {
      await client.query(
        `INSERT INTO erp.customs_declaration_lines
           (declaration_id, line_no, product_key, item_name, english_name, brand,
            declaration_elements, spec, hs_code, quantity, unit, cards_per_set, card_total,
            legal_quantity,
            legal_unit, final_destination, domestic_source_place, unit_price,
            total_amount_cents, origin_country, exemption, sets_per_carton,
            carton_count, tail_quantity, carton_gross_kg, carton_net_kg,
            carton_length_cm, carton_width_cm, carton_height_cm,
            total_gross_kg, total_net_kg, total_volume_cbm, source, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                 $19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34)`,
        [
          declarationId, i + 1, l.productKey, l.itemName, l.englishName, l.brand,
          l.declarationElements, l.spec, l.hsCode, l.quantity, l.unit,
          l.cardsPerSet, l.cardTotal,
          l.legalQuantity, l.legalUnit, l.finalDestination, l.domesticSourcePlace,
          l.unitPrice, l.totalAmountCents, l.originCountry, l.exemption,
          l.setsPerCarton, l.cartonCount, l.tailQuantity,
          l.cartonGrossKg, l.cartonNetKg, l.cartonLengthCm, l.cartonWidthCm,
          l.cartonHeightCm, l.totalGrossKg, l.totalNetKg, l.totalVolumeCbm,
          l.source, l.notes,
        ],
      )
      // 箱规档案：每箱套数已填即记入（客户维度），后续批次自动带入
      if (l.setsPerCarton && l.productKey) {
        await client.query(
          `INSERT INTO erp.packing_profiles
             (customer_id, product_key, item_name, english_name, brand, legal_unit,
              declaration_elements, hs_code, unit, sets_per_carton,
              carton_gross_kg, carton_net_kg, carton_length_cm, carton_width_cm,
              carton_height_cm, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (customer_id, product_key) WHERE customer_id IS NOT NULL
           DO UPDATE SET item_name = EXCLUDED.item_name,
             english_name = EXCLUDED.english_name, brand = EXCLUDED.brand,
             legal_unit = EXCLUDED.legal_unit,
             declaration_elements = EXCLUDED.declaration_elements,
             hs_code = EXCLUDED.hs_code, unit = EXCLUDED.unit,
             sets_per_carton = EXCLUDED.sets_per_carton,
             carton_gross_kg = EXCLUDED.carton_gross_kg,
             carton_net_kg = EXCLUDED.carton_net_kg,
             carton_length_cm = EXCLUDED.carton_length_cm,
             carton_width_cm = EXCLUDED.carton_width_cm,
             carton_height_cm = EXCLUDED.carton_height_cm`,
          [
            ctx.order.customer_id, l.productKey, l.itemName, l.englishName,
            l.brand, l.legalUnit, l.declarationElements, l.hsCode, l.unit,
            l.setsPerCarton, l.cartonGrossKg, l.cartonNetKg,
            l.cartonLengthCm, l.cartonWidthCm, l.cartonHeightCm, userId,
          ],
        )
      }
    }
    if (input.saveAsDefault) {
      await client.query(
        `INSERT INTO erp.customs_settings
           (id, domestic_shipper, domestic_shipper_code, trade_mode,
            exemption_nature, incoterm, transport_mode, origin_country,
            seller_name, seller_address, seller_uscc, seller_customs_code,
            seller_phone, agent_name, agent_name_en, agent_address,
            agent_address_en, agent_uscc, agent_customs_code, agent_phone,
            customs_contact_name, customs_contact_phone, payment_terms,
            transport_method, packaging_type, other_packaging, brand,
            domestic_source_place, marks_remark, updated_by)
         VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                 $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)
         ON CONFLICT (id) DO UPDATE SET
           domestic_shipper = EXCLUDED.domestic_shipper,
           domestic_shipper_code = EXCLUDED.domestic_shipper_code,
           trade_mode = EXCLUDED.trade_mode,
           exemption_nature = EXCLUDED.exemption_nature,
           incoterm = EXCLUDED.incoterm,
           transport_mode = EXCLUDED.transport_mode,
           origin_country = EXCLUDED.origin_country,
           seller_name = EXCLUDED.seller_name,
           seller_address = EXCLUDED.seller_address,
           seller_uscc = EXCLUDED.seller_uscc,
           seller_customs_code = EXCLUDED.seller_customs_code,
           seller_phone = EXCLUDED.seller_phone,
           agent_name = EXCLUDED.agent_name,
           agent_name_en = EXCLUDED.agent_name_en,
           agent_address = EXCLUDED.agent_address,
           agent_address_en = EXCLUDED.agent_address_en,
           agent_uscc = EXCLUDED.agent_uscc,
           agent_customs_code = EXCLUDED.agent_customs_code,
           agent_phone = EXCLUDED.agent_phone,
           customs_contact_name = EXCLUDED.customs_contact_name,
           customs_contact_phone = EXCLUDED.customs_contact_phone,
           payment_terms = EXCLUDED.payment_terms,
           transport_method = EXCLUDED.transport_method,
           packaging_type = EXCLUDED.packaging_type,
           other_packaging = EXCLUDED.other_packaging,
           brand = EXCLUDED.brand,
           domestic_source_place = EXCLUDED.domestic_source_place,
           marks_remark = EXCLUDED.marks_remark,
           updated_by = EXCLUDED.updated_by`,
        [
          header.agentName, header.agentUscc, header.tradeMode,
          header.exemptionNature, header.incoterm, header.transportMode,
          lines[0]?.originCountry ?? null,
          header.sellerName, header.sellerAddress, header.sellerUscc,
          header.sellerCustomsCode, header.sellerPhone,
          header.agentName, header.agentNameEn, header.agentAddress,
          header.agentAddressEn, header.agentUscc, header.agentCustomsCode,
          header.agentPhone, header.customsContactName,
          header.customsContactPhone, header.paymentTerms,
          header.transportMethod, header.packagingType, header.otherPackaging,
          lines[0]?.brand ?? null, lines[0]?.domesticSourcePlace ?? null,
          header.marks, userId,
        ],
      )
    }
    return declarationId
  })
  return { id, warnings }
}
