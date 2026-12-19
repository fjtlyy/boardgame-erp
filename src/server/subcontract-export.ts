import 'server-only'

import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx'

import type { ComponentsBom } from '@/config/accessoryConfig'
import type { ComponentItem } from '@/config/accessory-types'
import {
  EXPORT_SUPPLY_CONTRACT_BRAND,
  EXPORT_SUPPLY_CONTRACT_CLAUSES,
  EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_CONTACT,
  EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
  EXPORT_SUPPLY_CONTRACT_INTRO,
  EXPORT_SUPPLY_CONTRACT_TITLE,
} from '@/lib/export-supply-contract-boilerplate'
import {
  accessorySpecFirstImageUrl,
  subcontractAccessorySpecPlainText,
} from '@/lib/accessory-spec-summary'
import { resolveComponentKind } from '@/lib/component-kind'
import {
  fitImageInBox,
  inspectDocxImage,
  isWebpImage,
  SUBCONTRACT_DOCX_IMAGE_MAX_BYTES,
  type DocxImageType,
} from '@/lib/docx-image'
import { query } from '@/lib/db'
import { requireUser } from '@/server/auth'

export type SubContractPrintImage = {
  data: Buffer
  type: DocxImageType
  /** 原图素尺寸，嵌入时等比放入统一展示框 */
  widthPx: number
  heightPx: number
  alt: string
  sourceLabel: string
}

export type SubContractImageCandidate = {
  componentId: string
  kindCode: string
  alias: string
  fileId: string | null
  url: string | null
  fileName: string | null
  sizeBytes: number | null
}

export type SubContractPrintLine = {
  componentId: string
  alias: string
  type: string
  sku: string | null
  perSetQty: number
  allocatedPieces: number
  allocatedSets: number
  /** 商品名（BOM productName，否则用配件别名） */
  productLabel: string
  /** 产品名称、规格 — 纯文本 */
  specText: string
  imageUrl: string | null
  /** Word 合同嵌入的真实图片字节（统一展示框等比缩放） */
  image: SubContractPrintImage | null
  /** 无图/格式不支持/过大/外部链接时的明确占位说明 */
  imageNote: string | null
  imageCandidates: SubContractImageCandidate[]
  unitPriceIncTax: number | null
  lineTotalIncTax: number | null
}

export type SubContractPartyBlock = {
  name: string
  code: string
  address: string
  contactPerson: string
  phone: string
  fax: string
}

export type SubContractPrintModel = {
  id: string
  orderId: string
  code: string
  status: string
  currency: string
  amount: number | null
  expectedDelivery: string | null
  notes: string | null
  signedAt: string
  supplierName: string
  supplierCode: string
  orderCode: string
  orderTitle: string
  customerName: string
  customerCode: string
  demandSide: SubContractPartyBlock
  supplySide: SubContractPartyBlock
  lines: SubContractPrintLine[]
}

function formatJsonAddress(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return ''
  const parts: string[] = []
  for (const v of Object.values(obj as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) parts.push(v.trim())
  }
  return parts.join(' ')
}

function formatCnContractDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** 按各分配行的套数比例分摊含税总额，修正末行舍入误差 */
function distributeAmountBySets(amount: number, setsPerLine: number[]): number[] {
  const total = setsPerLine.reduce((a, b) => a + b, 0)
  if (setsPerLine.length === 0) return []
  if (total <= 0) return setsPerLine.map(() => 0)
  const rounded = setsPerLine.map((s) => Math.round(((amount * s) / total) * 100) / 100)
  const sum = rounded.reduce((a, b) => a + b, 0)
  const diff = Math.round((amount - sum) * 100) / 100
  rounded[rounded.length - 1] = Math.round((rounded[rounded.length - 1] + diff) * 100) / 100
  return rounded
}

function findBomItem(components: ComponentsBom, componentId: string): ComponentItem | undefined {
  return components.items.find((x) => x.id === componentId)
}

function productGroupKey(it: ComponentItem): string | null {
  const g = it.productGroup?.trim()
  return g || null
}

function countComponentsInProductGroup(bom: ComponentsBom, group: string): number {
  return bom.items.filter((x) => productGroupKey(x) === group).length
}

function bomItemsInProductGroup(bom: ComponentsBom, group: string): ComponentItem[] {
  return bom.items.filter((x) => productGroupKey(x) === group)
}

/** 子合同是否包含该商品组 BOM 中的全部配件（此时产品名称只写商品名，规格写整套） */
function isFullProductGroupAllocated(bom: ComponentsBom, group: string, subComponentIds: Set<string>): boolean {
  const groupItems = bomItemsInProductGroup(bom, group)
  if (groupItems.length <= 1) return false
  return groupItems.every((x) => subComponentIds.has(x.id))
}

export type SubContractOrderFileImageMeta = {
  id: string
  componentId: string
  fileName: string | null
  mimeType: string | null
  sizeBytes: number | null
  category: string | null
}

