import { z } from 'zod'

import { currencyCodeSchema } from './db-audit-batch1'

import { ORDER_STATUS_LABELS, type OrderStatus } from './order-status-workflow'

/**
 * AI 自然语言统一行动确认卡（ActionCard）纯逻辑层（不碰 DB，可单测）。
 *
 * 原则：
 * - 助手读取与意图规划层只产出 AiActionProposal，绝不直接写库；
 * - 用户在确认卡上核对「变更前 → 变更后」并点「允许」后，服务端执行器按 schema 复核
 *   并重新校验登录、角色、状态机与业务约束，再配合 ai_action_logs 原子幂等写入。
 */

export type LastOrderRef = {
  id: string
  code: string
  title: string
  customerName: string
}

export type ActionDiffItem = {
  label: string
  before?: string | null
  after: string
}

export const ORDER_STATUS_VALUES = Object.keys(ORDER_STATUS_LABELS) as [OrderStatus, ...OrderStatus[]]

const AdvanceOrderPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  orderTitle: z.string().min(1).max(200),
  fromStatus: z.enum(ORDER_STATUS_VALUES),
  nextStatus: z.enum(ORDER_STATUS_VALUES),
})

const ShipmentItemPayloadSchema = z.object({
  componentId: z.string().min(1).max(120),
  alias: z.string().min(1).max(200),
  quantity: z.number().int().positive(),
})

const CreateShipmentPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  orderTitle: z.string().min(1).max(200),
  sets: z.number().int().positive(),
  carrier: z.string().trim().max(100).nullable(),
  trackingNo: z.string().trim().max(100).nullable(),
  shipDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  notes: z.string().trim().max(500).nullable(),
  items: z.array(ShipmentItemPayloadSchema).min(1),
})

const RecordPaymentPayloadSchema = z.object({
  direction: z.enum(['in', 'out']),
  customerId: z.string().uuid().nullable(),
  supplierId: z.string().uuid().nullable(),
  partyName: z.string().min(1).max(200),
  amountCents: z.number().int().positive().max(100_000_000_00),
  currency: currencyCodeSchema,
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  method: z.string().trim().min(1).max(30),
  note: z.string().trim().max(500).nullable(),
  allocateOrderId: z.string().uuid().nullable(),
  allocateOrderCode: z.string().max(64).nullable(),
})

const UpdateOrderPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  orderTitle: z.string().min(1).max(200),
  /** 用户原话（审计留存） */
  originalText: z.string().min(1).max(2000),
  changes: z.object({
    expectedShipDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    totalSets: z.number().int().positive().max(10_000_000).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    notes: z.string().trim().max(2000).optional(),
    poNumber: z.string().trim().max(64).optional(),
    componentSpec: z
      .object({
        componentType: z.enum(['card', 'box']),
        sizeMm: z.string().min(1).max(40),
      })
      .optional(),
  }),
  /** 生成确认卡时的旧值快照；执行时复核，订单已被改动则拒绝防覆盖 */
  expectedBefore: z.object({
    expectedShipDate: z.string().nullable(),
    totalSets: z.number().int().nonnegative(),
    title: z.string().max(200),
    notes: z.string().max(2000).nullable(),
    poNumber: z.string().max(64).nullable(),
    status: z.string().max(60),
  }),
})


const BulkUpdateComponentQuantityPayloadSchema = z.object({
  customerId: z.string().uuid(),
  customerName: z.string().min(1).max(200),
  componentKind: z.enum(['card', 'box', 'manual']),
  oldQuantity: z.number().int().positive().max(100_000),
  newQuantity: z.number().int().positive().max(100_000),
  originalText: z.string().min(1).max(2000),
  /** 确认卡生成时的命中清单；执行时逐项复核旧值/状态，变了整批拒绝 */
  hits: z
    .array(
      z.object({
        orderId: z.string().uuid(),
        orderCode: z.string().min(1).max(64),
        componentId: z.string().min(1).max(120),
        productName: z.string().max(200).nullable(),
        sets: z.number().int().positive(),
        status: z.string().max(60),
      }),
    )
    .min(1)
    .max(200),
})

const SaveDielinePayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  componentId: z.string().min(1).max(120),
  componentLabel: z.string().min(1).max(200),
  productName: z.string().max(200).nullable(),
  templateId: z.enum(['card', 'tuck_end']),
  params: z.record(
    z.string().max(60),
    z.union([z.number().finite(), z.string().max(80), z.boolean()]),
  ),
  originalText: z.string().min(1).max(2000),
})


const SubContractItemPayloadSchema = z.object({
  componentId: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  allocatedQuantity: z.number().int().positive(),
  unitPriceIncTax: z.number().nonnegative().nullable(),
  notes: z.string().max(500).nullable(),
})

const SubContractPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  subContractId: z.string().uuid().nullable(),
  subContractCode: z.string().max(64).nullable(),
  supplierId: z.string().uuid(),
  supplierName: z.string().min(1).max(200),
  amount: z.number().nonnegative().nullable(),
  currency: currencyCodeSchema,
  expectedDelivery: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  notes: z.string().max(2000).nullable(),
  items: z.array(SubContractItemPayloadSchema).min(1).max(50),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    supplierId: z.string().uuid(),
    status: z.string().max(60),
    expectedDelivery: z.string().nullable(),
    items: z.array(z.object({
      componentId: z.string().max(120),
      allocatedQuantity: z.number().int().positive(),
    })).max(50),
  }).nullable(),
})

const ShipmentUpdatePayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  shipmentId: z.string().uuid(),
  shipmentCode: z.string().min(1).max(80),
  batchNo: z.number().int().positive(),
  changes: z.object({
    shipDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    carrier: z.string().trim().max(100).nullable().optional(),
    trackingNo: z.string().trim().max(100).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    items: z.array(ShipmentItemPayloadSchema).min(1).max(50).optional(),
  }),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    shipDate: z.string().nullable(),
    carrier: z.string().max(100).nullable(),
    trackingNo: z.string().max(100).nullable(),
    status: z.string().max(60),
    items: z.array(z.object({
      componentId: z.string().max(120),
      quantity: z.number().int().positive(),
    })).max(50),
  }),
})

const DeleteShipmentPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  shipmentId: z.string().uuid(),
  shipmentCode: z.string().min(1).max(80),
  batchNo: z.number().int().positive(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    status: z.string().max(60),
    itemCount: z.number().int().nonnegative(),
    totalQuantity: z.number().int().nonnegative(),
  }),
})

const InvoicePayloadSchema = z.object({
  invoiceId: z.string().uuid(),
  invoiceNumber: z.string().min(1).max(80),
  sellerName: z.string().min(1).max(200),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    status: z.string().max(60),
    supplierId: z.string().uuid().nullable(),
    orderId: z.string().uuid().nullable(),
    expenseCategory: z.string().max(60).nullable(),
    totalCents: z.number().int(),
  }),
  changes: z.object({
    expenseCategory: z.string().trim().max(60).nullable().optional(),
    supplierId: z.string().uuid().nullable().optional(),
    supplierName: z.string().max(200).nullable().optional(),
    orderId: z.string().uuid().nullable().optional(),
    orderCode: z.string().max(64).nullable().optional(),
  }).optional(),
})

const CopyOrderPayloadSchema = z.object({
  sourceOrderId: z.string().uuid(),
  sourceOrderCode: z.string().min(1).max(64),
  sourceTitle: z.string().min(1).max(200),
  customerName: z.string().min(1).max(200),
  originalText: z.string().min(1).max(2000),
})

const TaxRebatePayloadSchema = z.object({
  recordId: z.string().uuid(),
  orderId: z.string().uuid().nullable(),
  orderCode: z.string().max(64).nullable(),
  status: z.enum(['declared', 'reviewed', 'received']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  receivedAmountCents: z.number().int().nullable(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    status: z.string().max(60),
    receivedAmountCents: z.number().int().nullable(),
  }),
})

const ConvertQuotePayloadSchema = z.object({
  quoteId: z.string().uuid(),
  quoteCode: z.string().min(1).max(64),
  gameName: z.string().min(1).max(200),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    status: z.string().max(60),
    convertedOrderId: z.string().uuid().nullable(),
  }),
})


