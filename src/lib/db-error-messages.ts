/**
 * DB 约束/触发器错误 → 中文业务提示（DB 审计第 5 批）。
 *
 * 背景：pg 错误默认被 redactActionError 脱敏成「操作失败+requestId」，
 * 用户看不懂也无法自纠。本模块只把已知的结构一致性约束与本系统触发器
 * 中文消息映射为可外露提示；未知 DB 错误仍走脱敏兜底，不泄漏表名/堆栈。
 */

type PgErrorLike = {
  code?: unknown
  constraint?: unknown
  message?: unknown
}

const CONSTRAINT_MESSAGES: Record<string, string> = {
  // 复合 FK：下级记录与订单归属不一致
  fk_sci_sub_contract_order: '子合同配件与订单归属不一致，请刷新后重新拆单',
  fk_shi_shipment_order: '发货明细与订单归属不一致，请刷新后重新发货',
  fk_cd_shipment_order: '报关单与发货批次归属不一致，请刷新后重试',
  fk_ii_shipment_order: '进项发票挂的发货批次不属于该订单，请重新选择',
  fk_trr_declaration_order: '退税记录与报关单订单归属不一致，请刷新后重试',
  fk_trr_declaration_shipment: '退税记录与报关单批次归属不一致，请刷新后重试',
  fk_trr_shipment_order: '退税记录与发货批次归属不一致，请刷新后重试',
  fk_of_source_file_order: '引用文件与来源订单归属不一致，请重新选择文件',
  // 低成本 CHECK
  orders_total_amount_nonneg: '订单总金额不能为负数',
  sub_contracts_amount_nonneg: '子合同金额不能为负数',
  shipments_batch_no_positive: '发货批次号不合法',
  shipments_delivered_after_ship: '签收日期不能早于发货日期',
  quotes_amounts_nonneg: '报价金额不能为负数',
  quotes_components_is_array: '报价配件数据格式不合法',
  quotes_reference_is_object: '报价参考数据格式不合法',
  payments_amount_cny_nonneg: '折算人民币金额不能为负数',
  customs_declarations_totals_nonneg: '报关单合计不能为负数',
  customs_lines_amounts_nonneg: '报关明细金额/重量不能为负数',
  tax_rebate_deductible_nonneg: '可抵扣税额不能为负数',
  incoming_invoices_total_equals_parts: '价税合计与金额+税额对不上，请核对发票金额',
}

/** 本系统触发器 RAISE 的中文消息前缀（0051 起不带内部 id，可直接外露） */
const TRIGGER_MESSAGE_PREFIXES = [
  '该子合同已取消',
  '该发货批次已取消',
  '该配件不在订单 BOM 中',
  '配件累计分配量',
  '配件累计发货量',
  '子合同中有配件已不在订单 BOM 中',
  '恢复该子合同会使配件累计分配量',
  '发货批次中有配件已不在订单 BOM 中',
  '恢复该发货批次会使配件累计发货量',
  '该配件已有子合同分配或发货记录',
  '配件总量改到',
  '订单已处于终态',
  '核销订单不属于该收款客户',
  '核销子合同不属于该付款供应商',
  '核销进项发票不属于该付款供应商',
  '该订单文件不属于报关单所在订单',
]

/**
 * 若是已知结构一致性 DB 错误，返回中文提示；否则返回 null（走脱敏兜底）。
 */
export function dbConstraintMessage(e: unknown): string | null {
  if (!e || typeof e !== 'object') return null
  const err = e as PgErrorLike
  const code = typeof err.code === 'string' ? err.code : null
  if (code !== '23514' && code !== '23503' && code !== '23505') return null
  const constraint = typeof err.constraint === 'string' ? err.constraint : null
  if (constraint && CONSTRAINT_MESSAGES[constraint]) {
    return CONSTRAINT_MESSAGES[constraint]
  }
  const message = typeof err.message === 'string' ? err.message : ''
  if (TRIGGER_MESSAGE_PREFIXES.some((p) => message.startsWith(p))) {
    return message
  }
  return null
}