const IMAGE_KIND_PRIORITY: Record<string, number> = { box: 0, card: 1, manual: 2 }

function componentKindCode(it: ComponentItem): string {
  return resolveComponentKind({
    type: it.type,
    kindCode: (it as { kindCode?: string | null }).kindCode ?? null,
    alias: it.alias ?? null,
    values: (it.values ?? {}) as Record<string, unknown>,
  }).kindCode
}

/**
 * 产品行选图：同游戏内盒子优先，其次卡牌、说明书，再其他部件；
 * 每部件先订单文件当前版图片（样图>图稿>其他，查询已排序），
 * 再扩展属性图片。只在本游戏部件内选，绝不串其他游戏。
 */
function resolveImageCandidates(
  bom: ComponentsBom,
  it: ComponentItem,
  subComponentIds: Set<string>,
  fileImagesByComponentId: ReadonlyMap<string, SubContractOrderFileImageMeta[]>,
): SubContractImageCandidate[] {
  const group = productGroupKey(it)
  // 整套外发时在本游戏全部部件内按盒子>卡牌>说明书选图；
  // 部分拆分时只用本行部件的图，不借同游戏未外发部件冒充本行产品图
  const scope =
    group && isFullProductGroupAllocated(bom, group, subComponentIds)
      ? bomItemsInProductGroup(bom, group)
      : [it]
  const ordered = scope
    .map((item, index) => ({ item, index, kindCode: componentKindCode(item) }))
    .sort((a, b) => {
      const pa = IMAGE_KIND_PRIORITY[a.kindCode] ?? 3
      const pb = IMAGE_KIND_PRIORITY[b.kindCode] ?? 3
      if (pa !== pb) return pa - pb
      const allocA = subComponentIds.has(a.item.id) ? 0 : 1
      const allocB = subComponentIds.has(b.item.id) ? 0 : 1
      if (allocA !== allocB) return allocA - allocB
      return a.index - b.index
    })
  const out: SubContractImageCandidate[] = []
  for (const { item, kindCode } of ordered) {
    const vals = (item.values ?? {}) as Record<string, unknown>
    const alias =
      item.alias ?? (typeof vals.alias === 'string' && vals.alias.trim() ? vals.alias : kindCode)
    for (const f of fileImagesByComponentId.get(item.id) ?? []) {
      out.push({
        componentId: item.id,
        kindCode,
        alias,
        fileId: f.id,
        url: `/api/order-files/${f.id}/download`,
        fileName: f.fileName,
        sizeBytes: f.sizeBytes,
      })
    }
    const extUrl = accessorySpecFirstImageUrl(vals)
    if (extUrl) {
      out.push({
        componentId: item.id,
        kindCode,
        alias,
        fileId: null,
        url: extUrl,
        fileName: null,
        sizeBytes: null,
      })
    }
  }
  return out
}

function buildFullProductSpecBlock(bom: ComponentsBom, group: string): string {
  const groupItems = bomItemsInProductGroup(bom, group)
  const parts: string[] = []
  for (let i = 0; i < groupItems.length; i++) {
    const it = groupItems[i]
    const vals = (it.values ?? {}) as Record<string, unknown>
    const alias =
      it.alias ??
      (typeof vals.alias === 'string' && vals.alias.trim() ? vals.alias : `配件${i + 1}`)
    const spec = subcontractAccessorySpecPlainText(it.type, vals)
    parts.push(`${alias}：${spec}`)
  }
  return parts.join('\n').trim() || '—'
}

/** 商品组内「产品-配件」连接符（与展示用商品名中的连字符一致） */
const PRODUCT_ACCESSORY_JOINER = '-'

function buildProductLabelAndSpec(
  bom: ComponentsBom,
  it: ComponentItem,
  subComponentIds: Set<string>,
  fileImagesByComponentId: ReadonlyMap<string, SubContractOrderFileImageMeta[]>,
): {
  alias: string
  productLabel: string
  specText: string
  imageUrl: string | null
  imageCandidates: SubContractImageCandidate[]
} {
  const vals = (it.values ?? {}) as Record<string, unknown>
  const alias =
    it.alias ??
    (typeof vals.alias === 'string' && vals.alias.trim() ? vals.alias : '（未命名）')
  const productName =
    typeof it.productName === 'string' && it.productName.trim() ? it.productName.trim() : null
  const group = productGroupKey(it)
  const nInGroup = group ? countComponentsInProductGroup(bom, group) : 1
  const pn = productName ?? '未命名商品'
  const fullGroupInSub = group ? isFullProductGroupAllocated(bom, group, subComponentIds) : false

  let productLabel: string
  if (!group) {
    productLabel = alias
  } else if (nInGroup === 1) {
    productLabel = pn
  } else if (fullGroupInSub) {
    // 例：产品名称「大世界」— 规格列展示该商品下全部配件精简说明
    productLabel = pn
  } else {
    // 例：产品名称「大世界-基础卡牌盒」— 规格列仅本配件
    productLabel = `${pn}${PRODUCT_ACCESSORY_JOINER}${alias}`
  }

  let specText: string
  if (!group) {
    specText = `${alias}：${subcontractAccessorySpecPlainText(it.type, vals)}`
  } else if (nInGroup === 1) {
    specText = `${alias}：${subcontractAccessorySpecPlainText(it.type, vals)}`
  } else if (fullGroupInSub) {
    specText = buildFullProductSpecBlock(bom, group)
  } else {
    specText = `${alias}：${subcontractAccessorySpecPlainText(it.type, vals)}`
  }

  const imageCandidates = resolveImageCandidates(bom, it, subComponentIds, fileImagesByComponentId)
  const imageUrl = imageCandidates[0]?.url ?? null

  return {
    alias,
    productLabel,
    specText,
    imageUrl,
    imageCandidates,
  }
}