// ─── 第三批：客户供应商 / 字典 / 文件单证 / 订纸确认卡 ───────────────────────

const PartyFieldsSchema = z.object({
  code: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  contactPerson: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(50).optional(),
  email: z.string().trim().email().max(200).optional(),
  country: z.string().trim().max(100).optional(),
  address: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
  taxRegistrationNo: z.string().trim().max(100).optional(),
  category: z
    .enum(['printing', 'plastic', 'wood', 'metal', 'paper', 'assembly', 'logistics', 'other'])
    .optional(),
  rating: z.number().int().min(1).max(5).optional(),
  /** 账期天数（付款条款）：管理员维护，含此字段的确认卡 adminOnly=true */
  termsDays: z.number().int().min(0).max(365).optional(),
})

const PartyPayloadSchema = z.object({
  partyKind: z.enum(['customer', 'supplier']),
  /** 新建为 null */
  partyId: z.string().uuid().nullable(),
  partyName: z.string().min(1).max(200),
  fields: PartyFieldsSchema,
  originalText: z.string().min(1).max(2000),
  /** 修改时旧值快照（执行复核防覆盖）；新建为 null */
  expectedBefore: z
    .object({
      name: z.string().max(200),
      code: z.string().max(64),
      contactPerson: z.string().max(100).nullable(),
      phone: z.string().max(50).nullable(),
      email: z.string().max(200).nullable(),
      taxRegistrationNo: z.string().max(100).nullable(),
      active: z.boolean(),
    })
    .nullable(),
})

const ArchivePartyPayloadSchema = z.object({
  partyKind: z.enum(['customer', 'supplier']),
  partyId: z.string().uuid(),
  partyName: z.string().min(1).max(200),
  /** 目标状态：false=归档，true=恢复 */
  active: z.boolean(),
  /** 归档前检查警告（未完订单/未结款等），确认卡重点展示 */
  warnings: z.array(z.string().max(300)).max(10),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({ active: z.boolean() }),
})

const DictionaryPayloadSchema = z.object({
  mode: z.enum(['create', 'rename', 'disable', 'restore']),
  groupKey: z.string().min(1).max(80),
  groupLabel: z.string().min(1).max(80),
  value: z.string().trim().min(1).max(200),
  newValue: z.string().trim().min(1).max(200).nullable(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    exists: z.boolean(),
    active: z.boolean(),
    usageCount: z.number().int().nonnegative(),
  }),
})

const PrintExemptionPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  componentId: z.string().min(1).max(200),
  componentLabel: z.string().min(1).max(300),
  exempt: z.boolean(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({ printExempt: z.boolean() }),
})

const OrderFileUpdatePayloadSchema = z.object({
  mode: z.enum(['rename', 'recategorize', 'assign']),
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  fileId: z.string().uuid(),
  fileName: z.string().min(1).max(300),
  newFileName: z.string().trim().min(1).max(300).nullable(),
  category: z
    .enum(['die', 'artwork', 'sample_photo', 'customer_confirm', 'contract', 'other'])
    .nullable(),
  /** assign 目标部件；null = 移回未归属/整单 */
  componentId: z.string().min(1).max(200).nullable(),
  componentLabel: z.string().max(300).nullable(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    fileName: z.string().max(300),
    category: z.string().max(40),
    componentId: z.string().max(200).nullable(),
    version: z.number().int().positive(),
    isCurrent: z.boolean(),
  }),
})

const OrderFileDeletePayloadSchema = z.object({
  mode: z.enum(['delete', 'restore', 'rollback']),
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  fileId: z.string().uuid(),
  fileName: z.string().min(1).max(300),
  version: z.number().int().positive(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    deleted: z.boolean(),
    isCurrent: z.boolean(),
    version: z.number().int().positive(),
  }),
})

const GenerateCustomsPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  shipmentId: z.string().uuid(),
  shipmentCode: z.string().min(1).max(80),
  batchNo: z.number().int().positive(),
  /** true=按当前发货明细重新生成并覆盖已有草稿（人工修正会丢失，确认卡警告） */
  regenerate: z.boolean(),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({ exists: z.boolean() }),
})

