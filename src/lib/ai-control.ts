import { z } from 'zod'

/**
 * AI 自然语言全覆盖总控 · 第一批地基（纯逻辑层，可单测，不碰 DB）。
 *
 * 设计：自然语言是 ERP 的总控层，每个功能注册成一个可调用动作
 * （查/建/改/删/生成/导出/跳转），声明模块、权限与确认等级；
 * AI 只负责听懂人话、选动作、填参数，真正执行走现有服务端逻辑，
 * 权限、金额重算、状态机校验一个不少。后续模块按同一注册表模式接入，
 * 覆盖清单由注册表生成，已接通/待接通诚实标注。
 */

// ─── 页面上下文 ──────────────────────────────────────────────────────────────

export type AiPageKind =
  | 'dashboard'
  | 'order_detail'
  | 'order_list'
  | 'order_new'
  | 'invoice'
  | 'incoming_invoice'
  | 'sub_contract'
  | 'shipment'
  | 'customer'
  | 'supplier'
  | 'finance'
  | 'quote'
  | 'tax_rebate'
  | 'paper_order'
  | 'card_die'
  | 'order_file'
  | 'dieline_tool'
  | 'other'

export type AiPageContext = {
  kind: AiPageKind
  /** 页面中文名（面板标签展示；服务端会用真实对象名覆盖订单标签） */
  label: string
  pathname: string
  /** 订单详情页的订单 id（服务端必须复核存在与权限，不只信客户端） */
  orderId: string | null
  /** 列表筛选等可读标签 */
  filterLabels: string[]
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const PAGE_RULES: Array<{ test: RegExp; kind: AiPageKind; label: string }> = [
  { test: /^\/orders\/new/, kind: 'order_new', label: '新建订单' },
  { test: /^\/orders\/[^/]+/, kind: 'order_detail', label: '订单详情' },
  { test: /^\/orders/, kind: 'order_list', label: '订单列表' },
  { test: /^\/incoming-invoices/, kind: 'incoming_invoice', label: '进项发票' },
  { test: /^\/invoices/, kind: 'invoice', label: '发票' },
  { test: /^\/sub-contracts/, kind: 'sub_contract', label: '子合同拆单' },
  { test: /^\/shipments/, kind: 'shipment', label: '发货批次' },
  { test: /^\/customers/, kind: 'customer', label: '客户' },
  { test: /^\/suppliers/, kind: 'supplier', label: '供应商' },
  { test: /^\/finance/, kind: 'finance', label: '应收应付' },
  { test: /^\/quotes/, kind: 'quote', label: '报价与利润' },
  { test: /^\/tax-rebates/, kind: 'tax_rebate', label: '退税跟踪' },
  { test: /^\/paper-orders/, kind: 'paper_order', label: '订纸工单' },
  { test: /^\/card-dies/, kind: 'card_die', label: '已有刀模' },
  { test: /^\/order-files/, kind: 'order_file', label: '订单文件' },
  { test: /^\/tools\/box-3d/, kind: 'dieline_tool', label: '刀线工具' },
]

/** 由路由 + 查询参数推导页面上下文（客户端与服务端共用同一口径） */
export function parsePageContext(
  pathname: string,
  searchParams: Record<string, string | undefined> = {},
): AiPageContext {
  const path = pathname || '/'
  if (path === '/') {
    return { kind: 'dashboard', label: '控制台', pathname: path, orderId: null, filterLabels: [] }
  }
  for (const rule of PAGE_RULES) {
    if (!rule.test.test(path)) continue
    let orderId: string | null = null
    if (rule.kind === 'order_detail') {
      const seg = path.split('/')[2] ?? ''
      orderId = UUID_RE.test(seg) ? seg : null
    }
    const filterLabels: string[] = []
    if (rule.kind === 'order_list') {
      if (searchParams.deliveryOverdue === '1') filterLabels.push('出货逾期')
      if (searchParams.deliveryDueSoon === '1') filterLabels.push('临近出货')
      if (searchParams.keyword) filterLabels.push(`关键词「${searchParams.keyword.slice(0, 40)}」`)
      if (searchParams.status) filterLabels.push(`状态 ${searchParams.status.slice(0, 40)}`)
    }
    return { kind: rule.kind, label: rule.label, pathname: path, orderId, filterLabels }
  }
  return { kind: 'other', label: '当前页面', pathname: path, orderId: null, filterLabels: [] }
}

export const AiPageContextSchema = z.object({
  kind: z.string().max(40),
  label: z.string().max(60),
  pathname: z.string().max(300),
  orderId: z.string().uuid().nullable(),
  filterLabels: z.array(z.string().max(80)).max(10),
})

// ─── 动作注册表 ──────────────────────────────────────────────────────────────

export type AiActionKind = 'query' | 'create' | 'update' | 'delete' | 'generate' | 'export' | 'navigate'
export type AiConfirmTier = 'direct' | 'diff_confirm' | 'admin_confirm'
export type AiPermission = 'staff' | 'admin'

export type AiActionDef = {
  id: string
  module: string
  label: string
  kind: AiActionKind
  permission: AiPermission
  confirmTier: AiConfirmTier
  /** 是否已接通执行；false = 已登记但不经自然语言执行，面板诚实标注原因 */
  connected: boolean
  /** connected=false 时必填：为什么不经 AI 执行（需上传文件/需页面校对/系统无此路径等） */
  pendingReason?: string
  examples: string[]
}

/**
 * 全覆盖动作注册表：系统里有什么，这里就登记什么。
 * connected=false 的动作被问到时明确回复「待接通」，绝不假装能做。
 */
export const AI_ACTION_REGISTRY: readonly AiActionDef[] = [
  // 订单与 BOM（第一批）
  { id: 'order.query', module: '订单', label: '查订单（列表/思维导图/计数）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下上个月未发货的订单', '卡牌超过20张的订单有多少'] },
  { id: 'order.detail', module: '订单', label: '订单全貌（进度/拆单/发货/文件）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['第一单详情'] },
  { id: 'order.create_draft', module: '订单', label: '一句话建单草稿（确认才保存）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给示例客户做 5000 套卡牌，63×88mm'] },
  { id: 'order.update', module: '订单', label: '修改订单（出货日/套数/标题/备注/部件规格）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把预计出货改到下周五', '套数改成 3500', '卡牌改成 63×88'] },
  { id: 'order.bulk_update_component_quantity', module: '订单', label: '批量改部件每套数量（客户全部订单按旧值命中，管理员确认）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['示例客户所有订单旗下，卡牌 150 张的全部改成 151 张', '卡牌150张全部改151'] },
  { id: 'order.merge', module: '订单', label: '合并订单（同客人两单并为一单，保留先下订单号）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: false, pendingReason: '订单详情页「合并订单」入口已上线，AI 确认卡执行待接', examples: ['把这个客人的两个订单合并成一个'] },
  { id: 'order.advance_status', module: '订单', label: '推进订单状态', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把第一单推进到生产中'] },
  { id: 'order.copy', module: '订单', label: '复制订单为新单（草稿，清空 PO/交期/金额，文件引用带入）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['复制这个订单再做一单'] },
  // 刀线与刀模（第一批）
  { id: 'dieline.generate', module: '刀线', label: '自然语言生成刀线（卡牌/双插盒等）', kind: 'generate', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['生成一个 63×88 的刀线', '生成 66×91×22.5 反插卡牌盒刀线'] },
  { id: 'dieline.save_to_order', module: '刀线', label: '刀线保存到订单部件（刀模类别）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给游戏 A 盒子生成刀线并保存'] },
  { id: 'dieline.export_pdf', module: '刀线', label: '下载标注 PDF', kind: 'export', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['下载这张刀线的标注 PDF'] },
  { id: 'die.query', module: '刀线', label: '查已有刀模', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['63x88有刀模吗'] },
  // 已有写动作（确认卡）
  { id: 'shipment.create', module: '发货', label: '登记分批发货', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给第一单发 500 套，海运'] },
  { id: 'payment.record', module: '财务', label: '登记收付款', kind: 'create', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['收到示例客户 5 万定金'] },
  // 查询类（已有）
  { id: 'delivery.query', module: '交期', label: '交期汇总（逾期/临近）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['哪些订单出货逾期了'] },
  { id: 'paper_order.query', module: '订纸', label: '查订纸工单', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下订纸工单'] },
  { id: 'invoice.query', module: '发票', label: '待确认发票统计', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['进项发票待确认有几张'] },
  { id: 'finance.query', module: '财务', label: '应收应付/利润查询', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['逾期应收有多少'] },
  { id: 'tax_rebate.query', module: '退税', label: '退税待申报查询', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['退税待申报还有多少'] },
  { id: 'quote.estimate', module: '报价', label: '快速估价', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['星际卡牌 2000 套美金估价'] },
  { id: 'navigate', module: '导航', label: '打开任意页面', kind: 'navigate', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['打开进项发票'] },
  // 第二批：拆单 / 发货批次 / 发票财务
  { id: 'subcontract.create', module: '拆单', label: '新建拆单草稿（优先按商品整组外发，也可按配件拆；分配校验/超分配拒绝）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把游戏 A 整个外发给示例纸品厂 3000 套', '只把游戏 A 的卡牌外发给示例纸品厂 3000 套'] },
  { id: 'subcontract.update', module: '拆单', label: '调整草稿拆单（供应商/数量/预计交付）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把卡牌拆单数量改成 2500', '拆单预计交付改到下周五'] },
  { id: 'shipment.update', module: '发货', label: '修改发货批次（日期/物流/运单/数量）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把第一批发货运单号改成 SF123', '上一批发货日期改到明天'] },
  { id: 'shipment.delete', module: '发货', label: '删除发货批次（管理员，已关联单证/发票拒绝）', kind: 'delete', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['删除第二批发货'] },
  { id: 'shipment.query', module: '发货', label: '查发货批次进度', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['这个订单发了几批了'] },
  { id: 'invoice.explain', module: '发票', label: '待确认发票逐张说明匹配依据', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['待确认发票都是什么'] },
  { id: 'invoice.confirm', module: '发票', label: '确认待确认发票入账', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['确认纸张那张发票'] },
  { id: 'invoice.update_match', module: '发票', label: '发票改匹配订单/供应商、费用归类', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['无抬头那张记到运费物流', '把纸张发票改匹配到 BG-2026-001'] },
  { id: 'tax_rebate.update', module: '退税', label: '退税申报/到账登记', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['这单退税已申报', '退税到账 12000'] },
  { id: 'quote.convert', module: '报价', label: '报价转订单草稿', kind: 'create', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['把最新报价转成订单'] },
  // 第三批：客户供应商 / 字典 / 文件单证 / 订纸
  { id: 'customer.query', module: '客户供应商', label: '客户详情与订单历史', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下示例客户的详情', '客户一共有多少个'] },
  { id: 'customer.create', module: '客户供应商', label: '新建客户（重名提示疑似重复）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['新建客户示例贸易，编码 CUST-001，联系人张三'] },
  { id: 'customer.update', module: '客户供应商', label: '修改客户（联系人/电话/邮箱/地址/账期）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把示例客户联系人改成李四', '示例客户账期改成 45 天'] },
  { id: 'customer.archive', module: '客户供应商', label: '归档/恢复客户（管理员，未完订单警告）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['归档示例客户'] },
  { id: 'supplier.query', module: '客户供应商', label: '供应商详情与拆单历史', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['查一下示例纸品厂的详情'] },
  { id: 'supplier.create', module: '客户供应商', label: '新建供应商（重名/同税号提示疑似重复）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['新建供应商示例纸品厂，编码 SUP-001，类别纸品'] },
  { id: 'supplier.update', module: '客户供应商', label: '修改供应商（税号重点确认/联系人/账期）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把示例纸品厂税号改成 91310000EXAMPLE'] },
  { id: 'supplier.archive', module: '客户供应商', label: '归档/恢复供应商（管理员，未结拆单警告）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['归档示例纸品厂'] },
  { id: 'dictionary.query', module: '字典', label: '查字典（纸型/工艺等候选值）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['字典里有哪些卡牌纸型'] },
  { id: 'dictionary.update', module: '字典', label: '字典新增/改名/停用/恢复（管理员，被引用只停用不硬删）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['新增卡牌纸型 350g黑芯纸', '停用字典里的哑膜'] },
  { id: 'file.query', module: '文件单证', label: '查订单文件（按游戏/部件/类别）与缺失提醒', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['这个订单还缺什么文件', '查游戏 A 盒子的图稿'] },
  { id: 'file.update', module: '文件单证', label: '文件重命名/改类别/指派部件（整条版本链）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把文件 box.pdf 改名为 box-v2.pdf'] },
  { id: 'file.print_exemption', module: '文件单证', label: '部件确认无需印刷稿件/恢复需要印刷稿（确认卡执行，不再报缺稿）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['这个订单的棋子无需印刷稿件', '牛卡盒恢复需要印刷稿'] },
  { id: 'file.delete', module: '文件单证', label: '文件删除/恢复/版本回滚（管理员）', kind: 'delete', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['删除文件 old.pdf'] },
  { id: 'customs.generate', module: '文件单证', label: '生成出口六单证（管理员，按发货批次）', kind: 'generate', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['生成这个订单第一批的出口单证'] },
  { id: 'document.link', module: '文件单证', label: '拆单合同/供应商发票打印与导出入口', kind: 'export', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['打开这个订单的拆单合同'] },
  { id: 'paper_order.create', module: '订纸', label: '新建订纸工单（字典消歧）', kind: 'create', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['新建订纸工单，版名示例版，纸名双胶纸 300g，客户示例贸易'] },
  { id: 'paper_order.update', module: '订纸', label: '修改订纸工单（交期/数量/纸名）', kind: 'update', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['把订纸工单交期改到下周五'] },
  { id: 'paper_order.generate', module: '订纸', label: '为订单卡牌生成/补生成订纸草稿（历史优先/成本候选）', kind: 'generate', permission: 'staff', confirmTier: 'diff_confirm', connected: true, examples: ['给这个订单生成订纸工单', '补生成订纸工单'] },
  { id: 'paper_order.confirm', module: '订纸', label: '确认/下单/取消订纸工单（管理员）', kind: 'update', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['确认订纸工单 20261219-1', '把订纸工单标记已下单'] },
  // 第三批全覆盖核对顺手接通：报表导出 / 查询 / 设置查看
  { id: 'report.export', module: '报表', label: '导出应收应付/退税/利润报表与对账单（管理员）', kind: 'export', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['导出应收应付报表', '导出退税报表'] },
  { id: 'quote.query', module: '报价', label: '查报价列表', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['查一下最近的报价'] },
  { id: 'exchange_rate.query', module: '报价', label: '查汇率', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['现在汇率多少'] },
  { id: 'product.query', module: '商品库', label: '查客户商品与规格（商品身份层）', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['示例客户有哪些产品', '游戏 A 的规格是什么'] },
  { id: 'product_template.query', module: '配件模板', label: '查产品/配件模板', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['有哪些产品模板'] },
  { id: 'dieline_project.query', module: '刀线', label: '查刀线项目', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['有哪些刀线项目'] },
  { id: 'settings.query', module: '设置', label: '查提醒与文件必填设置', kind: 'query', permission: 'staff', confirmTier: 'direct', connected: true, examples: ['现在的提醒设置是什么'] },
  { id: 'audit.order_history', module: '审计', label: '查订单变更历史（谁改了什么，仅管理员）', kind: 'query', permission: 'admin', confirmTier: 'direct', connected: true, examples: ['这个订单最近谁改了什么', 'BG-2026-001 的变更记录'] },
  // 不经自然语言执行（诚实标注原因，AI 给出页面入口引导）
  { id: 'file.upload', module: '文件单证', label: '上传订单文件', kind: 'create', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '需在页面选择本地文件上传，AI 可定位到对应游戏/部件的上传位', examples: ['上传图稿'] },
  { id: 'invoice.upload_parse', module: '发票', label: '上传发票文件解析', kind: 'create', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '需上传发票 PDF/图片文件，在进项发票页上传解析', examples: ['上传这张发票'] },
  { id: 'assistant.file_import', module: '订单', label: '文件导入建单', kind: 'create', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '需上传 Excel/Word 等文件，在助手面板附件入口导入', examples: ['导入这个文件建单'] },
  { id: 'customs.edit', module: '文件单证', label: '出口单证字段修正/合同附件', kind: 'update', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '单证字段与合同附件需在单证页逐项校对后保存', examples: ['改报关单的 HS 编码'] },
  { id: 'invoice.supplier_upsert', module: '发票', label: '供应商开票信息维护', kind: 'update', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '开票抬头/税号需在发票页核对原件后保存', examples: ['维护供应商开票信息'] },
  { id: 'quote.update', module: '报价', label: '报价保存/状态/手工成本/汇率维护', kind: 'update', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '成本明细与汇率需在报价页核对后保存', examples: ['改一下报价成本'] },
  { id: 'finance.payment_delete', module: '财务', label: '收付款删除/恢复', kind: 'delete', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '涉及核销明细，需在应收应付页核对该笔记录后操作', examples: ['删除那笔收款'] },
  { id: 'tax_rebate.settings', module: '退税', label: '退税设置/税率维护', kind: 'update', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '税率与申报设置需在退税页核对后保存', examples: ['改退税率'] },
  { id: 'settings.update', module: '设置', label: '提醒天数/文件必填类别设置', kind: 'update', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '设置表单在控制台/订单文件页保存，AI 可查当前值并跳转', examples: ['改提醒天数'] },
  { id: 'die.import', module: '刀线', label: '刀模批量导入/单条维护', kind: 'create', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '批量导入需上传文件，单条维护在已有刀模页核对尺寸', examples: ['导入刀模'] },
  { id: 'dieline_project.manage', module: '刀线', label: '刀线项目保存/删除/校准', kind: 'update', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '项目编辑与工厂校准批准需在刀线工具画布内完成', examples: ['删除刀线项目'] },
  { id: 'paper_order.cancel', module: '订纸', label: '取消订纸工单（管理员确认卡）', kind: 'delete', permission: 'admin', confirmTier: 'admin_confirm', connected: true, examples: ['取消订纸工单'] },
  { id: 'subcontract.delete', module: '拆单', label: '删除拆单/推进拆单状态', kind: 'delete', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '现有系统只有拆单新建与草稿调整，无删除/状态推进路径', examples: ['删除拆单'] },
  { id: 'order.delete', module: '订单', label: '删除订单', kind: 'delete', permission: 'admin', confirmTier: 'direct', connected: false, pendingReason: '现有系统无订单删除路径，可推进到已取消/已关闭', examples: ['删除这个订单'] },
  { id: 'auth.account', module: '账号', label: '登录/注册/密码', kind: 'update', permission: 'staff', confirmTier: 'direct', connected: false, pendingReason: '账号与密码不经 AI 处理', examples: ['改密码'] },
] as const

export function findAiAction(id: string): AiActionDef | null {
  return AI_ACTION_REGISTRY.find((a) => a.id === id) ?? null
}

/** 权限门：staff 不能通过 AI 绕过 admin 动作；返回拒绝原因或 null */
export function aiActionPermissionDenial(action: AiActionDef, isAdmin: boolean): string | null {
  if (action.permission === 'admin' && !isAdmin) {
    return `「${action.label}」仅管理员可用，我不能为你操作。`
  }
  return null
}

export type AiCoverageGroup = { module: string; connected: AiActionDef[]; pending: AiActionDef[] }

export function aiCoverage(): AiCoverageGroup[] {
  const groups = new Map<string, AiCoverageGroup>()
  for (const action of AI_ACTION_REGISTRY) {
    const g = groups.get(action.module) ?? { module: action.module, connected: [], pending: [] }
    ;(action.connected ? g.connected : g.pending).push(action)
    groups.set(action.module, g)
  }
  return [...groups.values()]
}

export function isCoverageQuestion(text: string): boolean {
  return /你能做什么|能做什么|有什么功能|覆盖|能操控|可以做什么|功能清单/.test(text)
}

// ─── 相对日期解析（Asia/Shanghai 的 today 由服务端传入） ─────────────────────

function pad(n: number): string {
  return String(n).padStart(2, '0')
}
function fmt(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`
}
function addDays(today: string, delta: number): string {
  const base = new Date(`${today}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}
const WEEKDAY: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/**
 * 解析单个目标日期：ISO、明天/后天、本周X/下周X/周X、月底/下个月底、X月X日。
 * today 为 Asia/Shanghai 的 YYYY-MM-DD；解析不了返回 null（不猜）。
 */
export function parseTargetDate(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/)
  if (iso) {
    const [, y, m, d] = iso
    const date = fmt(Number(y), Number(m), Number(d))
    // 真实日期校验
    const check = new Date(`${date}T00:00:00Z`)
    return check.toISOString().slice(0, 10) === date ? date : null
  }
  if (/大后天/.test(text)) return addDays(today, 3)
  if (/后天/.test(text)) return addDays(today, 2)
  if (/明天|明日/.test(text)) return addDays(today, 1)
  if (/今天|今日/.test(text)) return today

  const [ty, tm] = today.split('-').map(Number)
  if (/下个?月末|下个?月底/.test(text)) {
    const last = new Date(Date.UTC(ty, tm + 1, 0))
    return last.toISOString().slice(0, 10)
  }
  if (/本月末|本月底|月末|月底/.test(text)) {
    const last = new Date(Date.UTC(ty, tm, 0))
    return last.toISOString().slice(0, 10)
  }
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/)
  if (md) {
    let year = ty
    let date = fmt(year, Number(md[1]), Number(md[2]))
    if (date < today) {
      year += 1
      date = fmt(year, Number(md[1]), Number(md[2]))
    }
    const check = new Date(`${date}T00:00:00Z`)
    return check.toISOString().slice(0, 10) === date ? date : null
  }
  const wd = text.match(/(下下周|下周|下星期|本周|这周|本星期|周|星期)\s*([一二三四五六日天])/)
  if (wd) {
    const target = WEEKDAY[wd[2]]
    const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay()
    let delta = (target - todayDow + 7) % 7
    if (/下下周/.test(wd[1])) delta += 14
    else if (/下周|下星期/.test(wd[1])) delta = delta === 0 ? 7 : delta + (delta <= 7 - ((todayDow + 6) % 7) - 1 ? 7 : 0) + (todayDow === 0 ? 0 : 0)
    // 下周X = 下一个自然周（周一起）的周X；本周X/周X = 本周该日（已过则顺延下周）
    if (/下周|下星期/.test(wd[1]) && !/下下周/.test(wd[1])) {
      const daysToNextMonday = ((8 - todayDow) % 7) || 7
      const offsetFromMonday = (target + 6) % 7
      delta = daysToNextMonday + offsetFromMonday
    }
    if (delta === 0 && !/本周|这周|本星期/.test(wd[1])) delta = 7
    return addDays(today, delta)
  }
  return null
}

// ─── 订单修改解析 ────────────────────────────────────────────────────────────

export type OrderModification = {
  expectedShipDate?: string | null
  totalSets?: number
  title?: string
  notes?: string
  poNumber?: string
  /** 部件规格：卡牌尺寸 / 盒子外尺寸（草稿订单才允许落库） */
  componentSpec?: { componentType: 'card' | 'box'; sizeMm: string }
}

const MODIFY_RE = /改成|改为|改到|修改|调整|变更|换成|设为|更新为|改一下|改/

export function isOrderModificationIntent(text: string): boolean {
  if (/推进|状态/.test(text) && !/出货|套数|标题|备注|尺寸/.test(text)) return false
  if (!MODIFY_RE.test(text)) return false
  return /预计出货|出货日|交货|交期|套数|标题|备注|PO|订单号备注|卡牌|盒子|尺寸/.test(text)
}

/** 解析订单修改指令；解析不出任何字段返回 null（不猜） */
export function parseOrderModification(text: string, today: string): OrderModification | null {
  const mod: OrderModification = {}

  if (/预计出货|出货日|交货|交期/.test(text)) {
    if (/清空|删掉|去掉/.test(text)) mod.expectedShipDate = null
    else {
      const date = parseTargetDate(text, today)
      if (date) mod.expectedShipDate = date
    }
  }

  const setsMatch = text.match(/套数\s*(?:改成|改为|调整为|换成|设为|改到)?\s*(\d[\d,]*)\s*套?/)
    ?? text.match(/(?:改成|改为|调整为|换成)\s*(\d[\d,]*)\s*套/)
  if (setsMatch && /套/.test(text)) {
    const n = Number(setsMatch[1].replace(/,/g, ''))
    if (Number.isInteger(n) && n > 0 && n <= 10_000_000) mod.totalSets = n
  }

  const titleMatch = text.match(/标题\s*(?:改成|改为|换成|设为)\s*[「『“"]?([^」』”"，,。；;]+)/)
  if (titleMatch) mod.title = titleMatch[1].trim().slice(0, 200)

  const notesMatch = text.match(/备注\s*(?:改成|改为|换成|设为|加上|添加|加)\s*[：:]?\s*[「『“"]?([^」』”"]+?)[」』”"]?\s*$/)
  if (notesMatch) mod.notes = notesMatch[1].trim().slice(0, 2000)

  const poMatch = text.match(/PO\s*(?:号|号码)?\s*(?:改成|改为|换成|设为)\s*([A-Za-z0-9][A-Za-z0-9\-_]*)/i)
  if (poMatch) mod.poNumber = poMatch[1].slice(0, 64)

  const cardSize = text.match(/卡牌[^，。；;]*?(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/)
  if (cardSize) {
    mod.componentSpec = { componentType: 'card', sizeMm: `${cardSize[1]} x ${cardSize[2]}` }
  } else {
    const boxSize = text.match(/盒子[^，。；;]*?(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/)
    if (boxSize) {
      mod.componentSpec = {
        componentType: 'box',
        sizeMm: `${boxSize[1]}x${boxSize[2]}x${boxSize[3]}`,
      }
    }
  }

  return Object.keys(mod).length > 0 ? mod : null
}

// ─── 刀线生成解析 ────────────────────────────────────────────────────────────

export type DielineRequest =
  | {
      kind: 'card'
      templateId: 'card'
      params: { widthMm: number; heightMm: number; radiusMm: number; bleedMm: number; safeMm: number }
      defaultsUsed: string[]
    }
  | {
      kind: 'tuck_end'
      templateId: 'tuck_end'
      params: {
        lengthMm: number
        widthMm: number
        heightMm: number
        thicknessMm: number
        glueFlapMm: number
        tongueMm: number
        tuckStyle: 'straight' | 'reverse'
      }
      defaultsUsed: string[]
    }
  | { kind: 'clarify'; question: string }
  | null

export function isDielineGenerateIntent(text: string): boolean {
  return /刀线|刀模/.test(text) && /生成|做|出|画|来一|给我/.test(text) && !/有刀模吗|查刀模|打开/.test(text)
}

/**
 * 解析刀线生成指令。两维尺寸默认卡牌（63×88 这类标准卡尺寸语境）；
 * 三维尺寸必须带盒型词（盒/反插/顺插）才生成双插盒，否则追问类型，不乱猜。
 */
export function parseDielineRequest(text: string): DielineRequest {
  if (!isDielineGenerateIntent(text)) return null
  const dims = text.match(
    /(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)(?:\s*[×xX*]\s*(\d+(?:\.\d+)?))?/,
  )
  const radiusMatch = text.match(/圆角\s*R?\s*(\d+(?:\.\d+)?)|R\s*(\d+(?:\.\d+)?)/i)
  const bleedMatch = text.match(/出血\s*(\d+(?:\.\d+)?)/)

  if (!dims) {
    return { kind: 'clarify', question: '要生成多大的刀线？例如「生成一个 63×88 的卡牌刀线」或「生成 66×91×22.5 反插卡牌盒刀线」。' }
  }
  const a = Number(dims[1])
  const b = Number(dims[2])
  const c = dims[3] ? Number(dims[3]) : null
  if (!(a > 0 && b > 0) || a > 2000 || b > 2000 || (c !== null && !(c > 0 && c <= 2000))) {
    return { kind: 'clarify', question: '尺寸看起来不合理（单位 mm），请核对后再说一次。' }
  }

  if (c !== null) {
    if (!/盒|反插|顺插|双插/.test(text)) {
      return {
        kind: 'clarify',
        question: `三维尺寸 ${a}×${b}×${c} 是哪种盒？目前自然语言可生成双插盒（顺插/反插），例如「生成 ${a}×${b}×${c} 反插卡牌盒刀线」；其他盒型请在刀线工具里选模板。`,
      }
    }
    const tuckStyle = /顺插/.test(text) ? 'straight' : 'reverse'
    const defaultsUsed: string[] = []
    if (!/顺插|反插/.test(text)) defaultsUsed.push('插法默认反插')
    defaultsUsed.push('粘口 14mm、插舌 17.6mm、纸厚 0.5mm 为默认工艺值，量产前待工艺确认')
    return {
      kind: 'tuck_end',
      templateId: 'tuck_end',
      params: {
        lengthMm: a,
        widthMm: b,
        heightMm: c,
        thicknessMm: 0.5,
        glueFlapMm: 14,
        tongueMm: 17.6,
        tuckStyle,
      },
      defaultsUsed,
    }
  }

  if (/盒/.test(text)) {
    return {
      kind: 'clarify',
      question: `盒子刀线需要长×宽×高三维尺寸，例如「生成 66×91×22.5 反插卡牌盒刀线」；${a}×${b} 两维我先按卡牌理解可以吗？`,
    }
  }
  const defaultsUsed: string[] = []
  const radiusMm = radiusMatch ? Number(radiusMatch[1] ?? radiusMatch[2]) : 3
  if (!radiusMatch) defaultsUsed.push('圆角默认 R3')
  const bleedMm = bleedMatch ? Number(bleedMatch[1]) : 3
  if (!bleedMatch) defaultsUsed.push('出血默认 3mm')
  defaultsUsed.push('安全区默认内缩 3mm')
  return {
    kind: 'card',
    templateId: 'card',
    params: { widthMm: a, heightMm: b, radiusMm, bleedMm, safeMm: 3 },
    defaultsUsed,
  }
}

// ─── 保存刀线到订单部件的匹配 ────────────────────────────────────────────────

export type BomItemLike = {
  id: string
  type: string
  alias?: string | null
  productName?: string | null
  productGroup?: string | null
  values?: Record<string, unknown> | null
  productSets?: number | null
}

export type ComponentMatch =
  | { ok: true; item: BomItemLike }
  | { ok: false; reason: string }

/**
 * 按模板类型 + 游戏名提示匹配订单 BOM 部件。
 * 匹配不唯一（多游戏/多同类部件）时拒绝并说明，绝不猜——按游戏/部件分离存放。
 */
export function matchOrderComponent(
  items: readonly BomItemLike[],
  templateId: 'card' | 'tuck_end',
  gameHint?: string | null,
): ComponentMatch {
  const wantType = templateId === 'card' ? 'card' : 'box'
  let candidates = items.filter((it) => it.type === wantType)
  const typeLabel = wantType === 'card' ? '卡牌' : '盒子'
  if (candidates.length === 0) {
    return { ok: false, reason: `该订单没有${typeLabel}部件，无法保存刀线到部件` }
  }
  if (gameHint) {
    const hint = gameHint.trim()
    const named = candidates.filter(
      (it) => it.productName?.includes(hint) || hint.includes(it.productName ?? ' '),
    )
    if (named.length > 0) candidates = named
  }
  if (candidates.length > 1) {
    const names = candidates
      .map((it) => `${it.productName ?? '未命名游戏'}·${it.alias ?? typeLabel}`)
      .join('、')
    return {
      ok: false,
      reason: `订单里有多个${typeLabel}部件（${names}），请指明游戏名再保存，避免存错部件`,
    }
  }
  return { ok: true, item: candidates[0] }
}

/** 从指令里抽游戏名提示：「给游戏 A 盒子生成刀线」「星港拓荒者的卡牌刀线」 */
export function extractGameHint(text: string): string | null {
  const m = text.match(/给\s*(.+?)\s*(?:的)?\s*(?:盒子|卡牌|刀线)/)
  if (!m) return null
  const hint = m[1].replace(/生成|做|出/g, '').trim()
  return hint.length >= 1 && hint.length <= 40 ? hint : null
}

// ─── 第二批：拆单 / 发货批次 / 发票财务 / 复制订单解析（纯逻辑） ─────────────

/** 候选消歧：指代不清先列候选追问，绝不乱猜 */
export type CandidatePick<T> =
  | { ok: true; item: T }
  | { ok: false; reason: 'none' | 'ambiguous'; candidates: T[] }

export function pickCandidate<T>(
  items: readonly T[],
  hint: string | null | undefined,
  labelOf: (item: T) => string,
): CandidatePick<T> {
  if (items.length === 0) return { ok: false, reason: 'none', candidates: [] }
  if (hint) {
    const h = hint.trim()
    const exact = items.filter((it) => labelOf(it) === h)
    if (exact.length === 1) return { ok: true, item: exact[0] }
    const partial = items.filter((it) => labelOf(it).includes(h) || h.includes(labelOf(it)))
    if (partial.length === 1) return { ok: true, item: partial[0] }
    if (partial.length > 1) return { ok: false, reason: 'ambiguous', candidates: partial }
  }
  if (items.length === 1) return { ok: true, item: items[0] }
  return { ok: false, reason: 'ambiguous', candidates: [...items] }
}

const COMPONENT_TYPE_HINTS: Array<{ type: string; label: string; re: RegExp }> = [
  { type: 'card', label: '卡牌', re: /卡牌|扑克牌/ },
  { type: 'box', label: '盒子', re: /盒子|外盒|卡盒|天地盒|双插盒/ },
  { type: 'manual', label: '说明书', re: /说明书|规则书|手册/ },
  { type: 'board', label: '版图', re: /版图|棋盘/ },
  { type: 'token', label: '指示物', re: /指示物|token|筹码/i },
  { type: 'dice', label: '骰子', re: /骰子/ },
  { type: 'insert', label: '内衬', re: /内衬|内托|吸塑/ },
]

export function parseComponentTypeHint(text: string): { type: string; label: string } | null {
  for (const h of COMPONENT_TYPE_HINTS) if (h.re.test(text)) return { type: h.type, label: h.label }
  return null
}

export type SubcontractCommand = {
  mode: 'create' | 'update'
  /** 拆分粒度：product=整商品外发（优先默认），component=只拆单个配件 */
  scope: 'product' | 'component'
  /** 商品名提示（整商品外发或配件所属商品），服务端在订单商品组里匹配 */
  productHint: string | null
  componentType: string | null
  componentLabel: string | null
  /** 分配数量（件/套口径与拆单 items 一致，服务端按 BOM 上限校验） */
  quantity: number | null
  /** 供应商名称提示（服务端在供应商库里匹配，匹配不唯一追问） */
  supplierHint: string | null
  expectedDelivery: string | null
  amount: number | null
}

export function isSubcontractIntent(text: string): boolean {
  return /拆单|子合同|外协分配|拆给|分配给|外发给|外发/.test(text) && !/查|多少|进度|列表/.test(text)
}

export function parseSubcontractCommand(text: string, today: string): SubcontractCommand {
  const comp = parseComponentTypeHint(text)
  const qty =
    text.match(/(?:数量|分配)\s*(?:改成|改为|调整为|换成|设为)?\s*(\d[\d,]*)/) ??
    text.match(/(\d[\d,]*)\s*(?:套|件|张|个)(?![\d])/)
  const supplier =
    text.match(/(?:拆给|分给|外发给|改给|换成|供应商改成|供应商换成)\s*([^\s，。；;、]{2,30}?)(?=\s*\d|\s*$|，。|；|、)/) ??
    text.match(/供应商\s*(?:是|为|改成|换成)\s*([^\s，。；;、]{2,30})/)
  const amountMatch = text.match(/金额\s*(?:改成|改为|设为)?\s*(\d[\d,]*(?:\.\d+)?)/)
  const isUpdate = /改|调整|换|变更/.test(text) && !/新建|新增|再拆|拆一单|拆给|外发/.test(text)
  // 商品名提示：「把 80s 整个外发…」「只把 80s 的卡牌外发…」「80s 外发给…」
  const productHint =
    text.match(/(?:把|将)\s*([^\s，。；;、]{1,40}?)\s*(?:整个|全部|整套|的|拆|外发|分给)/)?.[1] ??
    text.match(/^\s*([^\s，。；;、]{1,40}?)\s*(?:整个|全部|整套)?\s*(?:外发|拆单|拆给)/)?.[1] ??
    null
  const cleanedHint =
    productHint && !/卡牌|盒子|说明书|配件|部件|订单|这个|这单/.test(productHint)
      ? productHint.replace(/^(?:订单|这个订单|这单)/, '').trim() || null
      : null
  // 明说配件（卡牌/盒子…）或「只把…的 X」= 配件级；明说整个/全部/整套或
  // 只点商品名没点配件 = 商品级整组外发（优先默认）。
  const scope: SubcontractCommand['scope'] =
    comp && !/整个|全部|整套/.test(text) ? 'component' : 'product'
  return {
    mode: isUpdate ? 'update' : 'create',
    scope: isUpdate ? 'component' : scope,
    productHint: cleanedHint,
    componentType: comp?.type ?? null,
    componentLabel: comp?.label ?? null,
    quantity: qty ? Number(qty[1].replace(/,/g, '')) : null,
    supplierHint: supplier ? supplier[1].replace(/的$/, '').trim() : null,
    expectedDelivery: /预计交付|交付|交期/.test(text) ? parseTargetDate(text, today) : null,
    amount: amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : null,
  }
}

export type ShipmentUpdateCommand = {
  mode: 'update' | 'delete' | 'query'
  /** 第几批（1 起）；null = 未指明，服务端按候选消歧 */
  batchNo: number | null
  shipDate: string | null
  carrier: string | null
  trackingNo: string | null
  sets: number | null
}

export function isShipmentBatchIntent(text: string): boolean {
  if (/发货批次|第[一二三四五六七八九十\d]+批|上一批|这批|那批/.test(text)) return true
  return /发货/.test(text) && /改|删除|取消|运单|发了几批|几批发货/.test(text) && !/登记|发\s*\d/.test(text)
}

const BATCH_ORDINAL: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

export function parseShipmentUpdateCommand(text: string, today: string): ShipmentUpdateCommand {
  const batch = text.match(/第\s*(\d+|[一二两三四五六七八九十])\s*批/)
  const tracking = text.match(/运单号?\s*(?:改成|改为|换成|设为|是)?\s*([A-Za-z0-9][A-Za-z0-9\-]{3,})/)
  const carrier = text.match(/(海运|空运|快递|陆运|DHL|FedEx|UPS|TNT|EMS|顺丰|中通|圆通|韵达|德邦|货代)/i)
  const sets = text.match(/(?:数量|套数)\s*(?:改成|改为|调整为|换成)?\s*(\d[\d,]*)\s*套?/)
  return {
    mode: /删除|取消这批|作废这批/.test(text)
      ? 'delete'
      : /进度|几批|发了多少|查/.test(text) && !/改|删除/.test(text)
        ? 'query'
        : 'update',
    batchNo: batch
      ? /^\d+$/.test(batch[1])
        ? Number(batch[1])
        : (BATCH_ORDINAL[batch[1]] ?? null)
      : null,
    shipDate: /日期|发货日|出货日/.test(text) ? parseTargetDate(text, today) : null,
    carrier: carrier ? carrier[1] : null,
    trackingNo: tracking ? tracking[1] : null,
    sets: sets ? Number(sets[1].replace(/,/g, '')) : null,
  }
}

export const EXPENSE_CATEGORY_HINTS = [
  '办公用品', '运费物流', '差旅交通', '服务费', '房租水电', '设备耗材', '其他',
] as const

export type InvoiceCommand = {
  mode: 'explain' | 'confirm' | 'update_match'
  /** 发票指代提示：纸张/油墨/无抬头/发票号片段等 */
  hint: string | null
  expenseCategory: string | null
  /** 改匹配到的订单号提示 */
  targetOrderCode: string | null
  supplierHint: string | null
}

export function isInvoiceCommandIntent(text: string): boolean {
  return /发票/.test(text) && /确认|记到|归类|类别|改匹配|匹配到|都是什么|逐张|说明/.test(text) && !/待确认有几|待确认多少/.test(text)
}

export function parseInvoiceCommand(text: string): InvoiceCommand {
  const category =
    EXPENSE_CATEGORY_HINTS.find((c) => text.includes(c)) ??
    (/运费/.test(text) ? '运费物流' : /办公/.test(text) ? '办公用品' : /差旅|交通/.test(text) ? '差旅交通' : null)
  const orderCode = text.match(/(?:匹配到|改到|关联到|记到订单)\s*([A-Za-z]{1,4}[-_]?\d[\w-]*)/)
  const supplier = text.match(/供应商\s*(?:改成|换成|改为)\s*([^\s，。；;、]{2,30})/)
  const hintMatch = text.match(/(纸张|油墨|运费|打样|无抬头|费用|专票|普票)(?:那张|的)?发票?/)
  const mode: InvoiceCommand['mode'] =
    /都是什么|逐张|说明/.test(text) && !/确认这|确认那|确认纸|确认油|确认运|确认打|确认无/.test(text)
      ? 'explain'
      : category || orderCode || supplier || /改匹配|归类|记到/.test(text)
        ? 'update_match'
        : 'confirm'
  return {
    mode,
    hint: hintMatch ? hintMatch[1] : /无抬头/.test(text) ? '无抬头' : null,
    expenseCategory: category,
    targetOrderCode: orderCode ? orderCode[1].toUpperCase() : null,
    supplierHint: supplier ? supplier[1].trim() : null,
  }
}

export function isCopyOrderIntent(text: string): boolean {
  return /复制|再做一单|返单|照这个再/.test(text) && /订单|这单|这个|一单/.test(text)
}

export type TaxRebateCommand = {
  status: 'declared' | 'received' | 'reviewed' | null
  receivedAmountCents: number | null
  date: string | null
}

export function isTaxRebateUpdateIntent(text: string): boolean {
  return /退税/.test(text) && /已申报|申报了|到账|已到账|审核通过|登记退税/.test(text) && !/待申报|待到账|还有多少/.test(text)
}

export function parseTaxRebateCommand(text: string, today: string): TaxRebateCommand {
  const amount = text.match(/到账\s*(?:了)?\s*(\d[\d,]*(?:\.\d+)?)\s*(万)?/)
  return {
    status: /到账|已到/.test(text)
      ? 'received'
      : /审核/.test(text)
        ? 'reviewed'
        : /申报/.test(text)
          ? 'declared'
          : null,
    receivedAmountCents: amount
      ? Math.round(Number(amount[1].replace(/,/g, '')) * (amount[2] ? 10000 : 1) * 100)
      : null,
    date: parseTargetDate(text, today),
  }
}

export function isQuoteConvertIntent(text: string): boolean {
  return /报价/.test(text) && /转.*订单|转单|生成订单|建单/.test(text)
}

export function parseQuoteHint(text: string): string | null {
  const code = text.match(/\b(QT|QUOTE|BJ)[-_]?[A-Z0-9-]+\b/i)
  if (code) return code[0].toUpperCase()
  const game = text.match(/把\s*(.+?)\s*(?:的)?报价转/)
  return game ? game[1].trim().slice(0, 60) : null
}

// ─── 第三批：客户供应商 / 字典 / 文件单证 / 订纸解析（纯逻辑） ───────────────

export type PartyKind = 'customer' | 'supplier'

export type PartyFields = {
  code?: string
  name?: string
  contactPerson?: string
  phone?: string
  email?: string
  country?: string
  /** 客户账单地址（自由文本，存入 billing_address.line1） */
  address?: string
  notes?: string
  /** 供应商税号（敏感字段，确认卡重点展示） */
  taxRegistrationNo?: string
  /** 供应商类别（英文枚举，见 SUPPLIER_CATEGORIES） */
  category?: 'printing' | 'plastic' | 'wood' | 'metal' | 'paper' | 'assembly' | 'logistics' | 'other'
  rating?: number
  /** 账期天数（付款条款；管理员维护） */
  termsDays?: number
}

export type PartyCommand = {
  kind: PartyKind
  mode: 'create' | 'update' | 'archive' | 'restore' | 'query'
  /** 新建时解析出的名称；改/归档/查时为名称提示（服务端在库里匹配消歧） */
  nameHint: string | null
  fields: PartyFields
  /** 用户明说仍要新建（绕过重名/同税号疑似重复拦截，编码唯一仍由库校验） */
  forceCreate: boolean
}

const SUPPLIER_CATEGORY_HINTS: Array<{ value: NonNullable<PartyFields['category']>; re: RegExp }> = [
  { value: 'printing', re: /印刷厂|印刷/ },
  { value: 'plastic', re: /塑胶|吸塑|塑料/ },
  { value: 'wood', re: /木制品|木厂|木质/ },
  { value: 'metal', re: /金属|铁盒|五金/ },
  { value: 'paper', re: /纸品|纸厂|纸业/ },
  { value: 'assembly', re: /组装|包装厂/ },
  { value: 'logistics', re: /物流|货代|仓储/ },
  { value: 'other', re: /其他类别|类别其他/ },
]

export function parseSupplierCategoryHint(
  text: string,
): PartyFields['category'] | null {
  const scoped = text.match(/类别\s*(?:是|为|改成|换成)?\s*([^\s，。；;、]{2,10})/)
  const hay = scoped ? scoped[1] : text
  for (const h of SUPPLIER_CATEGORY_HINTS) if (h.re.test(hay)) return h.value
  return null
}

/** 抽取客户/供应商字段（联系人/电话/邮箱/税号/账期等）；无字段返回空对象 */
export function parsePartyFields(text: string): PartyFields {
  const f: PartyFields = {}
  const code = text.match(/(?:编码|代码|编号)\s*(?:是|为|改成|换成|:|：)?\s*([A-Za-z0-9][A-Za-z0-9\-_]{1,63})/)
  if (code) f.code = code[1]
  const contact = text.match(/联系人\s*(?:改成|改为|换成|是|为|:|：)?\s*([^\s，。；;、]{1,30})/)
  if (contact && !/改|电话|邮箱/.test(contact[1])) f.contactPerson = contact[1]
  const phone = text.match(/(?:电话|手机|联系方式)\s*(?:改成|改为|换成|是|为|:|：)?\s*(\+?[\d][\d\s\-]{5,24}\d)/)
  if (phone) f.phone = phone[1].replace(/\s+/g, '')
  const email = text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)
  if (email) f.email = email[0]
  const tax = text.match(/(?:税号|统一社会信用代码|纳税人识别号)\s*(?:改成|改为|换成|是|为|:|：)?\s*([A-Za-z0-9]{8,32})/)
  if (tax) f.taxRegistrationNo = tax[1].toUpperCase()
  const country = text.match(/国家\s*(?:改成|改为|换成|是|为|:|：)?\s*([^\s，。；;、]{1,30})/)
  if (country) f.country = country[1]
  const address = text.match(/(?:账单地址|地址)\s*(?:改成|改为|换成|是|为|:|：)\s*([^，。；;]+)/)
  if (address) f.address = address[1].trim().slice(0, 500)
  const terms = text.match(/(?:账期|付款条款|付款期)\s*(?:改成|改为|换成|是|为)?\s*(\d{1,3})\s*天/)
  if (terms) f.termsDays = Number(terms[1])
  const rating = text.match(/(?:评级|评分)\s*(?:改成|改为|换成|是|为)?\s*([1-5])\s*(?:星|分)?/)
  if (rating) f.rating = Number(rating[1])
  const notes = text.match(/备注\s*(?:改成|改为|换成|是|为|:|：)\s*([^，。；;]+)/)
  if (notes) f.notes = notes[1].trim().slice(0, 2000)
  const category = parseSupplierCategoryHint(text)
  if (category && /类别|分类/.test(text)) f.category = category
  const rename = text.match(/(?:改名为|改名成|名称改成|名称改为)\s*[「『“"]?([^\s，。；;、」』”"]{1,60})/)
  if (rename) f.name = rename[1].trim()
  return f
}

export function isPartyIntent(text: string): boolean {
  if (!/客户|供应商/.test(text)) return false
  // 订单/发货/应收应付语境不截胡（统计问法与财务问法走原有链）
  if (/订单|发货|出货|应收|应付|欠款|套/.test(text) && !/联系人|电话|邮箱|税号|账期|归档|恢复/.test(text)) {
    return false
  }
  return /新建|新增|创建|添加|归档|恢复|停用|启用|联系人|电话|邮箱|税号|账期|付款条款|地址|评级|类别|详情|有多少|几个|列表|查|改/.test(
    text,
  )
}

export function parsePartyCommand(text: string): PartyCommand | null {
  if (!isPartyIntent(text)) return null
  const kind: PartyKind = /供应商/.test(text) && !/客户/.test(text.replace(/供应商/g, '')) ? 'supplier' : /供应商/.test(text) && /新建供应商|新增供应商|归档供应商|恢复供应商|供应商.*(?:改|详情|税号)/.test(text) ? 'supplier' : 'customer'
  const fields = parsePartyFields(text)
  const isCreate = /新建|新增|创建|添加/.test(text) && !/订单|订纸|拆单/.test(text)
  const mode: PartyCommand['mode'] = isCreate
    ? 'create'
    : /归档|停用/.test(text) && !/恢复|启用/.test(text)
      ? 'archive'
      : /恢复|启用|取消归档/.test(text)
        ? 'restore'
        : Object.keys(fields).length > 0 || /改/.test(text)
          ? 'update'
          : 'query'
  let nameHint: string | null = null
  const quoted = text.match(/[「『“"]([^」』”"]{1,60})[」』”"]/)
  if (quoted) nameHint = quoted[1].trim()
  if (!nameHint && mode === 'create') {
    const m = text.match(
      /(?:新建|新增|创建|添加)(?:一个|一位|一家)?\s*(?:客户|供应商)\s*[：:]?\s*([^\s，。；;、]{2,60}?)(?=\s*(?:，|,|。|；|;|编码|代码|联系人|电话|邮箱|税号|类别|账期|国家|地址|备注|$))/,
    )
    if (m) nameHint = m[1].trim()
  }
  if (nameHint) fields.name = nameHint
  return {
    kind,
    mode,
    nameHint,
    fields,
    forceCreate: /仍要新建|确认新建|再建一个|新建另一个/.test(text),
  }
}

// ─── 字典 ────────────────────────────────────────────────────────────────────

export const DICTIONARY_GROUPS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: 'card.paperType', label: '卡牌纸型', re: /卡牌纸型|卡纸类型|牌纸/ },
  { key: 'card.finish', label: '卡牌工艺', re: /卡牌工艺|卡牌表面/ },
  { key: 'box.boxType', label: '盒型', re: /盒型|盒子类型/ },
  { key: 'box.outerPaper', label: '盒子外纸', re: /外纸/ },
  { key: 'box.innerCardboard', label: '芯纸/灰板', re: /芯纸|灰板/ },
  { key: 'box.finish', label: '盒子工艺', re: /盒子工艺|盒面工艺/ },
  { key: 'paper_order.paper_name', label: '订纸纸名', re: /订纸纸名|纸名/ },
  { key: 'paper_order.surface_treatment', label: '订纸表面处理', re: /表面处理/ },
  { key: 'accessory.kind_label', label: '配件类型', re: /配件类型/ },
  { key: 'product_name', label: '产品名', re: /产品名|游戏名/ },
  { key: 'card.paperType', label: '卡牌纸型', re: /纸型/ },
  { key: 'card.finish', label: '卡牌工艺', re: /工艺/ },
]

export function parseDictionaryGroupHint(text: string): { key: string; label: string } | null {
  const raw = text.match(/\b(card|box|paper_order|accessory)\.[\w]+\b/)
  if (raw) {
    const known = DICTIONARY_GROUPS.find((g) => g.key === raw[0])
    return { key: raw[0], label: known?.label ?? raw[0] }
  }
  for (const g of DICTIONARY_GROUPS) if (g.re.test(text)) return { key: g.key, label: g.label }
  return null
}

export type DictionaryCommand = {
  mode: 'create' | 'rename' | 'disable' | 'restore' | 'query'
  groupKey: string | null
  groupLabel: string | null
  value: string | null
  newValue: string | null
}

export function isDictionaryIntent(text: string): boolean {
  if (/字典/.test(text)) return true
  // 「新增卡牌纸型 X」这类不带字典二字的维护指令
  return /(新增|新建|添加|停用|恢复|启用)/.test(text) && parseDictionaryGroupHint(text) !== null && !/客户|供应商|订单|订纸工单/.test(text)
}

export function parseDictionaryCommand(text: string): DictionaryCommand {
  const group = parseDictionaryGroupHint(text)
  const mode: DictionaryCommand['mode'] = /停用|禁用|删除/.test(text)
    ? 'disable'
    : /恢复|启用/.test(text)
      ? 'restore'
      : /改名|改成|改为|重命名/.test(text)
        ? 'rename'
        : /新增|新建|添加|加一个/.test(text)
          ? 'create'
          : 'query'
  let value: string | null = null
  let newValue: string | null = null
  const quoted = [...text.matchAll(/[「『“"]([^」』”"]{1,80})[」』”"]/g)].map((m) => m[1].trim())
  if (quoted.length > 0) value = quoted[0]
  if (quoted.length > 1) newValue = quoted[1]
  if (!value && mode === 'create') {
    const m = text.match(
      /(?:新增|新建|添加|加一个)\s*(?:字典)?\s*(?:卡牌纸型|卡牌工艺|盒型|外纸|芯纸|灰板|盒子工艺|订纸纸名|纸名|表面处理|配件类型|纸型|工艺)?\s*[：:]?\s*([^\s，。；;、]{1,80})/,
    )
    if (m) value = m[1].replace(/^(?:值|候选)/, '').trim() || null
  }
  if (!value && (mode === 'disable' || mode === 'restore' || mode === 'rename')) {
    const m = text.match(/(?:停用|禁用|删除|恢复|启用|把)\s*(?:字典(?:里|中)?的?)?\s*([^\s，。；;、]{1,80}?)(?=\s*(?:改成|改为|重命名|$|，|。))/)
    if (m) value = m[1].replace(/^(?:字典里|字典中|字典)/, '').trim() || null
  }
  if (mode === 'rename' && !newValue) {
    const m = text.match(/(?:改成|改为|重命名为)\s*[「『“"]?([^\s，。；;、」』”"]{1,80})/)
    if (m) newValue = m[1].trim()
  }
  return {
    mode,
    groupKey: group?.key ?? null,
    groupLabel: group?.label ?? null,
    value,
    newValue,
  }
}

// ─── 订单文件 / 出口单证 ─────────────────────────────────────────────────────

export const ORDER_FILE_CATEGORY_HINTS: Array<{ value: string; label: string; re: RegExp }> = [
  { value: 'die', label: '刀模', re: /刀模|刀线文件/ },
  { value: 'artwork', label: '图稿', re: /图稿|设计稿|印刷文件/ },
  { value: 'sample_photo', label: '打样照片', re: /打样照片|样品照片|打样图/ },
  { value: 'customer_confirm', label: '客户确认', re: /客户确认/ },
  { value: 'contract', label: '合同', re: /合同文件|合同/ },
  { value: 'other', label: '其他', re: /其他文件|其它/ },
]

export function parseFileCategoryHint(text: string): { value: string; label: string } | null {
  for (const h of ORDER_FILE_CATEGORY_HINTS) if (h.re.test(text)) return { value: h.value, label: h.label }
  return null
}

export type FileCommand = {
  mode: 'query' | 'missing' | 'upload_guide' | 'rename' | 'recategorize' | 'assign' | 'delete' | 'restore' | 'rollback' | 'print_exemption'
  /** print_exemption 时：true=确认无需印刷稿，false=恢复需要印刷稿 */
  printExempt: boolean | null
  /** 文件名提示（服务端在订单文件里匹配消歧） */
  fileHint: string | null
  newFileName: string | null
  category: string | null
  categoryLabel: string | null
  componentType: string | null
  componentLabel: string | null
  gameHint: string | null
  version: number | null
}

export function isFileIntent(text: string): boolean {
  if (/出口单证|六单证|报关单/.test(text)) return false // 单证单独处理
  if (/刀线|刀模/.test(text) && /生成/.test(text)) return false // 刀线生成走第一批
  if (/无需印刷|不需要印刷|不用印刷|恢复需要印刷/.test(text)) return true
  return /文件|图稿|打样照片|客户确认/.test(text) &&
    /查|有哪些|缺|上传|改名|重命名|类别|指派|归到|移到|删除|恢复|回滚|版本/.test(text)
}

export function parseFileCommand(text: string): FileCommand {
  const category = parseFileCategoryHint(text)
  const comp = parseComponentTypeHint(text)
  const versionMatch = text.match(/v\s*(\d{1,3})/i)
  const mode: FileCommand['mode'] = /无需印刷|不需要印刷|不用印刷|恢复需要印刷/.test(text)
    ? 'print_exemption'
    : /上传/.test(text)
    ? 'upload_guide'
    : /还缺|缺什么|缺失|没上传|未上传/.test(text)
      ? 'missing'
      : /回滚/.test(text)
        ? 'rollback'
        : /恢复/.test(text)
          ? 'restore'
          : /删除|删掉/.test(text)
            ? 'delete'
            : /改名|重命名/.test(text)
              ? 'rename'
              : /指派|归到|移到|移回|未归属/.test(text)
                ? 'assign'
                : /类别|归类/.test(text) && /改|换|设/.test(text)
                  ? 'recategorize'
                  : 'query'
  const quoted = [...text.matchAll(/[「『“"]([^」』”"]{1,120})[」』”"]/g)].map((m) => m[1].trim())
  let fileHint: string | null = quoted[0] ?? null
  let newFileName: string | null = quoted[1] ?? null
  if (!fileHint) {
    const named = text.match(/([\w\-.]+\.(?:pdf|ai|eps|psd|png|jpe?g|webp|svg|dxf|zip|docx?|xlsx?|txt|json))/i)
    if (named) fileHint = named[1]
  }
  if (mode === 'rename') {
    const m = text.match(/(?:改名为|改名成|重命名为|改成)\s*[「『“"]?([^\s，。；;、」』”"]{1,120})/)
    if (m && !newFileName) newFileName = m[1].trim()
    if (fileHint && newFileName === fileHint) newFileName = null
  }
  return {
    mode,
    printExempt: mode === 'print_exemption' ? !/恢复需要印刷/.test(text) : null,
    fileHint,
    newFileName,
    category: category?.value ?? null,
    categoryLabel: category?.label ?? null,
    componentType: comp?.type ?? null,
    componentLabel: comp?.label ?? null,
    gameHint: extractGameHint(text),
    version: versionMatch ? Number(versionMatch[1]) : null,
  }
}

export type CustomsCommand = {
  mode: 'generate' | 'export' | 'query'
  batchNo: number | null
  regenerate: boolean
}

export function isCustomsIntent(text: string): boolean {
  return /出口单证|六单证|报关单|出口文件/.test(text) && /生成|导出|下载|查|打开|做/.test(text)
}

export function parseCustomsCommand(text: string, today: string): CustomsCommand {
  const ship = parseShipmentUpdateCommand(text, today)
  return {
    mode: /导出|下载/.test(text) && !/生成/.test(text) ? 'export' : /查|打开/.test(text) && !/生成|导出/.test(text) ? 'query' : 'generate',
    batchNo: ship.batchNo,
    regenerate: /重新生成|重新做|覆盖|刷新单证/.test(text),
  }
}

/** 出口六单证清单（与单证页 print/documents 的 DocKind 对齐） */
export const CUSTOMS_DOCUMENT_LABELS = [
  '出口报关单',
  'INVOICE（商业发票）',
  'CONTRACT（销售合同）',
  '代理报关委托书',
  'PACKING LIST（装箱单）',
  '代理出口委托书',
] as const

// ─── 订纸工单 ────────────────────────────────────────────────────────────────

export type PaperOrderCommand = {
  mode: 'create' | 'update' | 'query' | 'cancel'
  /** 工单编号或版名提示（修改/查询定位） */
  codeHint: string | null
  plateName: string | null
  paperName: string | null
  paperWeightGsm: number | null
  customerHint: string | null
  deliveryDate: string | null
  paperTotal: number | null
  printQuantity: string | null
  sheetSize: string | null
  surfaceTreatment: string | null
  colorCount: number | null
  frontPlates: number | null
  backPlates: number | null
}

export function isPaperOrderIntent(text: string): boolean {
  if (/订纸|纸单/.test(text)) return true
  return false
}

export function parsePaperOrderCommand(text: string, today: string): PaperOrderCommand {
  const mode: PaperOrderCommand['mode'] = /取消|删除|作废/.test(text)
    ? 'cancel'
    : /新建|新增|创建|下单|订一|来一/.test(text)
      ? 'create'
      : /改|调整|修改|延期/.test(text)
        ? 'update'
        : 'query'
  const code = text.match(/\b(20\d{6}-\d{1,4})\b/)
  const plate = text.match(/版名\s*(?:是|为|:|：)?\s*[「『“"]?([^\s，。；;、」』”"]{1,80})/)
  const paper = text.match(/(?:纸名|纸型|纸张)\s*(?:改成|改为|是|为|:|：)?\s*[「『“"]?([^\s，。；;、」』”"]{1,80})/)
  const weight = text.match(/(\d{2,4})\s*(?:g|克)(?![a-z])/i)
  const customer = text.match(/客户\s*(?:是|为|:|：)?\s*[「『“"]?([^\s，。；;、」』”"]{1,60})/)
  const total = text.match(/(?:纸张总数|总张数|订纸数量|数量)\s*(?:改成|改为|是|为)?\s*(\d[\d,]*)\s*(?:张)?/)
  const printQty = text.match(/(?:印数|印刷数量)\s*(?:是|为)?\s*(\d[\d,]*\s*(?:张|印)?)/)
  const sheet = text.match(/(?:开纸|纸张规格|规格|尺寸)\s*(?:是|为|:|：)?\s*(\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?(?:mm|cm)?)/)
  const surface = text.match(/(?:表面处理|工艺)\s*(?:是|为|:|：)?\s*([^\s，。；;、]{1,40})/)
  const colors = text.match(/(\d{1,2})\s*色/)
  const front = text.match(/正版\s*(\d{1,3})\s*(?:块|版)?/)
  const back = text.match(/反版\s*(\d{1,3})\s*(?:块|版)?/)
  return {
    mode,
    codeHint: code ? code[1] : null,
    plateName: plate ? plate[1].trim() : null,
    paperName: paper ? paper[1].replace(/\d{2,4}\s*(?:g|克)$/i, '').trim() || null : null,
    paperWeightGsm: weight ? Number(weight[1]) : null,
    customerHint: customer ? customer[1].trim() : null,
    deliveryDate: /交期|预计到货|到货|交付/.test(text) ? parseTargetDate(text, today) : null,
    paperTotal: total ? Number(total[1].replace(/,/g, '')) : null,
    printQuantity: printQty ? printQty[1].trim() : null,
    sheetSize: sheet ? sheet[1].replace(/\s+/g, '') : null,
    surfaceTreatment: surface ? surface[1].trim() : null,
    colorCount: colors ? Number(colors[1]) : null,
    frontPlates: front ? Number(front[1]) : null,
    backPlates: back ? Number(back[1]) : null,
  }
}

// ─── 报表导出 / 查询类顺手接通 ───────────────────────────────────────────────

export type ReportExportKind = 'ar_ap' | 'tax_rebate' | 'profit' | 'statement'

export function parseReportExportIntent(text: string): ReportExportKind | null {
  if (!/导出|下载/.test(text)) return null
  if (/对账单/.test(text)) return 'statement'
  if (/退税/.test(text)) return 'tax_rebate'
  if (/利润/.test(text)) return 'profit'
  if (/应收|应付|账款|财务报表/.test(text)) return 'ar_ap'
  return null
}

export type MiscQueryKind =
  | 'quote_list'
  | 'exchange_rate'
  | 'product_template'
  | 'product_library'
  | 'dieline_project'
  | 'settings'
  | 'subcontract_document'
  | 'supplier_invoice_document'

export function parseMiscQueryIntent(text: string): MiscQueryKind | null {
  if (/汇率/.test(text) && /查|多少|现在|当前/.test(text)) return 'exchange_rate'
  if (/(产品|配件)模板/.test(text) && /查|有哪些|列表/.test(text)) return 'product_template'
  if (/有哪些产品|产品列表|商品库|产品库/.test(text)) return 'product_library'
  if (/的规格是什么|规格有哪些|查.+的规格/.test(text) && !/订单|多少/.test(text)) return 'product_library'
  if (/刀线项目/.test(text) && /查|有哪些|列表/.test(text)) return 'dieline_project'
  if (/(提醒设置|文件必填|必填类别|当前设置)/.test(text)) return 'settings'
  if (/拆单合同|子合同打印|拆单打印/.test(text)) return 'subcontract_document'
  if (/供应商发票/.test(text) && /打开|打印|导出|查/.test(text)) return 'supplier_invoice_document'
  if (/报价/.test(text) && /查|列表|最近|有哪些/.test(text) && !/估价|转/.test(text)) return 'quote_list'
  return null
}