function resolveComponentMeta(
  components: ComponentsBom,
  componentId: string,
  subComponentIds: Set<string>,
  fileImagesByComponentId: ReadonlyMap<string, SubContractOrderFileImageMeta[]>,
): {
  alias: string
  type: string
  sku: string | null
  perSetQty: number
  productLabel: string
  specText: string
  imageUrl: string | null
  imageCandidates: SubContractImageCandidate[]
} {
  const it = findBomItem(components, componentId)
  if (!it) {
    return {
      alias: componentId.slice(0, 8),
      type: '—',
      sku: null,
      perSetQty: 1,
      productLabel: componentId.slice(0, 8),
      specText: '—',
      imageUrl: null,
      imageCandidates: [],
    }
  }
  const vals = (it.values ?? {}) as Record<string, unknown>
  const per =
    typeof vals.quantity === 'number'
      ? vals.quantity
      : typeof it.quantity === 'number'
        ? it.quantity
        : 1
  const sku = typeof vals.sku === 'string' && vals.sku.trim() ? vals.sku.trim() : null
  const { alias, productLabel, specText, imageUrl, imageCandidates } = buildProductLabelAndSpec(
    components,
    it,
    subComponentIds,
    fileImagesByComponentId,
  )
  return {
    alias,
    type: it.type,
    sku,
    perSetQty: Number.isFinite(per) && per > 0 ? per : 1,
    productLabel,
    specText,
    imageUrl,
    imageCandidates,
  }
}

/**
 * 子合同若包含某商品组全部配件，buildProductLabelAndSpec 会对每一行输出相同的
 * productLabel + 整套 specText，Word/打印/PDF 里会像「每条重复 N 次」。
 * 导出时合并为每个商品组一行。
 */
function collapseFullProductGroupPrintLines(
  bom: ComponentsBom,
  lines: SubContractPrintLine[],
  subComponentIds: Set<string>,
): SubContractPrintLine[] {
  const emittedGroups = new Set<string>()
  const out: SubContractPrintLine[] = []

  for (const ln of lines) {
    const it = findBomItem(bom, ln.componentId)
    const group = it ? productGroupKey(it) : null

    if (group && isFullProductGroupAllocated(bom, group, subComponentIds)) {
      if (emittedGroups.has(group)) continue
      emittedGroups.add(group)

      const groupLines = lines.filter((l) => {
        const gi = findBomItem(bom, l.componentId)
        return gi && productGroupKey(gi) === group
      })
      const first = groupLines[0]
      const allocatedSets = Math.max(...groupLines.map((l) => l.allocatedSets))
      const hasAnyTotal = groupLines.some((l) => l.lineTotalIncTax != null)
      const lineTotalIncTax = hasAnyTotal
        ? Math.round(groupLines.reduce((s, l) => s + (l.lineTotalIncTax ?? 0), 0) * 100) / 100
        : null
      const unitPriceIncTax =
        lineTotalIncTax != null && allocatedSets > 0
          ? Math.round((lineTotalIncTax / allocatedSets) * 100) / 100
          : null

      out.push({
        ...first,
        allocatedSets,
        unitPriceIncTax,
        lineTotalIncTax,
      })
    } else {
      out.push(ln)
    }
  }

  return out
}

async function loadOrderFileImageBytes(orderId: string, fileId: string): Promise<Buffer | null> {
  try {
    const res = await query<{ content: Buffer | null }>(
      `SELECT COALESCE(f.content, src.content) AS content
       FROM erp.order_files f
       LEFT JOIN erp.order_files src ON src.id = f.source_file_id
       WHERE f.id = $1 AND f.order_id = $2 AND f.deleted_at IS NULL`,
      [fileId, orderId],
    )
    const content = res.rows[0]?.content
    return content ? Buffer.from(content) : null
  } catch {
    return null
  }
}

