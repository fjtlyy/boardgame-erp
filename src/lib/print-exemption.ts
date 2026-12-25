import {
  mapCarryScope,
  type OrderFileScopeOption,
} from './order-file-scope'

/**
 * 部件「无需印刷稿件」人工确认（棋子、素面牛卡盒等本来就不印刷的部件）。
 *
 * 统一口径（所有缺稿提醒共用这一条，不许各处自算）：
 *   部件缺必备印刷稿 = 该部件没有当前版印刷稿件 且 未被人工确认无需印刷稿。
 * 首页提醒、文稿面板、订单地铁图、进度控制台、订单列表筛选、思维导图、
 * AI 查询都从这里的谓词 / SQL 片段派生。
 *
 * 上传后规则：已标记部件一旦上传/指派/关联到印刷稿，标记自动解除
 * （上传即证明该部件要印刷，保留标记会在删稿后继续掩盖缺稿）；
 * 界面刷新后显示解除结果，操作日志留痕。
 */

export type PrintExemptionSource = 'manual' | 'ai' | 'copy' | 'history' | 'merge'

export type PrintExemption = {
  componentId: string
  productName: string | null
  componentLabel: string | null
  markedByName: string | null
  markedAt: string
  source: PrintExemptionSource
  sourceOrderCode: string | null
}

export const PRINT_EXEMPTION_SOURCE_LABELS: Record<PrintExemptionSource, string> = {
  manual: '人工确认',
  ai: 'AI 确认卡执行',
  copy: '复制订单带入',
  history: '历史订单带入',
  merge: '订单合并带入',
}

/** 唯一谓词：部件是否缺必备印刷稿。 */
export function componentMissingPrintFile(input: {
  hasCurrentArtwork: boolean
  exempt: boolean
}): boolean {
  return !input.hasCurrentArtwork && !input.exempt
}

/**
 * 谁能标记/撤销：沿用文稿上传权限（登录可用，admin 与 staff 均可；
 * 删除/回滚才限管理员）。未登录或未知角色一律拒绝，服务端强制校验。
 */
export function canManagePrintExemption(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'staff'
}

export type PrintExemptionMarkCheck =
  | { ok: true }
  | { ok: false; reason: 'already_exempt' | 'has_artwork'; message: string }

/** 标记前校验：已有当前印刷稿的部件不适用（有稿就不缺稿，无需标记）。 */
export function checkMarkPrintExemption(input: {
  hasCurrentArtwork: boolean
  alreadyExempt: boolean
}): PrintExemptionMarkCheck {
  if (input.alreadyExempt) {
    return { ok: false, reason: 'already_exempt', message: '该部件已确认无需印刷稿件，无需重复确认' }
  }
  if (input.hasCurrentArtwork) {
    return {
      ok: false,
      reason: 'has_artwork',
      message: '该部件已有印刷稿件，不适用「无需印刷稿件」确认',
    }
  }
  return { ok: true }
}

/** 进度/筛选口径的订单状态集合（已确认到待出货；草稿/已出货不算缺稿）。 */
export const MISSING_ARTWORK_ORDER_STATUSES = [
  'confirmed',
  'in_production',
  'in_rework',
  'production_complete_awaiting_qc',
  'qc_passed_awaiting_stock_in',
  'partially_stocked_awaiting_shipment',
  'stocked_awaiting_shipment',
] as const

/**
 * SQL 版统一谓词：存在一个未标记且无当前版印刷稿的部件。
 * 与 componentMissingPrintFile 同义；进度控制台与订单列表筛选共用，
 * 不再用旧的「整单无任一已确认稿」口径（那会漏报多部件订单的部分缺稿，
 * 也无法排除已标记部件）。要求迁移 0075 已跑（部署顺序：迁移先于代码）。
 *
 * 别名契约：对外层订单别名 o 只依赖 o.id。首页计数 FROM erp.orders o，
 * 订单列表筛选 FROM erp.v_order_summary o（视图无 components 列），
 * 部件展开必须走 erp.orders oo 子查询自包含取数，不许直接用 o.components
 * （2026-12-25 事故：点首页缺印刷稿卡筛选报 column o.components does
 * not exist）。回归见 tests/missing-artwork-filter-sql.test.ts。
 */
