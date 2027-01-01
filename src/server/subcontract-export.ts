import 'server-only'

import { createHash } from 'node:crypto'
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
  cardQuantityForScope,
  componentSpecWithCardQuantity,
  isCardComponent,
  NO_CARD_QUANTITY,
  type ContractCardQuantity,
} from '@/lib/contract-card-quantity'
import {
  fitImageInBox,
  inspectDocxImage,
  isWebpImage,
  SUBCONTRACT_DOCX_IMAGE_MAX_BYTES,
  type DocxImageType,
} from '@/lib/docx-image'
import { query } from '@/lib/db'
import { compressContractImage } from '@/server/contract-image-compress'
import {
  buildXlsxBuffer,
  buildXlsxMultiBuffer,
  XLSX_STYLE,
  type XlsxImage,
  type XlsxRow,
  type XlsxWorkbookSpec,
} from '@/lib/xlsx-writer'
import {
  DESIGNATED_PHOTO_LABELS,
  orderContractImageCandidates,
  type DesignatedPhotoSource,
} from '@/lib/product-inspection'
import { normalizeProductName } from '@/lib/product-identity'
import { requireUser } from '@/server/auth'
import { readStored } from '@/server/order-file-storage'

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
  category?: string | null
  /** 指定样品照片来源：order=本订单指定（最优先）/ product=商品库指定；空=自动选图 */
  designated?: DesignatedPhotoSource | null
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
  /** 实际用图来源标注：指定样品照片（订单/商品库）或自动选图；无图为 null */
  imageSource?: DesignatedPhotoSource | 'auto' | null
  imageCandidates: SubContractImageCandidate[]
  unitPriceIncTax: number | null
  lineTotalIncTax: number | null
  /** 卡牌每套张数（内部推导，合同只在规格文字记每副张数，不单列） */
  cardsPerSet: number | null
  /** 卡牌总张数（内部保留，合同不展示） */
  cardTotal: number | null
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
  designated?: DesignatedPhotoSource | null
}

/** 商品组键（与商品明细/验货同一约定：无分组散件自成一组） */
function productGroupKeyOfItem(it: ComponentItem): string {
  return productGroupKey(it) ?? `__solo__:${it.id}`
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
  designatedByGroup: ReadonlyMap<string, SubContractOrderFileImageMeta> = new Map(),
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
  // 指定样品照片最优先（本订单指定 > 商品库指定，map 构建时已分级）：
  // 整套/部分拆分都用该商品指定照；自动候选里同文件去重，不重复尝试。
  const designated = designatedByGroup.get(productGroupKeyOfItem(it))
  if (designated && designated.category !== 'artwork') {
    const owner = bom.items.find((x) => x.id === designated.componentId) ?? it
    out.push({
      componentId: designated.componentId || it.id,
      kindCode: componentKindCode(owner),
      alias: owner.alias ?? designated.fileName ?? '指定样品照片',
      fileId: designated.id,
      url: `/api/order-files/${designated.id}/download`,
      fileName: designated.fileName,
      sizeBytes: designated.sizeBytes,
      category: designated.category,
      designated: designated.designated ?? 'order',
    })
  }
  for (const { item, kindCode } of ordered) {
    const vals = (item.values ?? {}) as Record<string, unknown>
    const alias =
      item.alias ?? (typeof vals.alias === 'string' && vals.alias.trim() ? vals.alias : kindCode)
    for (const f of fileImagesByComponentId.get(item.id) ?? []) {
      if (designated && f.id === designated.id) continue
      out.push({
        componentId: item.id,
        kindCode,
        alias,
        fileId: f.id,
        url: `/api/order-files/${f.id}/download`,
        fileName: f.fileName,
        sizeBytes: f.sizeBytes,
        category: f.category,
        designated: null,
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
        category: null,
        designated: null,
      })
    }
  }
  // 优先级收口：指定（订单>商品库）> 自动（sample_photo 最新、盒子>卡牌>说明书）；
  // 印刷稿候选在此再剔除一道，绝不用印刷稿填充。
  return orderContractImageCandidates(out)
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
    parts.push(componentSpecWithCardQuantity(alias, spec, it))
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
  designatedByGroup: ReadonlyMap<string, SubContractOrderFileImageMeta> = new Map(),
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
    specText = componentSpecWithCardQuantity(alias, subcontractAccessorySpecPlainText(it.type, vals), it)
  } else if (nInGroup === 1) {
    specText = componentSpecWithCardQuantity(alias, subcontractAccessorySpecPlainText(it.type, vals), it)
  } else if (fullGroupInSub) {
    specText = buildFullProductSpecBlock(bom, group)
  } else {
    specText = componentSpecWithCardQuantity(alias, subcontractAccessorySpecPlainText(it.type, vals), it)
  }

  const imageCandidates = resolveImageCandidates(bom, it, subComponentIds, fileImagesByComponentId, designatedByGroup)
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
  designatedByGroup: ReadonlyMap<string, SubContractOrderFileImageMeta> = new Map(),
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
    designatedByGroup,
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

      const groupCardQty = cardQuantityForScope(
        bomItemsInProductGroup(bom, group),
        allocatedSets,
        groupLines.reduce(
          (sum, l) => sum + (isCardComponent(findBomItem(bom, l.componentId) ?? {}) ? l.allocatedPieces : 0),
          0,
        ) || null,
      )
      out.push({
        ...first,
        allocatedSets,
        unitPriceIncTax,
        lineTotalIncTax,
        cardsPerSet: groupCardQty.cardsPerSet,
        cardTotal: groupCardQty.cardTotal,
      })
    } else {
      out.push(ln)
    }
  }

  return out
}

