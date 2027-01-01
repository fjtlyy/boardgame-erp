'use server'

import { query, withTransaction } from '@/lib/db'
import { isPreviewableImage, validateFileSignature, validateOrderFileMeta } from '@/lib/order-files'
import {
  isActualWeightStale,
  productSpecFingerprint,
  productSpecSnapshot,
  validateActualUnitWeightG,
  weightDeviationPct,
  type InspectionComponentLike,
} from '@/lib/product-inspection'
import { normalizeProductName } from '@/lib/product-identity'
import { redactActionError } from '@/lib/server-errors'
import { sanitizeDbTextOrNull } from '@/lib/text-sanitize'
import type { ProductVolumeSetting } from '@/lib/unit-volume'
import { estimateProductGroupWeight, productGroupKeyOf } from '@/lib/unit-weight'
import { resolveComponentKind } from '@/lib/component-kind'

import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'
import { OrderFileError, uploadOrderFiles } from './order-files'

/**
 * 订单详情「商品明细」服务端（批1 体积指定 + 批2 验货录入）：
 * - 单套体积口径指定（迁移 0076 erp.order_product_volume_settings）：
 *   无指定行 = 自动按盒外尺寸；components = 指定配件外尺寸体积相加；
 *   manual = 手输长宽高。保存/恢复自动都写 entity_audit（order_product）。
 * - 商品库实称单套重（0073）按 product_id 优先、客户+归一化商品名兜底，
 *   供商品明细与预估重量并列显示（实称优先，估算退为参考）。
 * 权限与订单编辑一致：登录用户可改（requireUser，非 admin 专属）；
 * 已合并/已取消订单不许改（保留单/终止单只作追溯）。
 */

export type VolumeSettingsResult = {
  /** productGroupKey → 指定；无键 = 自动按盒外尺寸 */
  settings: Record<string, ProductVolumeSetting>
  /** 0076 未迁移时 false：页面降级自动口径并提示，保存会报具体错误 */
  migrated: boolean
}

type SettingRow = {
  product_group: string
  mode: 'components' | 'manual'
  component_ids: string[]
  manual_length_mm: string | null
  manual_width_mm: string | null
  manual_height_mm: string | null
}

function rowToSetting(row: SettingRow): ProductVolumeSetting {
  if (row.mode === 'manual') {
    return {
      mode: 'manual',
      lengthMm: Number(row.manual_length_mm),
      widthMm: Number(row.manual_width_mm),
      heightMm: Number(row.manual_height_mm),
    }
  }
  return { mode: 'components', componentIds: row.component_ids ?? [] }
}

function isMissingTableError(e: unknown): boolean {
  return (e as { code?: string })?.code === '42P01'
}

export async function listOrderProductVolumeSettings(
  orderId: string,
): Promise<VolumeSettingsResult> {
  await requireUser()
  try {
    const r = await query<SettingRow>(
      `SELECT product_group, mode, component_ids,
              manual_length_mm::text AS manual_length_mm,
              manual_width_mm::text AS manual_width_mm,
              manual_height_mm::text AS manual_height_mm
       FROM erp.order_product_volume_settings
       WHERE order_id = $1`,
      [orderId],
    )
    const settings: Record<string, ProductVolumeSetting> = {}
    for (const row of r.rows) settings[row.product_group] = rowToSetting(row)
    return { settings, migrated: true }
  } catch (e) {
    if (isMissingTableError(e)) return { settings: {}, migrated: false }
    throw e
  }
}

export type SaveVolumeSettingResult = { ok: true } | { ok: false; message: string }

