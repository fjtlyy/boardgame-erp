/**
 * 发票合同的规范化与 HTML 渲染（纯函数，无 DB / 会话依赖，便于单测）。
 * 安全约定：合同金额、供需方、确认字段一律服务端生成/重算，
 * 合同 HTML 只由这里生成且字段全部转义，不接受客户端传入的 HTML。
 */

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

type ContractLine = {
  spec: string
  productName: string
  quantity: number
  unit: string
  unitPriceIncTax: number
  lineTotal: number
}

const DEFAULT_CONTRACT_CLAUSES = [
  '二、商品质量标准：供方按出口产品标准进行制造。',
  '三、商品定价条款：商品定价，供需双方商定按以上单价确定价格。如因原料、材料、生产条件发生变化，需要动产品要求，应经供需双方协商，否则，造成损失由违约方承担经济责任。',
  '四、包装方式及标准：按需方提供的尺码，由供方无偿提供出口包装物（料）',
  '五、交货方式：工厂装箱',
  '1.交货时间：20天，货工厂装箱。',
  '2.运输方式：需方安排运输车辆，供方安排装车贴标',
  '六、验收标准，方法及提出异议期限：大货完成后通知安排验货，验货通过后方可发货。',
  '七、付款日期及结算方式：发票后30天内付清全款。',
  '八、其他约定事项：',
]

export function renderContractHtml(contract: Record<string, unknown>): string {
  // 简单 HTML（打印页用）；复杂排版由前端预览承担
  const title = String(contract.title ?? '出口产品供需合同')
  const demand = (contract.demandSide ?? {}) as Record<string, unknown>
  const supply = (contract.supplySide ?? {}) as Record<string, unknown>
  const contractNo = String(contract.contractNo ?? '')
  const signedAt = String(contract.signedAt ?? '')
  const lines = Array.isArray(contract.lines) ? (contract.lines as Record<string, unknown>[]) : []
  const total = Number(contract.totalAmount ?? 0) || 0
  const clauses = Array.isArray(contract.clauses) ? (contract.clauses as unknown[]) : []

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const rows = lines
    .map((ln) => {
      const spec = esc(String(ln.spec ?? ''))
      const productName = esc(String(ln.productName ?? ''))
      const qty = esc(String(ln.quantity ?? ''))
      const unit = esc(String(ln.unit ?? ''))
      const up = esc(String(ln.unitPriceIncTax ?? ''))
      const lt = esc(String(ln.lineTotal ?? ''))
      return `<tr>
  <td>${spec}</td><td></td><td>${productName}</td>
  <td style="text-align:right">${qty}</td>
  <td>${unit}</td>
  <td style="text-align:right">${up}</td>
  <td style="text-align:right">${lt}</td>
</tr>`
    })
    .join('')

  const clauseHtml = clauses
    .map((c) => `<div style="margin-top:6px">${esc(String(c))}</div>`)
    .join('')

  return `
<div style="font-family: ui-sans-serif, system-ui; color:#111">
  <div style="text-align:center;font-size:20px;font-weight:700;margin-bottom:12px">${esc(title)}</div>
  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:10px">
    <div>需方：${esc(String(demand.name ?? ''))}</div>
    <div>合同编号：${esc(contractNo)}</div>
  </div>
  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:10px">
    <div>供方：${esc(String(supply.name ?? ''))}</div>
    <div>签订时间：${esc(signedAt)}</div>
  </div>
  <div style="font-size:12px;margin:10px 0">供需双方本着平等互利、协商一致的原则，签订本合同，以资双方信守执行。</div>
  <div style="border:1px solid #333">
    <table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead>
        <tr>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:left">产品名称、种类、规格</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px">图片</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:left">产品名称</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:right">数量</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px">单位</th>
          <th style="border-bottom:1px solid #333;border-right:1px solid #333;padding:6px;text-align:right">单价（含税）</th>
          <th style="border-bottom:1px solid #333;padding:6px;text-align:right">总金额</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
        <tr>
          <td colspan="6" style="border-top:1px solid #333;border-right:1px solid #333;padding:6px;text-align:center">总计：</td>
          <td style="border-top:1px solid #333;padding:6px;text-align:right">${esc(total.toFixed(2))}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div style="margin-top:10px;font-size:12px">${clauseHtml}</div>
</div>
  `.trim()
}

/**
 * 把客户端/库里存的合同 JSON 规范化为服务端可信版本：
 * - 只保留描述性字段：合同编号、签订时间、每行规格/品名、条款文本；
 * - 供需方、行数量/单价/行小计、总金额全部以发票数据为准重算；
 * - confirmedAt 由调用方决定（保存时为服务端时间戳，读取旧数据时保留原值）。
 * 这样客户端伪造 totalAmount / 行金额 / 供需方都不会进入合同。
 */
export function normalizeContractJson(input: {
  client: Record<string, unknown> | null | undefined
  buyerName: string
  supplierName: string
  supplierCode: string
  signedAtFallback: string
  lines: Array<{ itemName: string; unit: string | null; quantity: number; unitPrice: number }>
  total: number
  confirmedAt: string | null
  confirmedBy: string | null
  defaultClauses: boolean
}): Record<string, unknown> {
  const client = input.client ?? {}
  const clientLines = Array.isArray(client.lines) ? (client.lines as Record<string, unknown>[]) : []
  const text = (v: unknown, max: number, fallback = '') =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback

  const lines: ContractLine[] = input.lines.map((ln, i) => {
    const cl = clientLines[i] ?? {}
    return {
      spec: text(cl.spec, 200, ln.itemName),
      productName: text(cl.productName, 200, ln.itemName),
      quantity: ln.quantity,
      unit: (ln.unit ?? '').trim() || '件',
      unitPriceIncTax: ln.unitPrice,
      lineTotal: round2(ln.quantity * ln.unitPrice),
    }
  })

  const clauses = Array.isArray(client.clauses)
    ? (client.clauses as unknown[])
        .filter((c): c is string => typeof c === 'string')
        .slice(0, 50)
        .map((c) => c.slice(0, 1000))
    : input.defaultClauses
      ? DEFAULT_CONTRACT_CLAUSES
      : []

  return {
    version: 1,
    title: '出口产品供需合同',
    demandSide: { name: input.buyerName },
    supplySide: { name: input.supplierName, code: input.supplierCode },
    contractNo: text(client.contractNo, 100),
    signedAt: text(client.signedAt, 32, input.signedAtFallback),
    lines,
    totalAmount: input.total,
    clauses,
    confirmedAt: input.confirmedAt,
    confirmedBy: input.confirmedBy,
  }
}