function parseInternalOrderFileId(url: string): string | null {
  const m = url.match(/^\/api\/order-files\/([^/]+)\/download(?:\?.*)?$/)
  return m ? decodeURIComponent(m[1]) : null
}

function parseDataUrlImage(url: string): Buffer | null {
  const m = url.match(/^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i)
  if (!m) return null
  try {
    return Buffer.from(m[1].replace(/\s/g, ''), 'base64')
  } catch {
    return null
  }
}

/**
 * 为每行解析真实图片字节：订单文件当前版优先，扩展内链/data URL 次之；
 * 外部 http(s) 链接不由服务端抓取（防 SSRF），明确占位请上传订单文件。
 * 格式不支持/过大时尝试下一候选，全失败保留最具体的原因说明。
 */
async function resolveLineImages(
  orderId: string,
  lines: SubContractPrintLine[],
): Promise<SubContractPrintLine[]> {
  for (const ln of lines) {
    let note: string | null = null
    for (const cand of ln.imageCandidates) {
      let data: Buffer | null = null
      if (cand.fileId) {
        if (cand.sizeBytes !== null && cand.sizeBytes > SUBCONTRACT_DOCX_IMAGE_MAX_BYTES) {
          note = '图片超过10MB，未嵌入'
          continue
        }
        data = await loadOrderFileImageBytes(orderId, cand.fileId)
        if (!data) {
          note = '图片文件读取失败'
          continue
        }
      } else if (cand.url) {
        const internalId = parseInternalOrderFileId(cand.url)
        if (internalId) {
          data = await loadOrderFileImageBytes(orderId, internalId)
          if (!data) {
            note = '图片文件读取失败'
            continue
          }
        } else if (cand.url.startsWith('data:')) {
          data = parseDataUrlImage(cand.url)
          if (!data) {
            note = '图片数据无法解析'
            continue
          }
        } else {
          note = '图片为外部链接，请上传订单文件后嵌入'
          continue
        }
      }
      if (!data || data.length === 0) continue
      if (data.length > SUBCONTRACT_DOCX_IMAGE_MAX_BYTES) {
        note = '图片超过10MB，未嵌入'
        continue
      }
      const info = inspectDocxImage(data)
      if (!info) {
        note = isWebpImage(data) ? 'WebP图片暂不支持嵌入，请转PNG/JPG' : '图片格式不支持嵌入'
        continue
      }
      ln.image = {
        data,
        type: info.type,
        widthPx: info.widthPx,
        heightPx: info.heightPx,
        alt: `${ln.productLabel} ${cand.alias}`,
        sourceLabel: cand.fileName ?? cand.alias,
      }
      ln.imageUrl = cand.url ?? ln.imageUrl
      ln.imageNote = null
      break
    }
    if (!ln.image) ln.imageNote = note ?? '无图片'
  }
  return lines
}