const PaperOrderFieldsSchema = z.object({
  plateName: z.string().trim().min(1).max(254),
  paperName: z.string().trim().min(1).max(254),
  paperWeightGsm: z.number().int().positive().max(5000).nullable(),
  customerId: z.string().uuid(),
  customerName: z.string().min(1).max(200),
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  paperTotal: z.number().int().nonnegative().nullable(),
  printQuantity: z.string().trim().max(254).nullable(),
  sheetSize: z.string().trim().max(254).nullable(),
  surfaceTreatment: z.string().trim().max(254).nullable(),
  colorCount: z.number().int().nonnegative().max(20).nullable(),
  frontPlates: z.number().int().nonnegative().nullable(),
  backPlates: z.number().int().nonnegative().nullable(),
})

const CreatePaperOrderPayloadSchema = PaperOrderFieldsSchema.extend({
  originalText: z.string().min(1).max(2000),
})

const UpdatePaperOrderPayloadSchema = z.object({
  paperOrderId: z.string().uuid(),
  code: z.string().min(1).max(64),
  changes: z.object({
    plateName: z.string().trim().min(1).max(254).optional(),
    paperName: z.string().trim().min(1).max(254).optional(),
    paperWeightGsm: z.number().int().positive().max(5000).nullable().optional(),
    deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    paperTotal: z.number().int().nonnegative().nullable().optional(),
    printQuantity: z.string().trim().max(254).nullable().optional(),
    sheetSize: z.string().trim().max(254).nullable().optional(),
    surfaceTreatment: z.string().trim().max(254).nullable().optional(),
    colorCount: z.number().int().nonnegative().max(20).nullable().optional(),
  }),
  originalText: z.string().min(1).max(2000),
  expectedBefore: z.object({
    plateName: z.string().max(254).nullable(),
    paperName: z.string().max(254).nullable(),
    paperWeightGsm: z.number().int().nullable(),
    deliveryDate: z.string().nullable(),
    paperTotal: z.number().int().nullable(),
  }),
})

const GeneratePaperOrdersPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderCode: z.string().min(1).max(64),
  originalText: z.string().min(1).max(2000),
})

const ConfirmPaperOrderPayloadSchema = z.object({
  paperOrderId: z.string().uuid(),
  code: z.string().min(1).max(64),
  to: z.enum(['confirmed', 'ordered', 'cancelled', 'draft']),
  expectedStatus: z.enum(['draft', 'confirmed', 'ordered', 'cancelled', 'legacy']),
  originalText: z.string().min(1).max(2000),
})

const DiffItemSchema = z.object({
  label: z.string().max(80),
  before: z.string().max(200).nullable().optional(),
  after: z.string().max(200),
})