export const ORDER_MISSING_ARTWORK_SQL = `EXISTS (
  SELECT 1
  FROM erp.orders oo,
       jsonb_array_elements(COALESCE(oo.components->'items', '[]'::jsonb)) AS it
  WHERE oo.id = o.id
    AND NOT EXISTS (
      SELECT 1 FROM erp.order_component_print_exemptions e
      WHERE e.order_id = oo.id AND e.component_id = it->>'id'
    )
    AND NOT EXISTS (
      SELECT 1 FROM erp.order_files f
      WHERE f.order_id = oo.id AND f.category = 'artwork'
        AND f.is_current AND f.deleted_at IS NULL
        AND f.component_id = it->>'id'
    )
)`

export type ExemptionCarryPlan = {
  /** 目标部件 id ← 来源部件 id */
  carry: Array<{ targetComponentId: string; sourceComponentId: string }>
  skipped: Array<{ sourceComponentId: string; reason: string }>
}

/**
 * 复制订单 / 历史带入的标记传递规划：
 * - 按游戏名+部件类型+标签映射到新订单部件（mapCarryScope，与文稿带入同一映射），
 *   对应不上不带（不串到别的游戏/部件）；
 * - 目标部件已有当前印刷稿或已标记的不带（有稿优先，标记无意义）；
 * - 同一目标部件只带一次。
 */
export function planExemptionCarry(input: {
  sourceExemptions: readonly { componentId: string }[]
  sourceOptions: readonly OrderFileScopeOption[]
  targetOptions: readonly OrderFileScopeOption[]
  targetComponentIdsWithArtwork: ReadonlySet<string>
  targetExemptComponentIds: ReadonlySet<string>
}): ExemptionCarryPlan {
  const carry: ExemptionCarryPlan['carry'] = []
  const skipped: ExemptionCarryPlan['skipped'] = []
  const plannedTargets = new Set<string>()
  for (const ex of input.sourceExemptions) {
    const src = input.sourceOptions.find((o) => o.componentId === ex.componentId)
    const mapped = mapCarryScope(
      {
        productName: src?.productName ?? null,
        componentId: ex.componentId,
        componentType: src?.componentType ?? null,
        componentLabel: src?.label ?? null,
      },
      input.sourceOptions,
      input.targetOptions,
    )
    if (!mapped) {
      skipped.push({ sourceComponentId: ex.componentId, reason: '新订单无对应游戏/部件' })
      continue
    }
    if (input.targetComponentIdsWithArtwork.has(mapped.componentId)) {
      skipped.push({ sourceComponentId: ex.componentId, reason: '新订单该部件已有印刷稿' })
      continue
    }
    if (input.targetExemptComponentIds.has(mapped.componentId) || plannedTargets.has(mapped.componentId)) {
      skipped.push({ sourceComponentId: ex.componentId, reason: '新订单该部件已标记' })
      continue
    }
    plannedTargets.add(mapped.componentId)
    carry.push({ targetComponentId: mapped.componentId, sourceComponentId: ex.componentId })
  }
  return { carry, skipped }
}

export type ExemptionMergePlan = {
  /** 来源部件 id → 合并后部件 id（标记随部件迁移） */
  migrate: Array<{ sourceComponentId: string; targetComponentId: string }>
  dropped: Array<{ sourceComponentId: string; reason: string }>
}

/**
 * 订单合并的标记传递规划：同部件保留标记（随 componentIdMap 迁移）；
 * 目标部件已标记的保留目标那条（不重复）；合并后部件已有当前印刷稿的
 * 标记丢弃（与「上传后自动解除」同一规则，避免删稿后掩盖缺稿）。
 */
export function planExemptionMerge(input: {
  sourceExemptComponentIds: readonly string[]
  componentIdMap: Record<string, string>
  targetExemptComponentIds: ReadonlySet<string>
  mergedComponentIdsWithArtwork: ReadonlySet<string>
}): ExemptionMergePlan {
  const migrate: ExemptionMergePlan['migrate'] = []
  const dropped: ExemptionMergePlan['dropped'] = []
  const plannedTargets = new Set<string>()
  for (const sourceComponentId of input.sourceExemptComponentIds) {
    const targetComponentId = input.componentIdMap[sourceComponentId] ?? sourceComponentId
    if (input.mergedComponentIdsWithArtwork.has(targetComponentId)) {
      dropped.push({ sourceComponentId, reason: '合并后该部件已有印刷稿，标记自动解除' })
      continue
    }
    if (input.targetExemptComponentIds.has(targetComponentId) || plannedTargets.has(targetComponentId)) {
      dropped.push({ sourceComponentId, reason: '目标订单同部件已标记，保留目标标记' })
      continue
    }
    plannedTargets.add(targetComponentId)
    migrate.push({ sourceComponentId, targetComponentId })
  }
  return { migrate, dropped }
}