export async function getSubContractPrintModel(id: string): Promise<SubContractPrintModel | null> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const head = await query<{
    order_id: string
    sc_id: string
    sc_code: string
    sc_status: string
    sc_currency: string
    sc_amount: string | null
    sc_expected_delivery: string | null
    sc_notes: string | null
    sc_created_at: string
    sup_name: string
    sup_code: string
    sup_contact: string | null
    sup_phone: string | null
    sup_address: Record<string, unknown>
    order_code: string
    order_title: string
    cust_name: string
    cust_code: string
    cust_contact: string | null
    cust_phone: string | null
    cust_billing: Record<string, unknown>
    components: ComponentsBom
  }>(
    `SELECT o.id AS order_id,
            sc.id AS sc_id, sc.code AS sc_code, sc.status::text AS sc_status,
            sc.currency AS sc_currency, sc.amount::text AS sc_amount,
            sc.expected_delivery::text AS sc_expected_delivery, sc.notes AS sc_notes,
            sc.created_at::text AS sc_created_at,
            sup.name AS sup_name, sup.code::text AS sup_code,
            sup.contact_person AS sup_contact, sup.phone AS sup_phone,
            sup.address AS sup_address,
            o.code AS order_code, o.title AS order_title,
            c.name AS cust_name, c.code::text AS cust_code,
            c.contact_person AS cust_contact, c.phone AS cust_phone,
            c.billing_address AS cust_billing,
            o.components AS components
     FROM erp.sub_contracts sc
     JOIN erp.orders o ON o.id = sc.order_id
     JOIN erp.customers c ON c.id = o.customer_id
     JOIN erp.suppliers sup ON sup.id = sc.supplier_id
     WHERE sc.id = $1`,
    [id],
  )
  if (!head.rows.length) return null
  const row = head.rows[0]

  const items = await query<{
    component_id: string
    allocated_quantity: number
    unit_price_inc_tax: string | null
  }>(
    `SELECT component_id, allocated_quantity, unit_price_inc_tax::text
     FROM erp.sub_contract_items WHERE sub_contract_id = $1 ORDER BY created_at`,
    [id],
  )

  const fileImagesByComponentId = new Map<string, SubContractOrderFileImageMeta[]>()
  try {
    const fileRes = await query<{
      id: string
      component_id: string
      file_name: string | null
      mime_type: string | null
      size_bytes: string | number | null
      category: string | null
    }>(
      `SELECT id, component_id, file_name, mime_type, size_bytes, category
       FROM erp.order_files
       WHERE order_id = $1
         AND is_current = true
         AND deleted_at IS NULL
         AND component_id IS NOT NULL
         AND mime_type LIKE 'image/%'
       ORDER BY (CASE category WHEN 'sample_photo' THEN 0 WHEN 'artwork' THEN 1 ELSE 2 END), created_at DESC`,
      [row.order_id],
    )
    for (const f of fileRes.rows) {
      const list = fileImagesByComponentId.get(f.component_id) ?? []
      list.push({
        id: f.id,
        componentId: f.component_id,
        fileName: f.file_name ?? null,
        mimeType: f.mime_type ?? null,
        sizeBytes: f.size_bytes === null || f.size_bytes === undefined ? null : Number(f.size_bytes),
        category: f.category ?? null,
      })
      fileImagesByComponentId.set(f.component_id, list)
    }
  } catch {
    // 兼容未跑 0040 component_id 迁移的环境
  }

  const bom = row.components as ComponentsBom
  const subComponentIds = new Set(items.rows.map((r) => r.component_id))
  const rawLines = items.rows.map((r) => {
    const meta = resolveComponentMeta(
      bom,
      r.component_id,
      subComponentIds,
      fileImagesByComponentId,
    )
    const per = meta.perSetQty > 0 ? meta.perSetQty : 1
    const sets = Math.floor(r.allocated_quantity / per)
    const storedUnit =
      r.unit_price_inc_tax === null || r.unit_price_inc_tax === ''
        ? null
        : Number(r.unit_price_inc_tax)
    return {
      componentId: r.component_id,
      alias: meta.alias,
      type: meta.type,
      sku: meta.sku,
      perSetQty: per,
      allocatedPieces: r.allocated_quantity,
      allocatedSets: sets,
      productLabel: meta.productLabel,
      specText: meta.specText,
      imageUrl: meta.imageUrl,
      image: null,
      imageNote: null,
      imageCandidates: meta.imageCandidates,
      storedUnitPrice: storedUnit !== null && Number.isFinite(storedUnit) ? storedUnit : null,
    }
  })

  const amount = row.sc_amount === null ? null : Number(row.sc_amount)

  const manualLineTotals = rawLines.map((ln) => {
    if (ln.storedUnitPrice != null && ln.allocatedSets > 0) {
      return Math.round(ln.storedUnitPrice * ln.allocatedSets * 100) / 100
    }
    return null
  })
  const manualSum: number = manualLineTotals.reduce<number>((sum, v) => sum + (v ?? 0), 0)

  const lineTotals: (number | null)[] = rawLines.map(() => null)
  for (let i = 0; i < rawLines.length; i++) {
    const m = manualLineTotals[i]
    if (m !== null) lineTotals[i] = m
  }

  if (amount !== null) {
    const rest = Math.round((amount - manualSum) * 100) / 100
    const idxNeed = rawLines
      .map((ln, i) => (manualLineTotals[i] === null && ln.allocatedSets > 0 ? i : -1))
      .filter((i) => i >= 0)
    if (rest > 0 && idxNeed.length > 0) {
      const subSets = idxNeed.map((i) => rawLines[i].allocatedSets)
      const dist = distributeAmountBySets(rest, subSets)
      for (let j = 0; j < idxNeed.length; j++) {
        lineTotals[idxNeed[j]] = dist[j]
      }
    }
  } else {
    for (let i = 0; i < rawLines.length; i++) {
      const m = manualLineTotals[i]
      if (lineTotals[i] === null && m !== null) {
        lineTotals[i] = m
      }
    }
  }

  const lines: SubContractPrintLine[] = rawLines.map((ln, i) => {
    const lineTotalIncTax = lineTotals[i] ?? null
    let unitPriceIncTax: number | null = null
    if (ln.storedUnitPrice != null) {
      unitPriceIncTax = ln.storedUnitPrice
    } else if (lineTotalIncTax !== null && ln.allocatedSets > 0) {
      unitPriceIncTax = Math.round((lineTotalIncTax / ln.allocatedSets) * 100) / 100
    }
    // storedUnitPrice 仅用于排除字段，不参与下游展开
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- omit from spread
    const { storedUnitPrice, ...rest } = ln
    return {
      ...rest,
      unitPriceIncTax,
      lineTotalIncTax,
    }
  })

  const demandSide: SubContractPartyBlock = {
    name: EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_NAME,
    code: '',
    address: '',
    contactPerson: EXPORT_SUPPLY_CONTRACT_DEMAND_SIDE_CONTACT,
    phone: '',
    fax: '',
  }
  const supplySide: SubContractPartyBlock = {
    name: row.sup_name,
    code: row.sup_code,
    address: formatJsonAddress(row.sup_address),
    contactPerson: row.sup_contact?.trim() ?? '',
    phone: row.sup_phone?.trim() ?? '',
    fax: '',
  }

  return {
    id: row.sc_id,
    orderId: row.order_id,
    code: row.sc_code,
    status: row.sc_status,
    currency: row.sc_currency,
    amount,
    expectedDelivery: row.sc_expected_delivery,
    notes: row.sc_notes,
    signedAt: formatCnContractDate(row.sc_created_at),
    supplierName: row.sup_name,
    supplierCode: row.sup_code,
    orderCode: row.order_code,
    orderTitle: row.order_title,
    customerName: row.cust_name,
    customerCode: row.cust_code,
    demandSide,
    supplySide,
    lines: await resolveLineImages(
      row.order_id,
      collapseFullProductGroupPrintLines(bom, lines, subComponentIds),
    ),
  }
}