function validateSetting(
  setting: ProductVolumeSetting | null,
): { ok: true; setting: ProductVolumeSetting | null } | { ok: false; message: string } {
  if (setting === null) return { ok: true, setting: null }
  if (setting.mode === 'manual') {
    const dims = [setting.lengthMm, setting.widthMm, setting.heightMm]
    if (dims.some((d) => !Number.isFinite(d) || d <= 0 || d > 10000)) {
      return { ok: false, message: '手输长、宽、高都要填大于 0、且不超过 10000 的毫米数' }
    }
    return { ok: true, setting }
  }
  const ids = [...new Set(setting.componentIds.map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) {
    return { ok: false, message: '请至少勾选一个配件，或改用直接输入长宽高' }
  }
  return { ok: true, setting: { mode: 'components', componentIds: ids } }
}

/**
 * 保存某商品的体积口径指定；setting 为 null = 删除指定、恢复自动按盒外尺寸。
 * 服务端复核：商品组与指定配件必须真实存在于本订单该商品内，不信客户端。
 */
export async function saveOrderProductVolumeSetting(input: {
  orderId: string
  productGroup: string
  setting: ProductVolumeSetting | null
}): Promise<SaveVolumeSettingResult> {
  const user = await requireUser()
  const orderId = input.orderId.trim()
  const productGroup = input.productGroup.trim()
  if (!orderId || !productGroup) return { ok: false, message: '缺少订单或商品，无法保存体积口径' }
  const validated = validateSetting(input.setting)
  if (!validated.ok) return validated
  const setting = validated.setting

  try {
    await withTransaction(async (client) => {
      const order = await client.query<{
        status: string
        customer_id: string
        components: { items?: Array<Record<string, unknown>> } | null
      }>(
        `SELECT status::text AS status, customer_id, components
         FROM erp.orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      )
      const row = order.rows[0]
      if (!row) throw new Error('订单不存在')
      if (row.status === 'merged' || row.status === 'cancelled') {
        throw new Error('已合并/已取消订单不能修改体积口径，请到保留单操作')
      }

      const items = Array.isArray(row.components?.items) ? row.components.items : []
      const groupItems = items.filter(
        (it) =>
          productGroupKeyOf({
            id: typeof it.id === 'string' ? it.id : undefined,
            productGroup: typeof it.productGroup === 'string' ? it.productGroup : null,
          }) === productGroup,
      )
      if (groupItems.length === 0) {
        throw new Error('该商品已不在本订单内，请刷新页面后重试')
      }
      const productName =
        groupItems
          .map((it) => (typeof it.productName === 'string' ? it.productName.trim() : ''))
          .find(Boolean) || null
      if (setting?.mode === 'components') {
        const groupIds = new Set(
          groupItems.map((it) => (typeof it.id === 'string' ? it.id : '')),
        )
        const foreign = setting.componentIds.filter((id) => !groupIds.has(id))
        if (foreign.length > 0) {
          throw new Error('指定的配件不属于本商品，请刷新页面后重新勾选')
        }
      }

      // 0076 未迁移时先给具体错误，不让 42P01 把事务打成通用失败
      const reg = await client.query<{ regclass: string | null }>(
        `SELECT to_regclass('erp.order_product_volume_settings') AS regclass`,
      )
      if (!reg.rows[0]?.regclass) {
        throw new Error('体积指定表未迁移（0076），请先部署迁移后再保存')
      }

      const before = await client.query<SettingRow>(
        `SELECT product_group, mode, component_ids,
                manual_length_mm::text AS manual_length_mm,
                manual_width_mm::text AS manual_width_mm,
                manual_height_mm::text AS manual_height_mm
         FROM erp.order_product_volume_settings
         WHERE order_id = $1 AND product_group = $2
         FOR UPDATE`,
        [orderId, productGroup],
      )
      const beforeSetting = before.rows[0] ? rowToSetting(before.rows[0]) : null

      if (setting === null) {
        await client.query(
          `DELETE FROM erp.order_product_volume_settings
           WHERE order_id = $1 AND product_group = $2`,
          [orderId, productGroup],
        )
      } else if (setting.mode === 'components') {
        await client.query(
          `INSERT INTO erp.order_product_volume_settings
             (order_id, product_group, product_name, mode, component_ids, updated_by)
           VALUES ($1, $2, $3, 'components', $4::text[], $5)
           ON CONFLICT (order_id, product_group) DO UPDATE SET
             product_name = EXCLUDED.product_name,
             mode = 'components',
             component_ids = EXCLUDED.component_ids,
             manual_length_mm = NULL,
             manual_width_mm = NULL,
             manual_height_mm = NULL,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [orderId, productGroup, productName, setting.componentIds, user.id],
        )
      } else {
        await client.query(
          `INSERT INTO erp.order_product_volume_settings
             (order_id, product_group, product_name, mode,
              manual_length_mm, manual_width_mm, manual_height_mm, updated_by)
           VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7)
           ON CONFLICT (order_id, product_group) DO UPDATE SET
             product_name = EXCLUDED.product_name,
             mode = 'manual',
             component_ids = '{}'::text[],
             manual_length_mm = EXCLUDED.manual_length_mm,
             manual_width_mm = EXCLUDED.manual_width_mm,
             manual_height_mm = EXCLUDED.manual_height_mm,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [
            orderId,
            productGroup,
            productName,
            setting.lengthMm,
            setting.widthMm,
            setting.heightMm,
            user.id,
          ],
        )
      }

      await recordEntityAudit(client, {
        entityType: 'order_product',
        entityId: orderId,
        entityLabel: productName ?? productGroup,
        action: 'update',
        actorId: user.id,
        orderId,
        customerId: row.customer_id,
        before: { volumeSetting: beforeSetting ?? 'auto（按盒外尺寸）' },
        after: { volumeSetting: setting ?? 'auto（按盒外尺寸）' },
      })
    })
    return { ok: true }
  } catch (e) {
    if (e instanceof Error && /订单|商品|配件|迁移|体积/.test(e.message)) {
      return { ok: false, message: e.message }
    }
    return { ok: false, message: redactActionError('saveOrderProductVolumeSetting', e).message }
  }
}

/**
 * 商品库实称单套重（克）：按 product_id 查优先，同名两组各认各的商品库行；
 * 无 product_id 时按客户+归一化商品名兜底（与装箱带入同一口径）。
 * 返回 productGroupKey → 实称克数；0073 未迁移时降级为空，不拖垮订单页。
 */
export async function listProductActualUnitWeights(input: {
  customerId: string
  lines: Array<{ productGroup: string; productId: string | null; productName: string | null }>
}): Promise<Record<string, number>> {
  await requireUser()
  const out: Record<string, number> = {}
  try {
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter(Boolean))] as string[]
    const byId = new Map<string, number>()
    if (productIds.length > 0) {
      const r = await query<{ id: string; actual_unit_weight_g: string | null }>(
        `SELECT id, actual_unit_weight_g::text AS actual_unit_weight_g
         FROM erp.products
         WHERE id = ANY($1::uuid[]) AND actual_unit_weight_g IS NOT NULL`,
        [productIds],
      )
      for (const row of r.rows) {
        const grams = Number(row.actual_unit_weight_g)
        if (grams > 0) byId.set(row.id, grams)
      }
    }
    const names = [
      ...new Set(input.lines.map((l) => l.productName?.trim()).filter(Boolean)),
    ] as string[]
    const byName = new Map<string, number>()
    if (names.length > 0) {
      const r = await query<{ normalized_name: string; actual_unit_weight_g: string | null }>(
        `SELECT normalized_name, actual_unit_weight_g::text AS actual_unit_weight_g
         FROM erp.products
         WHERE customer_id = $1
           AND actual_unit_weight_g IS NOT NULL
           AND normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
        [input.customerId, names],
      )
      for (const row of r.rows) {
        const grams = Number(row.actual_unit_weight_g)
        if (grams > 0) byName.set(row.normalized_name, grams)
      }
    }
    for (const line of input.lines) {
      const grams =
        (line.productId ? byId.get(line.productId) : undefined) ??
        (line.productName ? byName.get(normalizeProductName(line.productName)) : undefined)
      if (grams && grams > 0) out[line.productGroup] = grams
    }
    return out
  } catch (e) {
    if (isMissingTableError(e) || (e as { code?: string })?.code === '42703') return {}
    throw e
  }
}

// ─── 批2 验货录入（迁移 0077）────────────────────────────────────────────────
// 双存：订单商品级验货记录（本批实测/偏差/录入人/时间 + 历史表）+
// 写穿商品库 actual_unit_weight_g（带来源订单/时间/规格指纹），后续
// 订单/装箱自动用实测并标来源，规格变了标可能过期。
// 照片指定双存：本订单指定表 + 商品库 sample_photo 指针；旧照不删，
// 取消指定清指针回退自动选图。报关不自动引用实测（维持手工）。
// 权限与订单编辑一致（requireUser）；已合并/已取消拒绝并提示保留单。

export type InspectionRecord = {
  productGroup: string
  productName: string | null
  actualUnitWeightG: number
  estimatedUnitWeightG: number | null
  deviationPct: number | null
  specFingerprint: string
  note: string | null
  inspectedByName: string | null
  inspectedAt: string
}

export type InspectionHistoryEntry = {
  actualUnitWeightG: number
  estimatedUnitWeightG: number | null
  deviationPct: number | null
  note: string | null
  recordedByName: string | null
  createdAt: string
}

export type PhotoDesignation = {
  productGroup: string
  fileId: string
  fileName: string | null
  designatedByName: string | null
  designatedAt: string
}

export type OrderProductInspectionData = {
  inspections: Record<string, InspectionRecord>
  history: Record<string, InspectionHistoryEntry[]>
  designations: Record<string, PhotoDesignation>
  /** 0077 未迁移时 false：页面降级提示，保存报具体错误 */
  migrated: boolean
}

type InspectionRow = {
  product_group: string
  product_name: string | null
  actual_unit_weight_g: string
  estimated_unit_weight_g: string | null
  deviation_pct: string | null
  spec_fingerprint: string
  note: string | null
  inspected_by_name: string | null
  inspected_at: string
}

export async function listOrderProductInspections(
  orderId: string,
): Promise<OrderProductInspectionData> {
  await requireUser()
  try {
    const [insp, hist, desig] = await Promise.all([
      query<InspectionRow>(
        `SELECT i.product_group, i.product_name,
                i.actual_unit_weight_g::text AS actual_unit_weight_g,
                i.estimated_unit_weight_g::text AS estimated_unit_weight_g,
                i.deviation_pct::text AS deviation_pct,
                i.spec_fingerprint, i.note,
                u.username AS inspected_by_name,
                i.inspected_at::text AS inspected_at
         FROM erp.order_product_inspections i
         LEFT JOIN erp.users u ON u.id = i.inspected_by
         WHERE i.order_id = $1`,
        [orderId],
      ),
      query<{
        product_group: string
        actual_unit_weight_g: string
        estimated_unit_weight_g: string | null
        deviation_pct: string | null
        note: string | null
        recorded_by_name: string | null
        created_at: string
      }>(
        `SELECT h.product_group,
                h.actual_unit_weight_g::text AS actual_unit_weight_g,
                h.estimated_unit_weight_g::text AS estimated_unit_weight_g,
                h.deviation_pct::text AS deviation_pct,
                h.note, u.username AS recorded_by_name,
                h.created_at::text AS created_at
         FROM erp.order_product_inspection_history h
         LEFT JOIN erp.users u ON u.id = h.recorded_by
         WHERE h.order_id = $1
         ORDER BY h.created_at DESC`,
        [orderId],
      ),
      query<{
        product_group: string
        file_id: string
        file_name: string | null
        designated_by_name: string | null
        designated_at: string
      }>(
        `SELECT d.product_group, d.file_id, f.file_name,
                u.username AS designated_by_name,
                d.designated_at::text AS designated_at
         FROM erp.order_product_photo_designations d
         JOIN erp.order_files f ON f.id = d.file_id AND f.deleted_at IS NULL
         LEFT JOIN erp.users u ON u.id = d.designated_by
         WHERE d.order_id = $1 AND d.file_id IS NOT NULL`,
        [orderId],
      ),
    ])
    const inspections: Record<string, InspectionRecord> = {}
    for (const r of insp.rows) {
      inspections[r.product_group] = {
        productGroup: r.product_group,
        productName: r.product_name,
        actualUnitWeightG: Number(r.actual_unit_weight_g),
        estimatedUnitWeightG:
          r.estimated_unit_weight_g === null ? null : Number(r.estimated_unit_weight_g),
        deviationPct: r.deviation_pct === null ? null : Number(r.deviation_pct),
        specFingerprint: r.spec_fingerprint,
        note: r.note,
        inspectedByName: r.inspected_by_name,
        inspectedAt: r.inspected_at,
      }
    }
    const history: Record<string, InspectionHistoryEntry[]> = {}
    for (const r of hist.rows) {
      const list = history[r.product_group] ?? []
      list.push({
        actualUnitWeightG: Number(r.actual_unit_weight_g),
        estimatedUnitWeightG:
          r.estimated_unit_weight_g === null ? null : Number(r.estimated_unit_weight_g),
        deviationPct: r.deviation_pct === null ? null : Number(r.deviation_pct),
        note: r.note,
        recordedByName: r.recorded_by_name,
        createdAt: r.created_at,
      })
      history[r.product_group] = list
    }
    const designations: Record<string, PhotoDesignation> = {}
    for (const r of desig.rows) {
      designations[r.product_group] = {
        productGroup: r.product_group,
        fileId: r.file_id,
        fileName: r.file_name,
        designatedByName: r.designated_by_name,
        designatedAt: r.designated_at,
      }
    }
    return { inspections, history, designations, migrated: true }
  } catch (e) {
    if (isMissingTableError(e) || (e as { code?: string })?.code === '42703') {
      return { inspections: {}, history: {}, designations: {}, migrated: false }
    }
    throw e
  }
}

export type ProductActualWeightInfo = {
  grams: number
  sourceOrderCode: string | null
  measuredAt: string | null
  measuredByName: string | null
  /** 规格已变（指纹不同）：实测可能过期，仍显示但标注 */
  stale: boolean
}

/**
 * 商品库实测单套重 + 来源/过期标注。product_id 优先、客户+归一化名兜底
 * （与 listProductActualUnitWeights 同口径）；0077 来源列未迁移时降级
 * 只给克数，不拖垮订单页。
 */
export async function listProductActualUnitWeightInfo(input: {
  customerId: string
  lines: Array<{
    productGroup: string
    productId: string | null
    productName: string | null
    specFingerprint?: string | null
  }>
}): Promise<Record<string, ProductActualWeightInfo>> {
  await requireUser()
  type Row = {
    id: string
    normalized_name: string
    actual_unit_weight_g: string | null
    source_order_code: string | null
    measured_at: string | null
    measured_by_name: string | null
    spec_fingerprint: string | null
  }
  const selectCols = `
    p.id, p.normalized_name,
    p.actual_unit_weight_g::text AS actual_unit_weight_g,
    so.code AS source_order_code,
    p.actual_weight_measured_at::text AS measured_at,
    u.username AS measured_by_name,
    p.actual_weight_spec_fingerprint AS spec_fingerprint`
  const joins = `
    LEFT JOIN erp.orders so ON so.id = p.actual_weight_source_order_id
    LEFT JOIN erp.users u ON u.id = p.actual_weight_by`
  try {
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter(Boolean))] as string[]
    const byId = new Map<string, Row>()
    if (productIds.length > 0) {
      const r = await query<Row>(
        `SELECT ${selectCols} FROM erp.products p ${joins}
         WHERE p.id = ANY($1::uuid[]) AND p.actual_unit_weight_g IS NOT NULL`,
        [productIds],
      )
      for (const row of r.rows) byId.set(row.id, row)
    }
    const names = [
      ...new Set(input.lines.map((l) => l.productName?.trim()).filter(Boolean)),
    ] as string[]
    const byName = new Map<string, Row>()
    if (names.length > 0) {
      const r = await query<Row>(
        `SELECT ${selectCols} FROM erp.products p ${joins}
         WHERE p.customer_id = $1
           AND p.actual_unit_weight_g IS NOT NULL
           AND p.normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
        [input.customerId, names],
      )
      for (const row of r.rows) byName.set(row.normalized_name, row)
    }
    const out: Record<string, ProductActualWeightInfo> = {}
    for (const line of input.lines) {
      const row =
        (line.productId ? byId.get(line.productId) : undefined) ??
        (line.productName ? byName.get(normalizeProductName(line.productName)) : undefined)
      const grams = row ? Number(row.actual_unit_weight_g) : null
      if (row && grams && grams > 0) {
        out[line.productGroup] = {
          grams,
          sourceOrderCode: row.source_order_code,
          measuredAt: row.measured_at,
          measuredByName: row.measured_by_name,
          stale: isActualWeightStale(row.spec_fingerprint, line.specFingerprint),
        }
      }
    }
    return out
  } catch (e) {
    if (isMissingTableError(e) || (e as { code?: string })?.code === '42703') {
      const gramsOnly = await listProductActualUnitWeights({
        customerId: input.customerId,
        lines: input.lines,
      })
      const out: Record<string, ProductActualWeightInfo> = {}
      for (const [group, grams] of Object.entries(gramsOnly)) {
        out[group] = {
          grams,
          sourceOrderCode: null,
          measuredAt: null,
          measuredByName: null,
          stale: false,
        }
      }
      return out
    }
    throw e
  }
}

export type ProductSamplePhotoInfo = {
  fileId: string
  fileName: string | null
  sourceOrderCode: string | null
  setByName: string | null
  setAt: string | null
}

/** 商品库指定样品照（跨订单）：product_id 优先、客户+归一化名兜底；文件已删/非 sample_photo 不返回 */
export async function listProductSamplePhotos(input: {
  customerId: string
  lines: Array<{ productGroup: string; productId: string | null; productName: string | null }>
}): Promise<Record<string, ProductSamplePhotoInfo>> {
  await requireUser()
  type Row = {
    id: string
    normalized_name: string
    file_id: string
    file_name: string | null
    source_order_code: string | null
    set_by_name: string | null
    set_at: string | null
  }
  const selectCols = `
    p.id, p.normalized_name, p.sample_photo_file_id AS file_id,
    f.file_name, so.code AS source_order_code,
    u.username AS set_by_name, p.sample_photo_set_at::text AS set_at`
  const joins = `
    JOIN erp.order_files f ON f.id = p.sample_photo_file_id
      AND f.deleted_at IS NULL AND f.category = 'sample_photo'
      AND f.mime_type LIKE 'image/%'
    LEFT JOIN erp.orders so ON so.id = p.sample_photo_source_order_id
    LEFT JOIN erp.users u ON u.id = p.sample_photo_set_by`
  try {
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter(Boolean))] as string[]
    const byId = new Map<string, Row>()
    if (productIds.length > 0) {
      const r = await query<Row>(
        `SELECT ${selectCols} FROM erp.products p ${joins} WHERE p.id = ANY($1::uuid[])`,
        [productIds],
      )
      for (const row of r.rows) byId.set(row.id, row)
    }
    const names = [
      ...new Set(input.lines.map((l) => l.productName?.trim()).filter(Boolean)),
    ] as string[]
    const byName = new Map<string, Row>()
    if (names.length > 0) {
      const r = await query<Row>(
        `SELECT ${selectCols} FROM erp.products p ${joins}
         WHERE p.customer_id = $1
           AND p.normalized_name IN (SELECT erp.normalize_product_name(n) FROM unnest($2::text[]) AS n)`,
        [input.customerId, names],
      )
      for (const row of r.rows) byName.set(row.normalized_name, row)
    }
    const out: Record<string, ProductSamplePhotoInfo> = {}
    for (const line of input.lines) {
      const row =
        (line.productId ? byId.get(line.productId) : undefined) ??
        (line.productName ? byName.get(normalizeProductName(line.productName)) : undefined)
      if (row) {
        out[line.productGroup] = {
          fileId: row.file_id,
          fileName: row.file_name,
          sourceOrderCode: row.source_order_code,
          setByName: row.set_by_name,
          setAt: row.set_at,
        }
      }
    }
    return out
  } catch (e) {
    if (isMissingTableError(e) || (e as { code?: string })?.code === '42703') return {}
    throw e
  }
}

type OrderGroupContext = {
  status: string
  customerId: string
  orderCode: string
  mergedIntoCode: string | null
  items: InspectionComponentLike[]
  productName: string | null
  productId: string | null
}

function toComponentLike(it: Record<string, unknown>): InspectionComponentLike {
  return {
    id: typeof it.id === 'string' ? it.id : undefined,
    type: typeof it.type === 'string' ? it.type : 'custom',
    kindCode: typeof it.kindCode === 'string' ? it.kindCode : null,
    alias: typeof it.alias === 'string' ? it.alias : null,
    productGroup: typeof it.productGroup === 'string' ? it.productGroup : null,
    productName: typeof it.productName === 'string' ? it.productName : null,
    quantity: typeof it.quantity === 'number' ? it.quantity : null,
    values:
      it.values && typeof it.values === 'object'
        ? (it.values as Record<string, unknown>)
        : null,
  }
}

/** 事务内复核订单+商品组（不信客户端）；已合并/已取消抛具体中文 */
async function loadOrderGroupInTx(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
  orderId: string,
  productGroup: string,
  actionLabel: string,
): Promise<OrderGroupContext> {
  const order = await client.query(
    `SELECT o.status::text AS status, o.customer_id, o.code, o.components,
            t.code AS merged_into_code
     FROM erp.orders o
     LEFT JOIN erp.orders t ON t.id = o.merged_into_order_id
     WHERE o.id = $1 FOR UPDATE OF o`,
    [orderId],
  )
  const row = order.rows[0] as
    | {
        status: string
        customer_id: string
        code: string
        components: { items?: Array<Record<string, unknown>> } | null
        merged_into_code: string | null
      }
    | undefined
  if (!row) throw new Error('订单不存在')
  if (row.status === 'merged') {
    throw new Error(
      `本订单已合并${row.merged_into_code ? `到保留单 ${row.merged_into_code}` : ''}，不能${actionLabel}，请到保留单操作`,
    )
  }
  if (row.status === 'cancelled') {
    throw new Error(`本订单已取消，不能${actionLabel}；如需验货请在有效订单上录入`)
  }
  const allItems = Array.isArray(row.components?.items) ? row.components.items : []
  const items = allItems
    .map(toComponentLike)
    .filter((it) => productGroupKeyOf(it) === productGroup)
  if (items.length === 0) {
    throw new Error('该商品已不在本订单内，请刷新页面后重试')
  }
  const productName =
    items.map((it) => it.productName?.trim() ?? '').find(Boolean) || null
  let productId: string | null = null
  try {
    const line = await client.query(
      `SELECT COALESCE(p.merged_into_id, p.id) AS product_id
       FROM erp.order_lines l
       LEFT JOIN erp.products p ON p.id = l.product_id
       WHERE l.order_id = $1 AND l.product_group = $2`,
      [orderId, productGroup],
    )
    productId = (line.rows[0]?.product_id as string | null) ?? null
  } catch {
    productId = null
  }
  return {
    status: row.status,
    customerId: row.customer_id,
    orderCode: row.code,
    mergedIntoCode: row.merged_into_code,
    items,
    productName,
    productId,
  }
}

async function assertInspectionMigratedInTx(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
): Promise<void> {
  const reg = await client.query(
    `SELECT to_regclass('erp.order_product_inspections') AS regclass`,
  )
  if (!reg.rows[0]?.regclass) {
    throw new Error('验货表未迁移（0077），请先部署迁移后再录入')
  }
}

export type SaveInspectionResult =
  | {
      ok: true
      actualUnitWeightG: number
      estimatedUnitWeightG: number | null
      deviationPct: number | null
      /** 写穿商品库成功（无商品名的散件为 false，只存本订单） */
      productLibraryUpdated: boolean
    }
  | { ok: false; message: string }

/**
 * 保存验货实测：订单商品级记录 + 历史 + 写穿商品库（带来源订单/时间/
 * 录入人/规格指纹），同事务；预估由服务端按当前规格重算，不信客户端。
 */
export async function saveOrderProductInspection(input: {
  orderId: string
  productGroup: string
  actualUnitWeightG: number
  note?: string | null
}): Promise<SaveInspectionResult> {
  const user = await requireUser()
  const orderId = input.orderId.trim()
  const productGroup = input.productGroup.trim()
  if (!orderId || !productGroup) return { ok: false, message: '缺少订单或商品，无法保存验货实测' }
  const validated = validateActualUnitWeightG(input.actualUnitWeightG)
  if (!validated.ok) return validated
  const actual = validated.grams
  const note = sanitizeDbTextOrNull(input.note?.slice(0, 500) ?? null)

  try {
    const result = await withTransaction(async (client) => {
      const ctx = await loadOrderGroupInTx(client, orderId, productGroup, '录入验货实测')
      await assertInspectionMigratedInTx(client)
      const estimated = estimateProductGroupWeight(ctx.items, productGroup).totalG
      const deviation = weightDeviationPct(actual, estimated)
      const fingerprint = productSpecFingerprint(ctx.items)
      const snapshot = productSpecSnapshot(ctx.items)

      const before = await client.query(
        `SELECT actual_unit_weight_g::text AS g, product_id
         FROM erp.order_product_inspections
         WHERE order_id = $1 AND product_group = $2 FOR UPDATE`,
        [orderId, productGroup],
      )
      const beforeG = before.rows[0] ? Number(before.rows[0].g) : null

      // 写穿商品库：有 product_id 更新该行（已跟随合并目标），否则按
      // 客户+归一化名 upsert；无商品名散件不建商品库行，只存本订单。
      let productId = ctx.productId
      let productLibraryUpdated = false
      if (productId) {
        const upd = await client.query(
          `UPDATE erp.products SET
             actual_unit_weight_g = $2,
             actual_weight_source_order_id = $3,
             actual_weight_measured_at = now(),
             actual_weight_by = $4,
             actual_weight_spec_fingerprint = $5
           WHERE id = $1 RETURNING id`,
          [productId, actual, orderId, user.id, fingerprint],
        )
        productLibraryUpdated = upd.rows.length > 0
        if (!productLibraryUpdated) productId = null
      }
      if (!productLibraryUpdated && ctx.productName) {
        const up = await client.query(
          `INSERT INTO erp.products
             (customer_id, name, normalized_name, actual_unit_weight_g,
              actual_weight_source_order_id, actual_weight_measured_at,
              actual_weight_by, actual_weight_spec_fingerprint)
           VALUES ($1, $2, erp.normalize_product_name($2), $3, $4, now(), $5, $6)
           ON CONFLICT (customer_id, normalized_name) DO UPDATE SET
             actual_unit_weight_g = EXCLUDED.actual_unit_weight_g,
             actual_weight_source_order_id = EXCLUDED.actual_weight_source_order_id,
             actual_weight_measured_at = EXCLUDED.actual_weight_measured_at,
             actual_weight_by = EXCLUDED.actual_weight_by,
             actual_weight_spec_fingerprint = EXCLUDED.actual_weight_spec_fingerprint
           RETURNING id`,
          [ctx.customerId, ctx.productName, actual, orderId, user.id, fingerprint],
        )
        productId = (up.rows[0]?.id as string) ?? null
        productLibraryUpdated = Boolean(productId)
      }

      const ins = await client.query(
        `INSERT INTO erp.order_product_inspections
           (order_id, product_group, product_id, product_name,
            actual_unit_weight_g, estimated_unit_weight_g,
            spec_fingerprint, spec_snapshot, note, inspected_by, inspected_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, now())
         ON CONFLICT (order_id, product_group) DO UPDATE SET
           product_id = EXCLUDED.product_id,
           product_name = EXCLUDED.product_name,
           actual_unit_weight_g = EXCLUDED.actual_unit_weight_g,
           estimated_unit_weight_g = EXCLUDED.estimated_unit_weight_g,
           spec_fingerprint = EXCLUDED.spec_fingerprint,
           spec_snapshot = EXCLUDED.spec_snapshot,
           note = EXCLUDED.note,
           inspected_by = EXCLUDED.inspected_by,
           inspected_at = now(),
           updated_at = now()
         RETURNING id`,
        [
          orderId,
          productGroup,
          productId,
          ctx.productName,
          actual,
          estimated,
          fingerprint,
          JSON.stringify(snapshot),
          note,
          user.id,
        ],
      )
      await client.query(
        `INSERT INTO erp.order_product_inspection_history
           (inspection_id, order_id, product_group, product_name,
            actual_unit_weight_g, estimated_unit_weight_g, deviation_pct,
            note, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          ins.rows[0]?.id ?? null,
          orderId,
          productGroup,
          ctx.productName,
          actual,
          estimated,
          deviation,
          note,
          user.id,
        ],
      )
      await recordEntityAudit(client, {
        entityType: 'order_product',
        entityId: orderId,
        entityLabel: ctx.productName ?? productGroup,
        action: beforeG === null ? 'create' : 'update',
        actorId: user.id,
        orderId,
        customerId: ctx.customerId,
        before: { inspectionActualUnitWeightG: beforeG },
        after: {
          inspectionActualUnitWeightG: actual,
          inspectionEstimatedUnitWeightG: estimated,
          inspectionDeviationPct: deviation,
          inspectionProductLibraryUpdated: productLibraryUpdated,
          inspectionRecordedAt: new Date().toISOString(),
        },
      })
      return { estimated, deviation, productLibraryUpdated }
    })
    return {
      ok: true,
      actualUnitWeightG: actual,
      estimatedUnitWeightG: result.estimated,
      deviationPct: result.deviation,
      productLibraryUpdated: result.productLibraryUpdated,
    }
  } catch (e) {
    if (
      e instanceof Error &&
      /订单|商品|验货|迁移|实测|保留单|已取消|已合并/.test(e.message)
    ) {
      return { ok: false, message: e.message }
    }
    return { ok: false, message: redactActionError('saveOrderProductInspection', e).message }
  }
}

