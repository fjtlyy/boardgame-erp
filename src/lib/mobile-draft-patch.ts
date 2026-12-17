import type { SmartParseResult } from './smart-order-entry'

/**
 * 手机端多轮对话增量修改建单草稿（纯函数，不碰 DB，可单测）。
 *
 * 当会话中存在未确认的建单草稿（hasActiveDraft=true）且用户输入类似
 * 「客户是 ABC Games」「改成 3000 套」「预计出货下月 20 号」「金额 8500 美金」
 * 的补全/修改指令时，保留已有 BOM 配件并增量更新对应字段。
 */

const NON_PATCH_PREFIX_RE =
  /^(查|看|列出|打开|进入|去|跳转|前往|把\s*(?:BG|ORD|PO|SO|O|第)|给\s*(?:BG|ORD|PO|SO|O|第)|收到|付给|登记|新建|创建|生成|录入)/i
const NON_PATCH_TOPIC_RE = /逾期|退税|发票|利润|估价|订纸|纸单|子合同|发货情况|详情|全貌/

const PATCH_PATTERNS: RegExp[] = [
  /^(?:客户(?:是|改成|改为|换成|选)?[:：\s]*.+|给.+客户)$/,
  /客户(?:改成|改为|换成|是)/,
  /(?:套数|数量)?(?:改成|改为|换成|调整为|加到|减到)\s*\d+(?:,\d{3})*\s*套/,
  /^\d+(?:,\d{3})*\s*套$/,
  /(?:金额|总价|总金额)(?:改成|改为|换成|是)?\s*(?:USD|CNY|RMB|EUR|GBP|HKD|[$€£¥])?\s*[\d,]+/i,
  /(?:预计)?(?:出货|交货|交期)(?:日|日期)?(?:改成|改为|推迟到|提前到|是)?\s*(?:20\d{2}-\d{2}-\d{2}|(?:下个?|本|这个?)月\s*\d{1,2}\s*[号日])/,
  /(?:PO|单号|标题|商品名)(?:改成|改为|换成|是)[:：\s]*.+/i,
]

export function isDraftPatchIntent(rawText: string, hasActiveDraft: boolean): boolean {
  if (!hasActiveDraft) return false
  const text = rawText.trim()
  if (!text) return false
  if (NON_PATCH_PREFIX_RE.test(text) || NON_PATCH_TOPIC_RE.test(text)) return false
  return PATCH_PATTERNS.some((re) => re.test(text))
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function parsePatchShipDate(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)
  if (iso) return iso[1]

  const cnDate = text.match(/(下个?月|下月|这个?月|本月)\s*(\d{1,2})\s*[号日]/)
  if (!cnDate) return null
  const [y, m] = today.split('-').map(Number)
  if (!y || !m) return null
  const day = Number(cnDate[2])
  if (!Number.isInteger(day) || day < 1 || day > 31) return null
  const monthOffset = /下/.test(cnDate[1]) ? 1 : 0
  const target = new Date(Date.UTC(y, m - 1 + monthOffset, day))
  // 防止 2 月 30 号等溢出到下个月
  const expectedMonth = (m - 1 + monthOffset) % 12
  if (target.getUTCMonth() !== expectedMonth) return null
  return `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}-${pad(target.getUTCDate())}`
}