export function formatContractMoney(currency: string, value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—'
  const s = value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (currency === 'CNY') return `￥ ${s}`
  return `${currency} ${s}`
}

function cellPara(
  text: string,
  bold = false,
  opts?: { widthPct?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType] },
) {
  const lines = (text === '' ? '\u00a0' : text).split('\n')
  return new TableCell({
    width: opts?.widthPct ? { size: opts.widthPct, type: WidthType.PERCENTAGE } : undefined,
    verticalAlign: VerticalAlign.CENTER,
    children: lines.map(
      (line) =>
        new Paragraph({
          alignment: opts?.align,
          children: [new TextRun({ text: line === '' ? '\u00a0' : line, bold })],
        }),
    ),
  })
}

/** 图片列：真实图片等比放入统一 24×24mm 展示框居中；无图明确占位 */
function imageCell(ln: SubContractPrintLine) {
  if (!ln.image) {
    return cellPara(ln.imageNote ?? '无图片', false, {
      widthPct: 16,
      align: AlignmentType.CENTER,
    })
  }
  const size = fitImageInBox(ln.image.widthPx, ln.image.heightPx)
  return new TableCell({
    width: { size: 16, type: WidthType.PERCENTAGE },
    verticalAlign: VerticalAlign.CENTER,
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new ImageRun({
            type: ln.image.type,
            data: ln.image.data,
            transformation: size,
            altText: { title: ln.image.alt, description: ln.image.alt, name: ln.image.alt },
          }),
        ],
      }),
    ],
  })
}

function partyCellChildren(label: string, p: SubContractPartyBlock, signedAt: string) {
  return [
    new Paragraph({
      children: [
        new TextRun({ text: `${label}：`, bold: true }),
        new TextRun(`${p.name}（${p.code}）`),
      ],
    }),
    new Paragraph({ text: `地址：${p.address || '________________'}` }),
    new Paragraph({ text: `联系人：${p.contactPerson || '________________'}` }),
    new Paragraph({ text: `电话：${p.phone || '________________'}` }),
    new Paragraph({ text: `传真：${p.fax || '________________'}` }),
    new Paragraph({ text: '签字盖章：________________' }),
    new Paragraph({ text: `日期：${signedAt}` }),
  ]
}

let cachedLogoBuffer: Buffer | null | undefined

function loadHaochiLogoBuffer(): Buffer | null {
  if (cachedLogoBuffer !== undefined) return cachedLogoBuffer
  try {
    const logoPath = path.join(process.cwd(), 'public', EXPORT_SUPPLY_CONTRACT_BRAND.logoFileName)
    cachedLogoBuffer = readFileSync(logoPath)
  } catch {
    cachedLogoBuffer = null
  }
  return cachedLogoBuffer
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'auto' } as const

const NO_TABLE_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
} as const