export const AiActionProposalSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('advance_order_status'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: AdvanceOrderPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('create_shipment'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: CreateShipmentPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('record_payment'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: RecordPaymentPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: UpdateOrderPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('bulk_update_component_quantity'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: BulkUpdateComponentQuantityPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('save_dieline_to_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: SaveDielinePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('create_subcontract'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: SubContractPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_subcontract'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: SubContractPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_shipment'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: ShipmentUpdatePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('delete_shipment'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: DeleteShipmentPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('confirm_invoice'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: InvoicePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_invoice'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: InvoicePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('copy_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: CopyOrderPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_tax_rebate'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: TaxRebatePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('convert_quote'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: ConvertQuotePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('create_party'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.boolean(),
    missing: z.array(z.string().max(200)).max(10),
    payload: PartyPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_party'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.boolean(),
    missing: z.array(z.string().max(200)).max(10),
    payload: PartyPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('archive_party'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: ArchivePartyPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_dictionary'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: DictionaryPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_order_file'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: OrderFileUpdatePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('set_print_exemption'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: PrintExemptionPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('delete_order_file'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: OrderFileDeletePayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('generate_customs'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: GenerateCustomsPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('create_paper_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: CreatePaperOrderPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('generate_paper_orders'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: GeneratePaperOrdersPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('confirm_paper_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(true),
    missing: z.array(z.string().max(200)).max(10),
    payload: ConfirmPaperOrderPayloadSchema.nullable(),
  }),
  z.object({
    type: z.literal('update_paper_order'),
    title: z.string().min(1).max(100),
    summary: z.string().min(1).max(500),
    diff: z.array(DiffItemSchema).max(12),
    adminOnly: z.literal(false),
    missing: z.array(z.string().max(200)).max(10),
    payload: UpdatePaperOrderPayloadSchema.nullable(),
  }),
])

export type AiActionProposal = z.infer<typeof AiActionProposalSchema>

export type AiActionReceipt = {
  summary: string
  href: string | null
  code: string | null
}

// ─── 订单号 / 指代解析 ───────────────────────────────────────────────────────

const ORDER_CODE_RE = /\b((?:BG|ORD|PO|SO|O)[-_]?[A-Z0-9]{2,}(?:[-_][A-Z0-9]+)*)\b/i
const CN_ORDINAL: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

export type OrderRefMatch =
  | { kind: 'id'; orderId: string; code: string; source: string }
  | { kind: 'code'; code: string }
  | null

/** 从口语中抽取显式订单号或上一轮结果指代（「第一单」「第2个」「这单」） */
export function parseOrderReference(
  text: string,
  lastOrders: LastOrderRef[] = [],
): OrderRefMatch {
  const explicit = text.match(ORDER_CODE_RE)
  if (explicit) {
    return { kind: 'code', code: explicit[1].toUpperCase() }
  }
  if (lastOrders.length === 0) return null

  const ordMatch = text.match(/第\s*(\d+|[一二两三四五六七八九十])\s*(?:单|个|条|笔)/)
  if (ordMatch) {
    const raw = ordMatch[1]
    const idx = /^\d+$/.test(raw) ? Number(raw) : (CN_ORDINAL[raw] ?? 0)
    const hit = idx >= 1 && idx <= lastOrders.length ? lastOrders[idx - 1] : null
    if (hit) return { kind: 'id', orderId: hit.id, code: hit.code, source: `上一轮第 ${idx} 单` }
  }

  if (/这单|这个订单|该订单|上一单|刚才那单|它/.test(text)) {
    const hit = lastOrders[0]
    return { kind: 'id', orderId: hit.id, code: hit.code, source: '上一轮首个订单' }
  }
  return null
}

// ─── 目标状态解析 ─────────────────────────────────────────────────────────────

const TARGET_STATUS_RULES: Array<{ status: OrderStatus; pattern: RegExp }> = [
  { status: 'confirmed', pattern: /已确认|确认订单|待排产|排产/ },
  { status: 'in_production', pattern: /生产中|开始生产|开工|备料/ },
  { status: 'production_complete_awaiting_qc', pattern: /生产完成|待质检|完工|做好了/ },
  { status: 'in_rework', pattern: /返工/ },
  { status: 'qc_passed_awaiting_stock_in', pattern: /质检通过|质检完成|验货通过|待入库/ },
  { status: 'partially_stocked_awaiting_shipment', pattern: /部分入库/ },
  { status: 'stocked_awaiting_shipment', pattern: /已入库|全部入库|入库完成|入库|待发货/ },
  { status: 'partially_completed_awaiting_payment', pattern: /部分完成/ },
  { status: 'partially_paid', pattern: /部分收款/ },
  { status: 'paid_awaiting_tax_refund', pattern: /已收款|收完款|待退税/ },
  { status: 'tax_refund_in_progress', pattern: /退税申报中|开始退税|申报退税/ },
  { status: 'order_archived', pattern: /退税完成|订单归档|归档/ },
  { status: 'closed', pattern: /关闭订单|终止订单/ },
  { status: 'cancelled', pattern: /取消订单|作废订单/ },
]

export function parseTargetOrderStatus(text: string): OrderStatus | null {
  for (const rule of TARGET_STATUS_RULES) {
    if (rule.pattern.test(text)) return rule.status
  }
  return null
}

// ─── 分批发货参数解析与配件按比例折算 ────────────────────────────────────────

export type ParsedShipmentParams = {
  sets: number | null
  carrier: string | null
  trackingNo: string | null
  shipDate: string | null
}

const CARRIER_RE = /(海运|空运|快递|陆运|DHL|FedEx|UPS|TNT|EMS|顺丰|中通|圆通|韵达|德邦|货代)/i

export function parseShipmentParams(text: string, today: string): ParsedShipmentParams {
  const setsMatch = text.match(/(\d+(?:,\d{3})*)\s*套/)
  const setsRaw = setsMatch ? Number(setsMatch[1].replace(/,/g, '')) : null
  const sets = setsRaw && Number.isInteger(setsRaw) && setsRaw > 0 ? setsRaw : null

  const carrierMatch = text.match(CARRIER_RE)
  const carrier = carrierMatch ? carrierMatch[1] : null

  const trackMatch = text.match(/(?:运单号|快递单号|追踪号|提单号|tracking)\s*[:：#]?\s*([A-Za-z0-9_-]{4,40})/i)
  const trackingNo = trackMatch ? trackMatch[1] : null

  let shipDate: string | null = today
  const isoDate = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)
  if (isoDate) shipDate = isoDate[1]

  return { sets, carrier, trackingNo, shipDate }
}

/**
 * 将「本次发 N 套」按 BOM 配件比例换算为各配件装箱数量，并受未发余量封顶。
 * 如果全部配件均无未发余量则返回空数组。
 */
export function computeShipmentItemsForSets(
  allocations: Array<{ componentId: string; alias: string | null; bomQuantity: number; unshippedQuantity: number }>,
  totalSets: number,
  shipSets: number,
): Array<{ componentId: string; alias: string; quantity: number }> {
  if (shipSets <= 0 || allocations.length === 0) return []
  const denom = totalSets > 0 ? totalSets : shipSets
  const items: Array<{ componentId: string; alias: string; quantity: number }> = []
  for (const a of allocations) {
    if (a.unshippedQuantity <= 0) continue
    const scaled =
      shipSets >= denom
        ? a.unshippedQuantity
        : Math.max(1, Math.round((a.bomQuantity * shipSets) / denom))
    const quantity = Math.min(a.unshippedQuantity, scaled)
    if (quantity > 0) {
      items.push({
        componentId: a.componentId,
        alias: a.alias?.trim() || '配件',
        quantity,
      })
    }
  }
  return items
}

// ─── 收付款参数解析 ──────────────────────────────────────────────────────────

export type ParsedPaymentParams = {
  direction: 'in' | 'out' | null
  amountCents: number | null
  currency: string
  paidOn: string
  method: string
  partyHint: string
}

function shiftDays(today: string, delta: number): string {
  const base = new Date(`${today}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

export function parsePaymentParams(text: string, today: string): ParsedPaymentParams {
  let direction: 'in' | 'out' | null = null
  if (/收到|收款|入账|回款|打来|定金|尾款|到账/.test(text) && !/付给|支付给|打款给|付款给/.test(text)) {
    direction = 'in'
  } else if (/付给|付款|支付|打款|结款|付了|汇给/.test(text)) {
    direction = 'out'
  }

  let currency = 'CNY'
  if (/USD|美金|美元|\$/i.test(text)) currency = 'USD'
  else if (/EUR|欧元|€/i.test(text)) currency = 'EUR'
  else if (/GBP|英镑|£/i.test(text)) currency = 'GBP'
  else if (/HKD|港币/i.test(text)) currency = 'HKD'

  let amountCents: number | null = null
  const wanMatch = text.match(/(\d+(?:\.\d+)?)\s*万\s*(?:美金|美元|元|块|人民币|欧元|英镑|USD|CNY|RMB|EUR)?/i)
  if (wanMatch) {
    amountCents = Math.round(Number(wanMatch[1]) * 10_000 * 100)
  } else {
    const curAmt =
      text.match(/(?:USD|CNY|RMB|EUR|GBP|HKD|[$€£¥])\s*([\d,]+(?:\.\d{1,2})?)/i) ??
      text.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:美金|美元|元|块|人民币|欧元|英镑|港币|USD|CNY|RMB|EUR|GBP|HKD)/i)
    if (curAmt) {
      const n = Number(curAmt[1].replace(/,/g, ''))
      if (Number.isFinite(n) && n > 0) amountCents = Math.round(n * 100)
    }
  }

  let paidOn = today
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)
  if (iso) paidOn = iso[1]
  else if (/昨天/.test(text)) paidOn = shiftDays(today, -1)
  else if (/前天/.test(text)) paidOn = shiftDays(today, -2)

  let method = '银行转账'
  if (/微信/.test(text)) method = '微信'
  else if (/支付宝/.test(text)) method = '支付宝'
  else if (/现金/.test(text)) method = '现金'
  else if (/电汇|\bT\/?T\b/i.test(text)) method = '电汇(T/T)'
  else if (/PayPal/i.test(text)) method = 'PayPal'

  const partyHint = text
    .replace(ORDER_CODE_RE, ' ')
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/(?:USD|CNY|RMB|EUR|GBP|HKD|[$€£¥])\s*[\d,]+(?:\.\d{1,2})?/gi, ' ')
    .replace(/[\d,]+(?:\.\d+)?\s*(?:万)?\s*(?:美金|美元|元|块|人民币|欧元|英镑|港币|USD|CNY|RMB|EUR|GBP|HKD)/gi, ' ')
    .replace(/帮我|请|登记|记录|一笔|一下|今天|昨天|前天|收到|收款|入账|回款|打来|定金|尾款|货款|到账|付给|付款给|支付给|打款给|付款|支付|打款|结款|付了|汇给|客户|供应商|银行转账|微信|支付宝|现金|电汇|PayPal|的/gi, ' ')
    .replace(/[，。？?！!、：:；;「」『』“”"'（）()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return { direction, amountCents, currency, paidOn, method, partyHint }
}

// ─── 快速估价参数解析 ────────────────────────────────────────────────────────

export type ParsedQuoteEstimateParams = {
  gameName: string
  sets: number
  quoteCurrency: string
  targetMargin: number
}

export function parseQuoteEstimateParams(text: string): ParsedQuoteEstimateParams {
  const setsMatch = text.match(/(\d+(?:,\d{3})*)\s*套/)
  const setsRaw = setsMatch ? Number(setsMatch[1].replace(/,/g, '')) : 1000
  const sets = setsRaw && Number.isInteger(setsRaw) && setsRaw > 0 ? setsRaw : 1000

  let quoteCurrency = 'USD'
  if (/人民币|CNY|RMB|元(?!\/)/i.test(text)) quoteCurrency = 'CNY'
  else if (/欧元|EUR/i.test(text)) quoteCurrency = 'EUR'
  else if (/英镑|GBP/i.test(text)) quoteCurrency = 'GBP'
  else if (/港币|HKD/i.test(text)) quoteCurrency = 'HKD'

  let targetMargin = 0.3
  const marginMatch = text.match(/毛利(?:率)?\s*(\d{1,2})\s*%/)
  if (marginMatch) {
    const pct = Number(marginMatch[1])
    if (pct >= 0 && pct <= 99) targetMargin = pct / 100
  }

  const gameName = text
    .replace(/\d+(?:,\d{3})*\s*套/g, ' ')
    .replace(/毛利(?:率)?\s*\d{1,2}\s*%/g, ' ')
    .replace(/帮我|请|给|做|生产|估价|估个价|测算报价|算个报价|报价多少|大概多少钱|报价|多少钱|美金|美元|人民币|欧元|英镑|港币|USD|CNY|RMB|EUR|GBP|HKD|的/gi, ' ')
    .replace(/[，。？?！!、：:；;「」『』“”"'（）()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return { gameName, sets, quoteCurrency, targetMargin }
}

export function formatMoneyCents(cents: number, currency: string): string {
  return `${currency.toUpperCase()} ${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

// ─── SSE 流式帧解析 ──────────────────────────────────────────────────────────

export function parseSseChunk(buffer: string): {
  events: Array<{ event: string; data: string }>
  rest: string
} {
  const normalized = buffer.replace(/\r\n/g, '\n')
  const parts = normalized.split('\n\n')
  const rest = parts.pop() ?? ''
  const events: Array<{ event: string; data: string }> = []
  for (const frame of parts) {
    if (!frame.trim()) continue
    let event = 'message'
    const dataLines: string[] = []
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    events.push({ event, data: dataLines.join('\n') })
  }
  return { events, rest }
}
