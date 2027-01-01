'use server'

import { query, withTransaction } from '@/lib/db'
import { normalizeProductName } from '@/lib/product-identity'
import { redactActionError } from '@/lib/server-errors'
import type { ProductVolumeSetting } from '@/lib/unit-volume'
import { productGroupKeyOf } from '@/lib/unit-weight'

import { requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

/**
 * 订单详情「商品明细」批1 服务端：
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