function buildSubContractDocxHeader(model: SubContractPrintModel): Header {
  const logoBuffer = loadHaochiLogoBuffer()
  const headerBottomBorder = {
    top: NO_BORDER,
    left: NO_BORDER,
    right: NO_BORDER,
    bottom: {
      style: BorderStyle.SINGLE,
      size: 12,
      color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryHex,
    },
  } as const
  const cellMargins = { top: 0, bottom: 100, left: 0, right: 0 } as const

  const nameCell = new TableCell({
    width: { size: logoBuffer ? 54 : 62, type: WidthType.PERCENTAGE },
    verticalAlign: VerticalAlign.CENTER,
    borders: headerBottomBorder,
    margins: cellMargins,
    children: [
      new Paragraph({
        spacing: { after: 30 },
        children: [
          new TextRun({
            text: EXPORT_SUPPLY_CONTRACT_BRAND.nameCn,
            bold: true,
            size: 22,
            color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryHex,
          }),
        ],
      }),
      new Paragraph({
        children: [
          new TextRun({
            text: EXPORT_SUPPLY_CONTRACT_BRAND.nameEn,
            size: 15,
            color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
          }),
        ],
      }),
    ],
  })

  const metaCell = new TableCell({
    width: { size: logoBuffer ? 36 : 38, type: WidthType.PERCENTAGE },
    verticalAlign: VerticalAlign.CENTER,
    borders: headerBottomBorder,
    margins: cellMargins,
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { after: 20 },
        children: [
          new TextRun({
            text: EXPORT_SUPPLY_CONTRACT_BRAND.docTypeEn,
            bold: true,
            size: 15,
            color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryHex,
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { after: 20 },
        children: [
          new TextRun({
            text: `合同编号：${model.code}`,
            size: 16,
            color: '334155',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        children: [
          new TextRun({
            text: `关联订单：${model.orderCode}`,
            size: 15,
            color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
          }),
        ],
      }),
    ],
  })

  const cells: TableCell[] = []
  if (logoBuffer) {
    cells.push(
      new TableCell({
        width: { size: 10, type: WidthType.PERCENTAGE },
        verticalAlign: VerticalAlign.CENTER,
        borders: headerBottomBorder,
        margins: cellMargins,
        children: [
          new Paragraph({
            children: [
              new ImageRun({
                type: 'png',
                data: logoBuffer,
                transformation: { width: 40, height: 40 },
              }),
            ],
          }),
        ],
      }),
    )
  }
  cells.push(nameCell, metaCell)

  return new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: NO_TABLE_BORDERS,
        rows: [new TableRow({ children: cells })],
      }),
    ],
  })
}