/**
 * 读订单文件图片字节：bytea 直取，落盘/NAS 流式收集（上限合同图片 10MB，
 * 超限返回 null 由调用方标具体原因）；引用行跟随 source_file_id。
 * 默认只读本订单文件；商品库指定照可来自同客户其他订单，调用方把已
 * 校验（同客户同商品、sample_photo、未删除）的 fileId 放进
 * allowedExternalFileIds 才放行，绝不凭任意 id 跨订单读图。
 */
async function loadOrderFileImageBytes(
  orderId: string,
  fileId: string,
  allowedExternalFileIds: ReadonlySet<string> = new Set(),
): Promise<Buffer | null> {
  try {
    let currentId: string | null = fileId
    for (let hop = 0; hop < 10 && currentId; hop++) {
      const res: {
        rows: Array<{
          content: Buffer | null
          storage_kind: string | null
          storage_path: string | null
          size_bytes: string
          source_file_id: string | null
          order_id: string
        }>
      } = await query(
        `SELECT content, storage_kind, storage_path, size_bytes::text AS size_bytes,
                source_file_id, order_id
         FROM erp.order_files
         WHERE id = $1 AND deleted_at IS NULL`,
        [currentId],
      )
      const row = res.rows[0]
      if (!row) return null
      if (row.order_id !== orderId && !allowedExternalFileIds.has(fileId) && hop === 0) {
        return null
      }
      if (Number(row.size_bytes) > SUBCONTRACT_DOCX_IMAGE_MAX_BYTES) return null
      if (row.content) return Buffer.from(row.content)
      if (
        (row.storage_kind === 'disk' || row.storage_kind === 'nas') &&
        row.storage_path
      ) {
        const chunks: Buffer[] = []
        let total = 0
        for await (const chunk of readStored(
          row.storage_path,
          row.storage_kind === 'nas' ? 'nas' : 'disk',
        )) {
          const b = Buffer.from(chunk as Buffer)
          total += b.length
          if (total > SUBCONTRACT_DOCX_IMAGE_MAX_BYTES) return null
          chunks.push(b)
        }
        return Buffer.concat(chunks)
      }
      currentId = row.source_file_id
    }
    return null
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
  allowedExternalFileIds: ReadonlySet<string> = new Set(),
): Promise<SubContractPrintLine[]> {
  const bytesCache = new Map<string, Buffer | null>()
  const loadCached = async (fileId: string) => {
    if (!bytesCache.has(fileId)) {
      bytesCache.set(
        fileId,
        await loadOrderFileImageBytes(orderId, fileId, allowedExternalFileIds),
      )
    }
    return bytesCache.get(fileId) ?? null
  }
  // 压缩结果按源字节哈希缓存：同一图片多行复用同一压缩副本，保住 Excel 去重
  const compressCache = new Map<string, Awaited<ReturnType<typeof compressContractImage>>>()
  const compressCached = async (data: Buffer) => {
    const key = createHash('sha256').update(data).digest('hex')
    if (!compressCache.has(key)) compressCache.set(key, await compressContractImage(data))
    return compressCache.get(key) ?? null
  }
  for (const ln of lines) {
    let note: string | null = null
    for (const cand of ln.imageCandidates) {
      let data: Buffer | null = null
      if (cand.fileId) {
        if (cand.sizeBytes !== null && cand.sizeBytes > SUBCONTRACT_DOCX_IMAGE_MAX_BYTES) {
          note = '图片超过10MB，未嵌入'
          continue
        }
        data = await loadCached(cand.fileId)
        if (!data) {
          note = '图片文件读取失败'
          continue
        }
      } else if (cand.url) {
        const internalId = parseInternalOrderFileId(cand.url)
        if (internalId) {
          data = await loadCached(internalId)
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
      // 所有合同图片强制压缩：转 RGB JPEG、宽≤600px（原图不动）；
      // 压缩失败回退原图嵌入，不阻断导出
      const compressed = await compressCached(data)
      if (compressed) {
        ln.image = {
          data: compressed.data,
          type: compressed.type,
          widthPx: compressed.widthPx,
          heightPx: compressed.heightPx,
          alt: `${ln.productLabel} ${cand.designated ? DESIGNATED_PHOTO_LABELS[cand.designated] : cand.alias}`,
          sourceLabel: cand.designated
            ? `${DESIGNATED_PHOTO_LABELS[cand.designated]}${cand.fileName ? `：${cand.fileName}` : ''}`
            : (cand.fileName ?? cand.alias),
        }
        ln.imageUrl = cand.url ?? ln.imageUrl
        ln.imageNote = null
        ln.imageSource = cand.designated ?? 'auto'
        break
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
        alt: `${ln.productLabel} ${cand.designated ? DESIGNATED_PHOTO_LABELS[cand.designated] : cand.alias}`,
        sourceLabel: cand.designated
          ? `${DESIGNATED_PHOTO_LABELS[cand.designated]}${cand.fileName ? `：${cand.fileName}` : ''}`
          : (cand.fileName ?? cand.alias),
      }
      ln.imageUrl = cand.url ?? ln.imageUrl
      ln.imageNote = null
      ln.imageSource = cand.designated ?? 'auto'
      break
    }
    if (!ln.image) { ln.imageNote = note ?? '无图片'; ln.imageSource = null }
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
    cust_id: string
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
            c.name AS cust_name, c.code::text AS cust_code, o.customer_id AS cust_id,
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
         AND category IN ('sample_photo','other')
       ORDER BY (CASE category WHEN 'sample_photo' THEN 0 ELSE 1 END), created_at DESC`,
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

  // 指定样品照片（批2）：本订单指定 > 商品库指定 > 自动选图。
  // 校验：文件未删除、sample_photo 图片（印刷稿永不填充）；商品库指定
  // 还须文件所在订单与本订单同客户、同商品归一化名。0077 未迁移降级自动选图。
  // 已导出历史合同是文件快照不回改；重新导出走这里，用新指定照并标注来源。
  const designatedByGroup = new Map<string, SubContractOrderFileImageMeta>()
  const allowedExternalFileIds = new Set<string>()
  try {
    const orderDesig = await query<{
      product_group: string
      id: string
      component_id: string | null
      file_name: string | null
      mime_type: string | null
      size_bytes: string | number | null
      category: string | null
    }>(
      `SELECT d.product_group, f.id, f.component_id, f.file_name, f.mime_type,
              f.size_bytes, f.category
       FROM erp.order_product_photo_designations d
       JOIN erp.order_files f ON f.id = d.file_id
       WHERE d.order_id = $1 AND d.file_id IS NOT NULL
         AND f.order_id = $1 AND f.deleted_at IS NULL
         AND f.category = 'sample_photo' AND f.mime_type LIKE 'image/%'`,
      [row.order_id],
    )
    for (const f of orderDesig.rows) {
      designatedByGroup.set(f.product_group, {
        id: f.id,
        componentId: f.component_id ?? '',
        fileName: f.file_name ?? null,
        mimeType: f.mime_type ?? null,
        sizeBytes: f.size_bytes === null || f.size_bytes === undefined ? null : Number(f.size_bytes),
        category: f.category ?? null,
        designated: 'order',
      })
    }
    const productNames = [
      ...new Set(
        bom.items.map((it) => it.productName?.trim()).filter(Boolean),
      ),
    ] as string[]
    if (productNames.length > 0) {
      const productDesig = await query<{
        normalized_name: string
        id: string
        component_id: string | null
        file_name: string | null
        mime_type: string | null
        size_bytes: string | number | null
        category: string | null
      }>(
        `SELECT p.normalized_name, f.id, f.component_id, f.file_name, f.mime_type,
                f.size_bytes, f.category
         FROM erp.products p
         JOIN erp.order_files f ON f.id = p.sample_photo_file_id
         JOIN erp.orders fo ON fo.id = f.order_id AND fo.customer_id = p.customer_id
         WHERE p.customer_id = $1
           AND p.normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)
           AND f.deleted_at IS NULL
           AND f.category = 'sample_photo' AND f.mime_type LIKE 'image/%'`,
        [row.cust_id, productNames],
      )
      const byNormalized = new Map(productDesig.rows.map((f) => [f.normalized_name, f]))
      for (const it of bom.items) {
        const groupKey = productGroupKeyOfItem(it)
        if (designatedByGroup.has(groupKey)) continue
        const name = it.productName?.trim()
        if (!name) continue
        const f = byNormalized.get(normalizeProductName(name))
        if (!f) continue
        designatedByGroup.set(groupKey, {
          id: f.id,
          componentId: f.component_id ?? '',
          fileName: f.file_name ?? null,
          mimeType: f.mime_type ?? null,
          sizeBytes: f.size_bytes === null || f.size_bytes === undefined ? null : Number(f.size_bytes),
          category: f.category ?? null,
          designated: 'product',
        })
        allowedExternalFileIds.add(f.id)
      }
    }
  } catch {
    // 0077 未迁移：无指定照，自动选图照常
    designatedByGroup.clear()
    allowedExternalFileIds.clear()
  }

  const subComponentIds = new Set(items.rows.map((r) => r.component_id))
  const rawLines = items.rows.map((r) => {
    const meta = resolveComponentMeta(
      bom,
      r.component_id,
      subComponentIds,
      fileImagesByComponentId,
      designatedByGroup,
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
      cardQuantity: ((): ContractCardQuantity => {
        const it = findBomItem(bom, r.component_id)
        if (!it) return { ...NO_CARD_QUANTITY }
        const group = productGroupKey(it)
        const fullGroup =
          group !== null && isFullProductGroupAllocated(bom, group, subComponentIds)
        // 整套合并行在 collapse 时按整组重算；部分拆分只看本行部件，不借同游戏未外发卡牌
        return cardQuantityForScope(
          fullGroup ? bomItemsInProductGroup(bom, group) : [it],
          sets,
          isCardComponent(it) ? r.allocated_quantity : null,
        )
      })(),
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
    const { storedUnitPrice, cardQuantity, ...rest } = ln
    return {
      ...rest,
      unitPriceIncTax,
      lineTotalIncTax,
      cardsPerSet: cardQuantity.cardsPerSet,
      cardTotal: cardQuantity.cardTotal,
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
      allowedExternalFileIds,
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
      widthPct: 14,
      align: AlignmentType.CENTER,
    })
  }
  const size = fitImageInBox(ln.image.widthPx, ln.image.heightPx)
  const designatedCaption =
    ln.imageSource === 'order' || ln.imageSource === 'product'
      ? DESIGNATED_PHOTO_LABELS[ln.imageSource]
      : null
  return new TableCell({
    width: { size: 14, type: WidthType.PERCENTAGE },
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
      ...(designatedCaption
        ? [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: designatedCaption, size: 14, color: '64748b' })],
            }),
          ]
        : []),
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

  const colWidthsPct = [32, 14, 12, 8, 6, 13, 15]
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
            // A4 内容宽约 9638 twips，按百分比给固定列宽，图片列 14% 容纳 24mm 框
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

/** Excel 日期序列号（1900 日期系统）；无法解析返回 null，调用方回退文本 */
function excelDateSerial(text: string | null): number | null {
  if (!text) return null
  const m = text.match(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})/)
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(ms)) return null
  return Math.round(ms / 86400000) + 25569
}

/** 文本显示宽度（CJK 按 2），估算合并行/规格行高度 */
function displayWidth(text: string): number {
  let w = 0
  for (const ch of text) w += ch.charCodeAt(0) > 0xff ? 2 : 1
  return w
}

function wrappedHeight(text: string, widthUnits: number, minHeight = 16): number {
  const lines = text
    .split('\n')
    .reduce((s, line) => s + Math.max(1, Math.ceil(displayWidth(line) / widthUnits)), 0)
  return Math.max(minHeight, lines * 15 + 6)
}

/**
 * 子合同 Excel 合同：内容与 Word 版一致（合同头/产品明细/条款/签章），
 * 数量、单价、总金额、合计为数值与公式，日期为日期单元格；
 * 产品图片复用 Word 选图结果，统一 24×24mm 展示框等比锚定图片列，
 * 无图/格式不支持显示与 Word 相同的占位说明。
 */
export type SubContractXlsxSheet = {
  spec: XlsxWorkbookSpec
  /** 合计行（1 基），汇总表跨表引用总金额 */
  totalRow: number
  linesSum: number
}

export function buildSubContractXlsxSheet(
  model: SubContractPrintModel,
  sheetName = '出口产品供需合同',
): SubContractXlsxSheet {
  const S = XLSX_STYLE
  // 列宽与 Word 对应：规格/图片/产品/数量/单位/单价/总金额（卡牌张数写在规格文字里）
  const colWidths = [52, 15, 18, 10, 7, 16, 20]
  const totalWidthUnits = colWidths.reduce((a, b) => a + b, 0)
  const rows: XlsxRow[] = []
  const merges: string[] = []
  const images: XlsxImage[] = []
  const push = (row: XlsxRow, merge?: string) => {
    rows.push(row)
    if (merge) merges.push(merge.replaceAll('{r}', String(rows.length)))
    return rows.length // 1 基行号
  }

  push({ height: 30, cells: { 0: { value: EXPORT_SUPPLY_CONTRACT_TITLE, style: S.title } } }, 'A{r}:G{r}')
  push(
    {
      height: 18,
      cells: {
        0: { value: `需方：${model.demandSide.name}`, style: S.bold },
        4: { value: `合同编号：${model.code}`, style: S.boldRight },
      },
    },
    'A{r}:D{r}',
  )
  merges.push(`E${rows.length}:G${rows.length}`)
  const signedSerial = excelDateSerial(model.signedAt)
  push(
    {
      height: 18,
      cells: {
        0: { value: `供方：${model.supplySide.name}`, style: S.bold },
        4: { value: '签订时间：', style: S.boldRight },
        5:
          signedSerial !== null
            ? { value: signedSerial, style: S.date }
            : { value: model.signedAt },
      },
    },
    'A{r}:D{r}',
  )
  merges.push(`F${rows.length}:G${rows.length}`)
  push(
    { height: wrappedHeight(EXPORT_SUPPLY_CONTRACT_INTRO, totalWidthUnits), cells: { 0: { value: EXPORT_SUPPLY_CONTRACT_INTRO, style: S.wrapTop } } },
    'A{r}:G{r}',
  )
  push({ height: 20, cells: { 0: { value: '一、产品明细', style: S.bold } } }, 'A{r}:G{r}')
  const headerRow = push({
    height: 24,
    cells: Object.fromEntries(
      ['产品名称、规格', '图片', '产品名称', '数量', '单位', '单价（含税）', '总金额'].map(
        (t, i) => [i, { value: t, style: S.header }],
      ),
    ),
  })

  // 图片框 24mm：EMU 864000；图片列宽 15 单位约 110px、行高下限 74pt 约 99px，框内居中
  const boxEmu = 24 * 36000
  const colWidthEmu = 110 * 9525
  const firstDataRow = rows.length + 1
  for (const ln of model.lines) {
    const specHeight = wrappedHeight(ln.specText, colWidths[0] - 2, 74)
    const rowHeight = Math.max(74, specHeight)
    const r = rows.length + 1
    const lineTotal =
      ln.lineTotalIncTax ??
      (ln.unitPriceIncTax !== null
        ? Math.round(ln.allocatedSets * ln.unitPriceIncTax * 100) / 100
        : null)
    push({
      height: rowHeight,
      cells: {
        0: { value: ln.specText, style: S.borderWrapTop },
        1: ln.image
          ? {
              // 指定照标注留在单元格值里（图片覆盖其上，移开图片可见；alt 亦带标注）
              value:
                ln.imageSource === 'order' || ln.imageSource === 'product'
                  ? DESIGNATED_PHOTO_LABELS[ln.imageSource]
                  : undefined,
              style: S.borderCenter,
            }
          : { value: ln.imageNote ?? '无图片', style: S.borderCenter },
        2: { value: ln.productLabel, style: S.borderCenter },
        3: { value: ln.allocatedSets, style: S.qty },
        4: { value: '套', style: S.borderCenter },
        5:
          ln.unitPriceIncTax !== null
            ? { value: ln.unitPriceIncTax, style: S.money }
            : { style: S.money },
        6:
          ln.unitPriceIncTax !== null
            ? { formula: `ROUND(D${r}*F${r},2)`, value: lineTotal ?? 0, style: S.money }
            : lineTotal !== null
              ? { value: lineTotal, style: S.money }
              : { style: S.money },
      },
    })
    if (ln.image) {
      const size = fitImageInBox(ln.image.widthPx, ln.image.heightPx)
      const widthEmu = size.width * 9525
      const heightEmu = size.height * 9525
      const rowHeightEmu = Math.round((rowHeight / 72) * 914400)
      images.push({
        data: ln.image.data,
        type: ln.image.type,
        col: 1,
        row: r - 1,
        offsetXEmu: Math.max(0, Math.round((colWidthEmu - widthEmu) / 2)),
        offsetYEmu: Math.max(0, Math.round((rowHeightEmu - heightEmu) / 2)),
        widthEmu: Math.min(widthEmu, boxEmu),
        heightEmu: Math.min(heightEmu, boxEmu),
        alt: ln.image.alt,
      })
    }
  }
  const lastDataRow = rows.length
  const linesSum =
    Math.round(model.lines.reduce((s, ln) => s + (ln.lineTotalIncTax ?? 0), 0) * 100) / 100
  const totalRow = push(
    {
      height: 22,
      cells: {
        0: { value: '合计', style: S.totalLabel },
        6:
          model.lines.length > 0
            ? { formula: `SUM(G${firstDataRow}:G${lastDataRow})`, value: linesSum, style: S.totalMoney }
            : { value: model.amount, style: S.totalMoney },
      },
    },
    'A{r}:F{r}',
  )
  if (model.amount !== null && Math.abs(model.amount - linesSum) > 0.005) {
    push(
      {
        height: 18,
        cells: {
          0: {
            value: `注：系统记录合同金额 ${formatContractMoney(model.currency, model.amount)} 与明细合计不一致，请核对。`,
            style: S.mutedSmall,
          },
        },
      },
      'A{r}:G{r}',
    )
  }
  push({ height: 8, cells: {} })
  for (const clause of EXPORT_SUPPLY_CONTRACT_CLAUSES) {
    push(
      { height: wrappedHeight(clause, totalWidthUnits), cells: { 0: { value: clause, style: S.wrapTop } } },
      'A{r}:G{r}',
    )
  }
  if (model.notes?.trim()) {
    const note = `补充备注：${model.notes}`
    push({ height: wrappedHeight(note, totalWidthUnits), cells: { 0: { value: note, style: S.wrapTop } } }, 'A{r}:G{r}')
  }
  push(
    {
      height: 18,
      cells: {
        0: { value: `关联主订单：${model.orderCode} ${model.orderTitle} · 状态 ${model.status}`, style: S.wrapTop },
      },
    },
    'A{r}:G{r}',
  )
  if (model.expectedDelivery) {
    const serial = excelDateSerial(model.expectedDelivery)
    push(
      {
        height: 18,
        cells: {
          0: { value: '预计交付：', style: S.bold },
          1: serial !== null ? { value: serial, style: S.date } : { value: model.expectedDelivery },
        },
      },
      'B{r}:C{r}',
    )
  }
  push({ height: 8, cells: {} })
  push({ height: 20, cells: { 0: { value: '（以下为签章栏）', style: S.center } } }, 'A{r}:G{r}')

  const partyLines = (label: string, p: SubContractPartyBlock) => [
    `${label}：${p.name}（${p.code}）`,
    `地址：${p.address || '________________'}`,
    `联系人：${p.contactPerson || '________________'}`,
    `电话：${p.phone || '________________'}`,
    `传真：${p.fax || '________________'}`,
    '签字盖章：________________',
    `日期：${model.signedAt}`,
  ]
  const demandLines = partyLines('需方', model.demandSide)
  const supplyLines = partyLines('供方', model.supplySide)
  for (let i = 0; i < demandLines.length; i++) {
    push(
      {
        height: 18,
        cells: {
          0: { value: demandLines[i], style: i === 0 ? S.bold : S.wrapTop },
          3: { value: supplyLines[i], style: i === 0 ? S.bold : S.wrapTop },
        },
      },
      'A{r}:C{r}',
    )
    merges.push(`D${rows.length}:G${rows.length}`)
  }

  return {
    totalRow,
    linesSum,
    spec: {
    sheetName,
    colWidths,
    rows,
    merges,
    images,
    moneyFormat:
      model.currency === 'CNY' ? '"￥"#,##0.00' : `"${model.currency.replaceAll('"', '')} "#,##0.00`,
    printTitleRows: `$${headerRow}:$${headerRow}`,
    },
  }
}

export function buildSubContractXlsxBuffer(model: SubContractPrintModel): Buffer {
  return buildXlsxBuffer(buildSubContractXlsxSheet(model).spec)
}

/** Excel 表名：合同编号，去非法字符、限 31 字、重名加序号。 */
export function subcontractSheetName(code: string, used: Set<string>): string {
  const base = (code.replace(/[\\/?*\[\]:]/g, '_').trim() || '子合同').slice(0, 31)
  if (!used.has(base)) { used.add(base); return base }
  for (let i = 2; ; i++) {
    const suffix = `-${i}`
    const name = `${base.slice(0, 31 - suffix.length)}${suffix}`
    if (!used.has(name)) { used.add(name); return name }
  }
}

/**
 * 同一订单多个子订单打包一个工作簿：汇总表 + 每子订单一表
 * （表名合同编号，内容复用单合同 Excel 含图片公式）。
 * 汇总金额跨表引用各合同合计行，改明细自动重算。
 */
export function buildSubContractsPackXlsxBuffer(
  models: SubContractPrintModel[],
  orderCode: string,
): Buffer {
  if (models.length === 0) throw new Error('没有可打包的子订单')
  const used = new Set<string>(['汇总'])
  const sheets = models.map((m) => buildSubContractXlsxSheet(m, subcontractSheetName(m.code, used)))
  const S = XLSX_STYLE
  const currency = models[0].currency
  const moneyFormat = currency === 'CNY' ? '"￥"#,##0.00' : `"${currency.replaceAll('"', '')} "#,##0.00`
  const rows: XlsxRow[] = [
    { height: 30, cells: { 0: { value: `子订单打包汇总 · ${orderCode}`, style: S.title } } },
    {
      height: 24,
      cells: Object.fromEntries(
        ['合同编号', '供方', '状态', '预计交付', '总金额（含税）'].map((t, i) => [i, { value: t, style: S.header }]),
      ),
    },
  ]
  models.forEach((m, i) => {
    const sheet = sheets[i]
    const serial = m.expectedDelivery ? excelDateSerial(m.expectedDelivery) : null
    rows.push({
      height: 20,
      cells: {
        0: { value: m.code, style: S.borderCenter },
        1: { value: m.supplierName, style: S.borderWrapTop },
        2: { value: m.status, style: S.borderCenter },
        3: serial !== null ? { value: serial, style: S.date } : { value: m.expectedDelivery ?? '—', style: S.borderCenter },
        4: {
          formula: `'${sheet.spec.sheetName.replaceAll("'", "''")}'!G${sheet.totalRow}`,
          value: sheet.linesSum,
          style: S.money,
        },
      },
    })
  })
  const firstData = 3
  const lastData = rows.length
  rows.push({
    height: 22,
    cells: {
      0: { value: '合计', style: S.totalLabel },
      4: {
        formula: `SUM(E${firstData}:E${lastData})`,
        value: Math.round(sheets.reduce((a, sh) => a + sh.linesSum, 0) * 100) / 100,
        style: S.totalMoney,
      },
    },
  })
  const summary: XlsxWorkbookSpec = {
    sheetName: '汇总',
    colWidths: [28, 36, 14, 16, 20],
    rows,
    merges: ['A1:E1', `A${rows.length}:D${rows.length}`],
    images: [],
    moneyFormat,
    printTitleRows: '$2:$2',
  }
  return buildXlsxMultiBuffer([summary, ...sheets.map((sh) => sh.spec)])
}