export function applyDraftPatch(
  draft: SmartParseResult,
  rawText: string,
  customers: Array<{ id: string; code: string; name: string }>,
  today: string,
): { draft: SmartParseResult; changes: string[]; warnings: string[] } {
  const text = rawText.trim()
  const next: SmartParseResult = structuredClone(draft)
  const changes: string[] = []
  const warnings: string[] = []

  // 1) 客户补全/替换
  const hasCustomerCue = /客户/.test(text) || customers.some((c) => c.name.length >= 2 && text.includes(c.name))
  if (hasCustomerCue) {
    const sorted = [...customers].sort((a, b) => b.name.length - a.name.length)
    const matched =
      sorted.find((c) => c.name.length >= 2 && text.includes(c.name)) ??
      sorted.find((c) => c.code.length >= 2 && text.toUpperCase().includes(c.code.toUpperCase()))
    if (matched) {
      next.fields.customerId = matched.id
      next.fields.customerNameHint = matched.name
      next.sources.customerId = '多轮对话补全'
      changes.push(`客户 → ${matched.name}`)
    } else if (/客户(?:是|改成|改为|换成|选)?[:：\s]*(.+)/.test(text)) {
      const hint = text
        .replace(/^.*客户(?:是|改成|改为|换成|选)?[:：\s]*/, '')
        .replace(/[，。！？、].*$/, '')
        .trim()
      if (hint) {
        next.fields.customerId = null
        next.fields.customerNameHint = hint
        warnings.push(`未在已有客户中匹配到「${hint}」，请核对客户名称或行内点选`)
      }
    }
  }

  // 2) 套数修改
  const setsMatch = text.match(/(\d+(?:,\d{3})*)\s*套/)
  if (setsMatch) {
    const sets = Number(setsMatch[1].replace(/,/g, ''))
    if (Number.isInteger(sets) && sets > 0) {
      next.fields.sets = sets
      next.sources.sets = '多轮对话修改'
      if (next.products.length === 1) {
        next.products[0].sets = sets
        if (next.product) next.product.sets = sets
      } else if (next.products.length === 0 && next.product) {
        next.product.sets = sets
      }
      changes.push(`套数 → ${sets.toLocaleString()} 套`)
    }
  }

  // 3) 金额与币种修改
  const amtMatch =
    text.match(/(?:金额|总价|总金额)\s*(?:改成|改为|换成|是)?\s*(USD|CNY|RMB|EUR|GBP|HKD|[$€£¥])?\s*([\d,]+(?:\.\d{1,2})?)/i) ??
    text.match(/(USD|CNY|RMB|EUR|GBP|HKD|[$€£¥])\s*([\d,]+(?:\.\d{1,2})?)/i)
  if (amtMatch) {
    const curToken = (amtMatch[1] ?? '').toUpperCase()
    const amount = Number(amtMatch[2].replace(/,/g, ''))
    if (Number.isFinite(amount) && amount >= 0) {
      if (curToken === '$' || curToken === 'USD') next.fields.currency = 'USD'
      else if (curToken === '¥' || curToken === 'CNY' || curToken === 'RMB') next.fields.currency = 'CNY'
      else if (curToken === '€' || curToken === 'EUR') next.fields.currency = 'EUR'
      else if (curToken === '£' || curToken === 'GBP') next.fields.currency = 'GBP'
      else if (curToken === 'HKD') next.fields.currency = 'HKD'
      else if (/美金|美元/.test(text)) next.fields.currency = 'USD'
      else if (/人民币|元|块/.test(text)) next.fields.currency = 'CNY'
      next.fields.totalAmount = amount
      next.sources.totalAmount = '多轮对话修改'
      changes.push(`金额 → ${next.fields.currency ?? 'USD'} ${amount.toLocaleString()}`)
    }
  }

  // 4) 预计出货日修改
  if (/出货|交货|交期|\b20\d{2}-\d{2}-\d{2}\b/.test(text)) {
    const shipDate = parsePatchShipDate(text, today)
    if (shipDate) {
      next.fields.expectedShipDate = shipDate
      next.sources.expectedShipDate = '多轮对话修改'
      changes.push(`预计出货 → ${shipDate}`)
    }
  }

  // 5) PO 号 / 标题修改
  const poMatch = text.match(/(?:PO|单号)\s*(?:改成|改为|换成|是)?[:：\s]*([A-Za-z0-9_-]{2,64})/i)
  if (poMatch) {
    next.fields.poNumber = poMatch[1]
    next.sources.poNumber = '多轮对话修改'
    changes.push(`PO → ${poMatch[1]}`)
  }
  const titleMatch = text.match(/(?:标题|商品名)\s*(?:改成|改为|换成|是)[:：\s]*(.+)/)
  if (titleMatch) {
    const newTitle = titleMatch[1].trim().slice(0, 200)
    if (newTitle) {
      const oldTitle = next.fields.title
      next.fields.title = newTitle
      next.fields.productName = newTitle
      if (next.products.length === 1 && (!next.products[0].name || next.products[0].name === oldTitle)) {
        next.products[0].name = newTitle
        if (next.product) next.product.name = newTitle
      }
      next.sources.title = '多轮对话修改'
      changes.push(`标题 → ${newTitle}`)
    }
  }

  if (warnings.length > 0) {
    next.warnings = [...new Set([...next.warnings, ...warnings])]
  }
  return { draft: next, changes, warnings }
}