function buildSubContractDocxFooter(): Footer {
  const footerTopBorder = {
    top: {
      style: BorderStyle.SINGLE,
      size: 6,
      color: EXPORT_SUPPLY_CONTRACT_BRAND.borderHex,
    },
    bottom: NO_BORDER,
    left: NO_BORDER,
    right: NO_BORDER,
  } as const
  const cellMargins = { top: 80, bottom: 0, left: 0, right: 0 } as const

  return new Footer({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: NO_TABLE_BORDERS,
        rows: [
          new TableRow({
            children: [
              new TableCell({
                width: { size: 78, type: WidthType.PERCENTAGE },
                verticalAlign: VerticalAlign.CENTER,
                borders: footerTopBorder,
                margins: cellMargins,
                children: [
                  new Paragraph({
                    spacing: { after: 20 },
                    children: [
                      new TextRun({
                        text: `官网：${EXPORT_SUPPLY_CONTRACT_BRAND.web}  |  邮箱：${EXPORT_SUPPLY_CONTRACT_BRAND.email}  |  电话：${EXPORT_SUPPLY_CONTRACT_BRAND.phone}`,
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
                      }),
                    ],
                  }),
                  new Paragraph({
                    children: [
                      new TextRun({
                        text: `${EXPORT_SUPPLY_CONTRACT_BRAND.footerNotice} · ${EXPORT_SUPPLY_CONTRACT_BRAND.nameCn}`,
                        size: 14,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.subtleHex,
                      }),
                    ],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 22, type: WidthType.PERCENTAGE },
                verticalAlign: VerticalAlign.CENTER,
                borders: footerTopBorder,
                margins: cellMargins,
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [
                      new TextRun({
                        text: '第 ',
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
                      }),
                      new TextRun({
                        children: [PageNumber.CURRENT],
                        bold: true,
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryHex,
                      }),
                      new TextRun({
                        text: ' 页 / 共 ',
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
                      }),
                      new TextRun({
                        children: [PageNumber.TOTAL_PAGES],
                        bold: true,
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.primaryHex,
                      }),
                      new TextRun({
                        text: ' 页',
                        size: 15,
                        color: EXPORT_SUPPLY_CONTRACT_BRAND.mutedHex,
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  })
}

export async function buildSubContractDocxBuffer(model: SubContractPrintModel): Promise<Buffer> {
  const totalLine =
    model.amount !== null
      ? formatContractMoney(model.currency, model.amount)
      : model.lines.reduce((s, ln) => s + (ln.lineTotalIncTax ?? 0), 0) > 0
        ? formatContractMoney(
            model.currency,
            model.lines.reduce((s, ln) => s + (ln.lineTotalIncTax ?? 0), 0),
          )
        : '—'

  const colWidthsPct = [24, 16, 12, 9, 7, 14, 18]
  const headerRow = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: ['产品名称、规格', '图片', '产品名称', '数量', '单位', '单价（含税）', '总金额'].map(
      (t, i) =>
        cellPara(t, true, {
          widthPct: colWidthsPct[i],
          align: i === 1 ? AlignmentType.CENTER : undefined,
        }),
    ),
  })

  const dataRows = model.lines.map(
    (ln) =>
      new TableRow({
        cantSplit: true,
        children: [
          cellPara(ln.specText, false, { widthPct: colWidthsPct[0] }),
          imageCell(ln),
          cellPara(ln.productLabel, false, { widthPct: colWidthsPct[2] }),
          cellPara(String(ln.allocatedSets), false, { widthPct: colWidthsPct[3] }),
          cellPara('套', false, { widthPct: colWidthsPct[4] }),
          cellPara(formatContractMoney(model.currency, ln.unitPriceIncTax), false, {
            widthPct: colWidthsPct[5],
          }),
          cellPara(formatContractMoney(model.currency, ln.lineTotalIncTax), false, {
            widthPct: colWidthsPct[6],
          }),
        ],
      }),
  )

  const totalRow = new TableRow({
    cantSplit: true,
    children: [
      cellPara('合计', true, { widthPct: colWidthsPct[0] }),
      cellPara('\u00a0', false, { widthPct: colWidthsPct[1] }),
      cellPara('\u00a0', false, { widthPct: colWidthsPct[2] }),
      cellPara('\u00a0', false, { widthPct: colWidthsPct[3] }),
      cellPara('\u00a0', false, { widthPct: colWidthsPct[4] }),
      cellPara('\u00a0', false, { widthPct: colWidthsPct[5] }),
      cellPara(totalLine, true, { widthPct: colWidthsPct[6] }),
    ],
  })

  const doc = new Document({
    sections: [
      {
        headers: {
          default: buildSubContractDocxHeader(model),
        },
        footers: {
          default: buildSubContractDocxFooter(),
        },
        properties: {
          page: {
            margin: {
              top: 1500,
              bottom: 1300,
              left: 1134,
              right: 1134,
              header: 500,
              footer: 500,
            },
          },
        },
        children: [
          new Paragraph({
            text: EXPORT_SUPPLY_CONTRACT_TITLE,
            heading: HeadingLevel.TITLE,
            alignment: AlignmentType.CENTER,
          }),
          new Paragraph({ text: '' }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  new TableCell({
                    children: [
                      new Paragraph({
                        children: [
                          new TextRun({ text: '需方：', bold: true }),
                          new TextRun(model.demandSide.name),
                        ],
                      }),
                      new Paragraph({
                        children: [
                          new TextRun({ text: '供方：', bold: true }),
                          new TextRun(model.supplySide.name),
                        ],
                      }),
                    ],
                  }),
                  new TableCell({
                    children: [
                      new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        children: [
                          new TextRun({ text: '合同编号：', bold: true }),
                          new TextRun(model.code),
                        ],
                      }),
                      new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        children: [
                          new TextRun({ text: '签订时间：', bold: true }),
                          new TextRun(model.signedAt),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
          new Paragraph({ text: '' }),
          new Paragraph({ text: EXPORT_SUPPLY_CONTRACT_INTRO, alignment: AlignmentType.LEFT }),
          new Paragraph({ text: '' }),
          new Paragraph({ children: [new TextRun({ text: '一、产品明细', bold: true })] }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            // A4 内容宽约 9638 twips，按百分比给固定列宽，图片列 16% 容纳 24mm 框
            columnWidths: colWidthsPct.map((pct) => Math.round((9638 * pct) / 100)),
            rows: [headerRow, ...dataRows, totalRow],
          }),
          new Paragraph({ text: '' }),
          ...EXPORT_SUPPLY_CONTRACT_CLAUSES.map((c) => new Paragraph({ text: c })),
          new Paragraph({ text: '' }),
          ...(model.notes?.trim()
            ? [
                new Paragraph({
                  children: [new TextRun({ text: '补充备注：', bold: true }), new TextRun(model.notes)],
                }),
              ]
            : []),
          new Paragraph({
            children: [
              new TextRun({ text: '关联主订单：', bold: true }),
              new TextRun(`${model.orderCode} ${model.orderTitle} · 状态 ${model.status}`),
            ],
          }),
          ...(model.expectedDelivery
            ? [
                new Paragraph({
                  children: [
                    new TextRun({ text: '预计交付：', bold: true }),
                    new TextRun(model.expectedDelivery),
                  ],
                }),
              ]
            : []),
          new Paragraph({ text: '' }),
          new Paragraph({ text: '（以下为签章栏）', alignment: AlignmentType.CENTER }),
          new Paragraph({ text: '' }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  new TableCell({ children: partyCellChildren('需方', model.demandSide, model.signedAt) }),
                  new TableCell({ children: partyCellChildren('供方', model.supplySide, model.signedAt) }),
                ],
              }),
            ],
          }),
        ],
      },
    ],
  })

  return Buffer.from(await Packer.toBuffer(doc))
}