export type DesignatePhotoResult =
  | { ok: true; productLibraryUpdated: boolean }
  | { ok: false; message: string }

/**
 * 指定/取消该商品样品照片。fileId 非空=指定（双存订单指定表+商品库
 * 指针，旧照不删）；fileId 为空=取消（删订单指定行，并清商品库里
 * 指向同一文件的指针，回退自动选图）。
 * 指定对象必须是本订单该商品内的 sample_photo 图片；印刷稿明确拒绝。
 */
export async function designateOrderProductPhoto(input: {
  orderId: string
  productGroup: string
  fileId: string | null
  /** 取消时当前指定文件（订单级或商品库级），用于清商品库同文件指针 */
  clearProductFileId?: string | null
}): Promise<DesignatePhotoResult> {
  const user = await requireUser()
  const orderId = input.orderId.trim()
  const productGroup = input.productGroup.trim()
  const fileId = input.fileId?.trim() || null
  if (!orderId || !productGroup) return { ok: false, message: '缺少订单或商品，无法指定样品照片' }

  try {
    const productLibraryUpdated = await withTransaction(async (client) => {
      const ctx = await loadOrderGroupInTx(client, orderId, productGroup, '指定样品照片')
      await assertInspectionMigratedInTx(client)
      const before = await client.query(
        `SELECT file_id FROM erp.order_product_photo_designations
         WHERE order_id = $1 AND product_group = $2 FOR UPDATE`,
        [orderId, productGroup],
      )
      const beforeFileId = (before.rows[0]?.file_id as string | null) ?? null

      if (fileId === null) {
        await client.query(
          `DELETE FROM erp.order_product_photo_designations
           WHERE order_id = $1 AND product_group = $2`,
          [orderId, productGroup],
        )
        // 取消指定 = 双级都清（订单指定行 + 商品库指针），真回退自动选图；
        // 只清订单级会让商品库指定继续被合同优先使用，与「取消」预期不符。
        let cleared = false
        if (ctx.productName) {
          const upd = await client.query(
            `UPDATE erp.products SET
               sample_photo_file_id = NULL,
               sample_photo_source_order_id = NULL,
               sample_photo_set_by = NULL,
               sample_photo_set_at = NULL
             WHERE customer_id = $1
               AND normalized_name = erp.normalize_product_name($2)
               AND sample_photo_file_id IS NOT NULL
             RETURNING id`,
            [ctx.customerId, ctx.productName],
          )
          cleared = upd.rows.length > 0
        }
        await recordEntityAudit(client, {
          entityType: 'order_product',
          entityId: orderId,
          entityLabel: ctx.productName ?? productGroup,
          action: 'update',
          actorId: user.id,
          orderId,
          customerId: ctx.customerId,
          before: { designatedSamplePhotoFileId: beforeFileId ?? input.clearProductFileId ?? null },
          after: {
            designatedSamplePhotoFileId: null,
            designatedSamplePhotoNote: '取消指定，回退自动选图（sample_photo 最新、盒子优先）',
            designatedAt: new Date().toISOString(),
          },
        })
        return cleared
      }

      const file = await client.query(
        `SELECT id, category, mime_type, component_id, product_group, file_name
         FROM erp.order_files
         WHERE id = $1 AND order_id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [fileId, orderId],
      )
      const f = file.rows[0] as
        | {
            id: string
            category: string
            mime_type: string
            component_id: string | null
            product_group: string | null
            file_name: string
          }
        | undefined
      if (!f) throw new Error('所选照片不存在或不属于本订单，请刷新页面后重试')
      if (f.category === 'artwork') {
        throw new Error('印刷稿件不能指定为样品照片，合同不会用印刷稿填充；请选择验货实际照片（打样稿件）')
      }
      if (f.category !== 'sample_photo') {
        throw new Error('只能指定打样稿件（sample_photo）类别的照片为样品照片')
      }
      if (!f.mime_type.startsWith('image/')) {
        throw new Error('所选文件不是图片，不能指定为样品照片')
      }
      const groupComponentIds = new Set(ctx.items.map((it) => it.id).filter(Boolean))
      const belongs =
        (f.component_id !== null && groupComponentIds.has(f.component_id)) ||
        f.product_group === productGroup
      if (!belongs) {
        throw new Error('所选照片不属于本商品，请先在订单文件里把它归属到本商品的配件，再指定')
      }

      let productId = ctx.productId
      let updated = false
      if (productId) {
        const upd = await client.query(
          `UPDATE erp.products SET
             sample_photo_file_id = $2,
             sample_photo_source_order_id = $3,
             sample_photo_set_by = $4,
             sample_photo_set_at = now()
           WHERE id = $1 RETURNING id`,
          [productId, fileId, orderId, user.id],
        )
        updated = upd.rows.length > 0
        if (!updated) productId = null
      }
      if (!updated && ctx.productName) {
        const up = await client.query(
          `INSERT INTO erp.products
             (customer_id, name, normalized_name, sample_photo_file_id,
              sample_photo_source_order_id, sample_photo_set_by, sample_photo_set_at)
           VALUES ($1, $2, erp.normalize_product_name($2), $3, $4, $5, now())
           ON CONFLICT (customer_id, normalized_name) DO UPDATE SET
             sample_photo_file_id = EXCLUDED.sample_photo_file_id,
             sample_photo_source_order_id = EXCLUDED.sample_photo_source_order_id,
             sample_photo_set_by = EXCLUDED.sample_photo_set_by,
             sample_photo_set_at = EXCLUDED.sample_photo_set_at
           RETURNING id`,
          [ctx.customerId, ctx.productName, fileId, orderId, user.id],
        )
        productId = (up.rows[0]?.id as string) ?? null
        updated = Boolean(productId)
      }

      await client.query(
        `INSERT INTO erp.order_product_photo_designations
           (order_id, product_group, product_id, product_name, file_id,
            designated_by, designated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (order_id, product_group) DO UPDATE SET
           product_id = EXCLUDED.product_id,
           product_name = EXCLUDED.product_name,
           file_id = EXCLUDED.file_id,
           designated_by = EXCLUDED.designated_by,
           designated_at = now(),
           updated_at = now()`,
        [orderId, productGroup, productId, ctx.productName, fileId, user.id],
      )
      await recordEntityAudit(client, {
        entityType: 'order_product',
        entityId: orderId,
        entityLabel: ctx.productName ?? productGroup,
        action: beforeFileId === null ? 'create' : 'update',
        actorId: user.id,
        orderId,
        customerId: ctx.customerId,
        before: { designatedSamplePhotoFileId: beforeFileId },
        after: {
          designatedSamplePhotoFileId: fileId,
          designatedSamplePhotoFileName: f.file_name,
          designatedSamplePhotoProductLibraryUpdated: updated,
          designatedAt: new Date().toISOString(),
        },
      })
      return updated
    })
    return { ok: true, productLibraryUpdated }
  } catch (e) {
    if (
      e instanceof Error &&
      /订单|商品|照片|印刷稿|打样|图片|迁移|保留单|已取消|已合并|归属/.test(e.message)
    ) {
      return { ok: false, message: e.message }
    }
    return { ok: false, message: redactActionError('designateOrderProductPhoto', e).message }
  }
}

/** 验货实际照片单文件上限（字节）：50MB，与订单文件默认上限一致 */
const INSPECTION_PHOTO_MAX_BYTES = 50 * 1024 * 1024
const INSPECTION_PHOTO_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'])

/**
 * 验货区上传实际照片：复用订单文件 sample_photo 类别与版本链
 * （uploadOrderFiles，同名进版本链、旧版保留），关联本商品盒子配件
 * （无盒取第一个配件），note 标「验货实际照片」。只收图片，大小/类型/
 * 魔数校验失败给具体中文；sample_photo 无版本对比等辅助步骤，
 * 上传本身成功即保存，不被辅助步骤拖垮。
 */
export async function uploadInspectionPhoto(
  formData: FormData,
): Promise<
  | { ok: true; fileId: string; fileName: string; version: number; duplicate: boolean }
  | { ok: false; message: string }
> {
  const user = await requireUser()
  const orderId = String(formData.get('orderId') ?? '').trim()
  const productGroup = String(formData.get('productGroup') ?? '').trim()
  const file = formData.get('file')
  if (!orderId || !productGroup) return { ok: false, message: '缺少订单或商品，无法上传验货照片' }
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, message: '没有选择照片，或照片为空文件' }
  }
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (!INSPECTION_PHOTO_EXTENSIONS.has(extension)) {
    return {
      ok: false,
      message: `验货照片只收图片（JPG/PNG/WebP/GIF/BMP），「${file.name}」是 .${extension || '无扩展名'}，已拒绝`,
    }
  }
  const buffer = new Uint8Array(await file.arrayBuffer())
  const meta = validateOrderFileMeta({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: buffer.byteLength,
    maxBytes: INSPECTION_PHOTO_MAX_BYTES,
  })
  if (!meta.ok) return { ok: false, message: meta.error }
  if (!isPreviewableImage(meta.mimeType) || meta.mimeType === 'image/svg+xml') {
    return { ok: false, message: `「${file.name}」不是可预览的照片图片，已拒绝` }
  }
  if (!validateFileSignature(meta.extension, buffer.subarray(0, 1024))) {
    return { ok: false, message: `照片「${file.name}」内容与扩展名 .${meta.extension} 不符，已拒绝` }
  }

  try {
    // 先复核订单状态/商品组并选关联配件（盒子优先，合同自动选图立刻能用）
    const componentId = await withTransaction(async (client) => {
      const ctx = await loadOrderGroupInTx(client, orderId, productGroup, '上传验货照片')
      const box = ctx.items.find(
        (it) =>
          resolveComponentKind({
            type: it.type,
            kindCode: it.kindCode,
            alias: it.alias,
            values: it.values ?? {},
          }).kindCode === 'box',
      )
      const target = box ?? ctx.items[0]
      if (!target?.id) throw new Error('该商品没有可关联的配件，请刷新页面后重试')
      return target.id
    })
    const results = await uploadOrderFiles({
      orderId,
      category: 'sample_photo',
      componentId,
      note: '验货实际照片',
      files: [{ fileName: file.name, mimeType: file.type, buffer }],
      actorId: user.id,
    })
    const r = results[0]
    return { ok: true, fileId: r.id, fileName: r.fileName, version: r.version, duplicate: r.duplicate }
  } catch (e) {
    if (e instanceof OrderFileError) return { ok: false, message: e.message }
    if (
      e instanceof Error &&
      /订单|商品|照片|配件|保留单|已取消|已合并/.test(e.message)
    ) {
      return { ok: false, message: e.message }
    }
    return {
      ok: false,
      message: `${redactActionError('uploadInspectionPhoto', e).message}（照片未保存，请重试）`,
    }
  }
}
