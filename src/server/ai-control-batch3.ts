import 'server-only'

import { parseOrderReference, type AiActionProposal } from '@/lib/ai-actions'
import {
  CUSTOMS_DOCUMENT_LABELS,
  isCustomsIntent,
  isDictionaryIntent,
  isFileIntent,
  isPaperOrderIntent,
  isPartyIntent,
  parseCustomsCommand,
  parseDictionaryCommand,
  parseFileCommand,
  parseMiscQueryIntent,
  parsePaperOrderCommand,
  parsePartyCommand,
  parseReportExportIntent,
  pickCandidate,
  type PartyFields,
  type PartyKind,
} from '@/lib/ai-control'
import { query } from '@/lib/db'
import { ORDER_FILE_CATEGORY_LABELS } from '@/lib/order-files'
import { scopeOptionsFromBom } from '@/lib/order-file-scope'
import { normalizeProductName } from '@/lib/product-identity'
import { componentSummary } from '@/lib/smart-order-entry'
import { ORDER_STATUS_LABELS, type OrderStatus } from '@/lib/order-status-workflow'

import { loadArAp } from './ar-ap'
import { listCustomers, type Customer } from './customers'
import { getCustomsDeclaration } from './customs-declarations'
import type { AssistantReply } from './dashboard-assistant'
import { getDeliveryReminderSettings } from './dashboard'
import { listDictionaryAll } from './dictionary'
import { listDielineProjects } from './dieline-projects'
import {
  getOrderFileSettings,
  listOrderFiles,
  listPrintExemptions,
  missingComponentLabelsForOrder,
  type OrderFileRow,
} from './order-files'
import { getOrder, listOrders, type OrderDetail } from './orders'
import {
  listPaperOrders,
  listPaperTypes,
  resolveCustomerByPlateName,
  type PaperOrder,
} from './paper-orders'
import { listCustomerProducts, listProductTemplates } from './products'
import { listExchangeRates, listQuotes } from './quote-profit'
import { SUPPLIER_CATEGORY_LABEL, type Supplier } from './supplier-meta'
import { listSuppliers } from './suppliers'
import { wantsCancelledPaperOrders } from '@/lib/paper-order-list-filter'

/**
 * AI 全覆盖第三批指令处理：客户供应商 / 字典 / 文件单证 / 订纸 +
 * 全覆盖核对顺手接通的报表导出与查询类。
 * 只生成确认卡（AiActionProposal）或只读说明，绝不直接写库；
 * 执行在 mobile-actions 统一执行器，复用现有服务端逻辑与权限。
 * 指代不清先列候选追问，不乱猜；统计问法不截胡（见入口守卫）。
 */

type Ctx = {
  text: string
  today: string
  isAdmin: boolean
  contextOrderId: string | null
  lastOrders?: Array<{ id: string; code: string; title: string; customerName: string }>
  contextLabels: string[]
}

function reply(
  partial: Partial<AssistantReply> & Pick<AssistantReply, 'intent' | 'message'>,
  ctx: Ctx,
): AssistantReply {
  return {
    engine: 'rule',
    filterLabels: [],
    orders: [],
    orderTotal: 0,
    orderFilter: null,
    draft: null,
    actionProposal: null,
    navHref: null,
    navLabel: null,
    summaryLines: [],
    links: [],
    examples: [],
    warnings: [],
    dieline: null,
    ...partial,
    contextLabels: ctx.contextLabels,
  }
}

async function resolveOrder(ctx: Ctx): Promise<OrderDetail | null> {
  if (ctx.contextOrderId) return getOrder(ctx.contextOrderId)
  const ref = parseOrderReference(ctx.text, ctx.lastOrders ?? [])
  if (!ref) return null
  if (ref.kind === 'id') return getOrder(ref.orderId)
  const found = await listOrders({ keyword: ref.code })
  const hit = found.find((o) => o.code.toUpperCase() === ref.code.toUpperCase())
  return hit ? getOrder(hit.id) : null
}

function needOrder(ctx: Ctx, intent: AssistantReply['intent'], what: string): AssistantReply {
  return reply(
    {
      intent,
      message: `请指明${what}属于哪个订单：在订单详情页打开 AI 可省略订单号，或带上订单号再说一次。`,
      links: [{ href: '/orders', label: '去订单列表' }],
    },
    ctx,
  )
}

function ambiguous(
  ctx: Ctx,
  intent: AssistantReply['intent'],
  what: string,
  labels: string[],
): AssistantReply {
  return reply(
    {
      intent,
      message: `有多个${what}，我不猜，请指明是哪一个：`,
      summaryLines: labels.slice(0, 10).map((l, i) => `${i + 1}. ${l}`),
    },
    ctx,
  )
}

function adminDenied(ctx: Ctx, intent: AssistantReply['intent'], what: string): AssistantReply {
  return reply({ intent, message: `「${what}」仅管理员可用，我不能为你操作。` }, ctx)
}

const fmt = (n: number) => n.toLocaleString('zh-CN')

// ─── 客户 / 供应商 ───────────────────────────────────────────────────────────

type PartyRow = {
  id: string
  code: string
  name: string
  contactPerson: string | null
  phone: string | null
  email: string | null
  country: string | null
  notes: string | null
  active: boolean
  taxRegistrationNo: string | null
  category: string | null
  rating: number | null
  address: string | null
}

function customerToParty(c: Customer): PartyRow {
  const addr = c.billingAddress as { line1?: unknown }
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    contactPerson: c.contactPerson,
    phone: c.phone,
    email: c.email,
    country: c.country,
    notes: c.notes,
    active: c.active,
    taxRegistrationNo: null,
    category: null,
    rating: null,
    address: typeof addr?.line1 === 'string' ? addr.line1 : null,
  }
}

function supplierToParty(s: Supplier): PartyRow {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    contactPerson: s.contactPerson,
    phone: s.phone,
    email: s.email,
    country: s.country,
    notes: s.notes,
    active: s.active,
    taxRegistrationNo: s.taxRegistrationNo,
    category: s.category,
    rating: s.rating,
    address: null,
  }
}

async function loadParties(kind: PartyKind): Promise<PartyRow[]> {
  return kind === 'customer'
    ? (await listCustomers({ activeOnly: false })).map(customerToParty)
    : (await listSuppliers({ activeOnly: false })).map(supplierToParty)
}

const partyLabel = (kind: PartyKind) => (kind === 'customer' ? '客户' : '供应商')

/** 在原话里找被点名的往来单位（名称/编码出现即命中，最长优先）；找不到再用提示消歧 */
function findPartyInText(parties: PartyRow[], text: string, hint: string | null) {
  const named = parties
    .filter((p) => text.includes(p.name) || text.toUpperCase().includes(p.code.toUpperCase()))
    .sort((a, b) => b.name.length - a.name.length)
  if (named.length > 0) {
    const top = named.filter((p) => p.name.length === named[0].name.length)
    return top.length === 1
      ? { ok: true as const, item: top[0] }
      : { ok: false as const, reason: 'ambiguous' as const, candidates: top }
  }
  return pickCandidate(parties, hint, (p) => p.name)
}

async function currentTermsDays(kind: PartyKind, id: string): Promise<number | null> {
  const table = kind === 'customer' ? 'erp.customers' : 'erp.suppliers'
  try {
    const r = await query<{ payment_terms_days: number }>(
      `SELECT payment_terms_days FROM ${table} WHERE id = $1`,
      [id],
    )
    return r.rows[0]?.payment_terms_days ?? null
  } catch {
    return null
  }
}

const FIELD_LABELS: Record<keyof PartyFields, string> = {
  code: '编码',
  name: '名称',
  contactPerson: '联系人',
  phone: '电话',
  email: '邮箱',
  country: '国家',
  address: '账单地址',
  notes: '备注',
  taxRegistrationNo: '⚠ 税号（敏感，请重点核对）',
  category: '类别',
  rating: '评级',
  termsDays: '账期（付款条款）',
}

function partyFieldValue(kind: PartyKind, party: PartyRow | null, key: keyof PartyFields): string {
  if (!party) return '（新建）'
  switch (key) {
    case 'code':
      return party.code
    case 'name':
      return party.name
    case 'contactPerson':
      return party.contactPerson ?? '未填'
    case 'phone':
      return party.phone ?? '未填'
    case 'email':
      return party.email ?? '未填'
    case 'country':
      return party.country ?? '未填'
    case 'address':
      return party.address ?? '未填'
    case 'notes':
      return party.notes ?? '未填'
    case 'taxRegistrationNo':
      return party.taxRegistrationNo ?? '未填'
    case 'category':
      return party.category
        ? (SUPPLIER_CATEGORY_LABEL[party.category as keyof typeof SUPPLIER_CATEGORY_LABEL] ??
          party.category)
        : '未填'
    case 'rating':
      return party.rating ? `${party.rating} 星` : '未填'
    case 'termsDays':
      return '见账期'
    default:
      return kind === 'customer' ? '' : ''
  }
}

function partyDiff(
  kind: PartyKind,
  party: PartyRow | null,
  fields: PartyFields,
  termsBefore: number | null,
) {
  return (Object.keys(fields) as Array<keyof PartyFields>)
    .filter((k) => fields[k] !== undefined)
    .slice(0, 12)
    .map((k) => ({
      label: FIELD_LABELS[k],
      before:
        k === 'termsDays'
          ? termsBefore === null
            ? '未读到'
            : `${termsBefore} 天`
          : partyFieldValue(kind, party, k),
      after:
        k === 'category'
          ? (SUPPLIER_CATEGORY_LABEL[fields.category as keyof typeof SUPPLIER_CATEGORY_LABEL] ??
            String(fields.category))
          : k === 'termsDays'
            ? `${fields.termsDays} 天`
            : k === 'rating'
              ? `${fields.rating} 星`
              : String(fields[k]),
    }))
}

async function partyHistoryLines(kind: PartyKind, party: PartyRow): Promise<string[]> {
  const lines: string[] = []
  if (kind === 'customer') {
    const r = await query<{ code: string; title: string; status: string; total_sets: number }>(
      `SELECT code, title, status::text, total_sets FROM erp.orders
       WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 8`,
      [party.id],
    )
    const total = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM erp.orders WHERE customer_id = $1`,
      [party.id],
    )
    lines.push(`历史订单共 ${total.rows[0]?.n ?? 0} 单${r.rows.length ? '，最近：' : ''}`)
    for (const o of r.rows) {
      lines.push(
        `${o.code} · ${o.title} · ${fmt(o.total_sets)} 套 · ${ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status}`,
      )
    }
  } else {
    const r = await query<{ code: string; status: string; order_code: string }>(
      `SELECT sc.code, sc.status::text, o.code AS order_code
       FROM erp.sub_contracts sc JOIN erp.orders o ON o.id = sc.order_id
       WHERE sc.supplier_id = $1 ORDER BY sc.created_at DESC LIMIT 8`,
      [party.id],
    )
    const total = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM erp.sub_contracts WHERE supplier_id = $1`,
      [party.id],
    )
    lines.push(`历史拆单共 ${total.rows[0]?.n ?? 0} 张${r.rows.length ? '，最近：' : ''}`)
    for (const sc of r.rows) lines.push(`${sc.code}（订单 ${sc.order_code}）· ${sc.status}`)
  }
  return lines
}

/** 归档前检查：未完订单/拆单 + 未结款（管理员口径），警告进确认卡 */
async function archiveWarnings(kind: PartyKind, party: PartyRow): Promise<string[]> {
  const warnings: string[] = []
  if (kind === 'customer') {
    const r = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM erp.orders
       WHERE customer_id = $1
         AND status NOT IN ('order_archived', 'closed', 'cancelled', 'merged')`,
      [party.id],
    )
    const open = Number(r.rows[0]?.n ?? 0)
    if (open > 0) warnings.push(`⚠ 该客户还有 ${open} 单未完结订单，归档后新建订单将选不到它`)
  } else {
    const r = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM erp.sub_contracts
       WHERE supplier_id = $1 AND status::text NOT IN ('completed', 'cancelled', 'closed')`,
      [party.id],
    )
    const open = Number(r.rows[0]?.n ?? 0)
    if (open > 0) warnings.push(`⚠ 该供应商还有 ${open} 张未完结拆单，归档后新建拆单将选不到它`)
  }
  try {
    const arAp = await loadArAp('order')
    const items = (kind === 'customer' ? arAp.receivableItems : arAp.payableItems).filter(
      (it) => it.partyId === party.id && it.balanceCents > 0,
    )
    if (items.length > 0) {
      const byCurrency = new Map<string, number>()
      for (const it of items) {
        byCurrency.set(it.currency, (byCurrency.get(it.currency) ?? 0) + it.balanceCents)
      }
      const amounts = [...byCurrency.entries()]
        .map(([cur, cents]) => `${cur} ${(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`)
        .join('、')
      warnings.push(
        `⚠ 还有 ${items.length} 笔未结${kind === 'customer' ? '应收' : '应付'}合计 ${amounts}，归档不会删除账款记录`,
      )
    }
  } catch {
    warnings.push('未结款检查未能完成，请归档前在应收应付页再核对一遍')
  }
  return warnings
}

async function buildPartyReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parsePartyCommand(ctx.text)
  if (!cmd) return reply({ intent: 'party', message: '没听懂这句客户/供应商指令，请换个说法。' }, ctx)
  const label = partyLabel(cmd.kind)
  const parties = await loadParties(cmd.kind)

  if (cmd.mode === 'query' && (/有多少|几个|列表|全部/.test(ctx.text) || /^(查|看|打开)?(客户|供应商)(列表)?$/.test(ctx.text.trim())) && !findPartyInText(parties, ctx.text, cmd.nameHint).ok) {
    const active = parties.filter((p) => p.active)
    return reply(
      {
        intent: 'party',
        message: `共有 ${label} ${parties.length} 家（启用 ${active.length} 家，归档 ${parties.length - active.length} 家）：`,
        summaryLines: active
          .slice(0, 10)
          .map((p) => `${p.code} · ${p.name}${p.contactPerson ? ` · 联系人 ${p.contactPerson}` : ''}`),
        links: [{ href: cmd.kind === 'customer' ? '/customers' : '/suppliers', label: `打开${label}列表` }],
      },
      ctx,
    )
  }

  if (cmd.mode === 'create') {
    const fields = { ...cmd.fields }
    // 现有字段口径：客户无税号/类别/评级，供应商无账单地址，不展示不保存
    if (cmd.kind === 'customer') {
      delete fields.taxRegistrationNo
      delete fields.category
      delete fields.rating
    } else {
      delete fields.address
    }
    const missing: string[] = []
    if (!fields.name) missing.push(`${label}名称`)
    if (!fields.code) missing.push(`${label}编码（内部标识，必填）`)
    if (cmd.kind === 'supplier' && !fields.category) {
      missing.push('供应商类别（印刷厂/纸品/塑胶/木制品/金属/组装/物流/其他）')
    }
    // 疑似重复：重名 / 同税号 / 同编码先拦下，不乱建
    if (!cmd.forceCreate && fields.name) {
      const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()
      const dupes = parties.filter(
        (p) =>
          norm(p.name) === norm(fields.name!) ||
          (fields.taxRegistrationNo &&
            p.taxRegistrationNo &&
            p.taxRegistrationNo.toUpperCase() === fields.taxRegistrationNo.toUpperCase()) ||
          (fields.code && p.code.toUpperCase() === fields.code.toUpperCase()),
      )
      if (dupes.length > 0) {
        return reply(
          {
            intent: 'party',
            message: `疑似重复：库里已有同名/同税号/同编码的${label}，我先不建。请核对是不是同一家；确要新建另一家，请带「仍要新建」再说一次（编码仍须不同）。`,
            summaryLines: dupes.map(
              (p) =>
                `${p.code} · ${p.name}${p.taxRegistrationNo ? ` · 税号 ${p.taxRegistrationNo}` : ''}${p.active ? '' : '（已归档）'}`,
            ),
            links: [{ href: cmd.kind === 'customer' ? '/customers' : '/suppliers', label: `打开${label}列表核对` }],
          },
          ctx,
        )
      }
    }
    const adminOnly = fields.termsDays !== undefined
    if (adminOnly && !ctx.isAdmin) return adminDenied(ctx, 'party', '账期维护')
    const proposal: AiActionProposal = {
      type: 'create_party',
      title: `新建${label} · ${fields.name ?? '待补名称'}`,
      summary: `新建${label}「${fields.name ?? ''}」，确认后才保存`,
      diff: partyDiff(cmd.kind, null, fields, null),
      adminOnly,
      missing,
      payload:
        missing.length === 0
          ? {
              partyKind: cmd.kind,
              partyId: null,
              partyName: fields.name!,
              fields,
              originalText: ctx.text.slice(0, 2000),
              expectedBefore: null,
            }
          : null,
    }
    return reply(
      {
        intent: 'party',
        message:
          missing.length === 0
            ? `已准备新建${label}，请核对确认卡${fields.taxRegistrationNo ? '（税号为敏感字段，请重点核对）' : ''}，点「允许」才保存。`
            : `新建${label}还缺：${missing.join('、')}。补齐后再说一次，例如「新建${label}示例${cmd.kind === 'customer' ? '贸易，编码 CUST-001，联系人张三' : '纸品厂，编码 SUP-001，类别纸品'}」。`,
        actionProposal: proposal,
        links: [{ href: cmd.kind === 'customer' ? '/customers' : '/suppliers', label: `打开${label}列表` }],
      },
      ctx,
    )
  }

  // 改 / 归档 / 恢复 / 查详情：先定位往来单位
  const pick = findPartyInText(parties, ctx.text, cmd.nameHint)
  if (!pick.ok) {
    if (pick.reason === 'none') {
      return reply(
        {
          intent: 'party',
          message: `没找到你说的${label}，请带上${label}全名或编码再说一次。`,
          links: [{ href: cmd.kind === 'customer' ? '/customers' : '/suppliers', label: `打开${label}列表` }],
        },
        ctx,
      )
    }
    return ambiguous(ctx, 'party', label, pick.candidates.map((p) => `${p.code} · ${p.name}`))
  }
  const party = pick.item

  if (cmd.mode === 'query') {
    const terms = ctx.isAdmin ? await currentTermsDays(cmd.kind, party.id) : null
    const lines = [
      `${party.code} · ${party.name}${party.active ? '' : '（已归档）'}`,
      party.category
        ? `类别 ${SUPPLIER_CATEGORY_LABEL[party.category as keyof typeof SUPPLIER_CATEGORY_LABEL] ?? party.category}${party.rating ? ` · 评级 ${party.rating} 星` : ''}`
        : '',
      `联系人 ${party.contactPerson ?? '未填'} · 电话 ${party.phone ?? '未填'} · 邮箱 ${party.email ?? '未填'}`,
      party.taxRegistrationNo ? `税号 ${party.taxRegistrationNo}` : '',
      party.country ? `国家 ${party.country}` : '',
      party.address ? `账单地址 ${party.address}` : '',
      terms !== null ? `账期 ${terms} 天` : '',
      party.notes ? `备注 ${party.notes}` : '',
      ...(await partyHistoryLines(cmd.kind, party)),
    ].filter(Boolean)
    return reply(
      {
        intent: 'party',
        message: `${label}「${party.name}」详情与历史：`,
        summaryLines: lines,
        links: [{ href: cmd.kind === 'customer' ? '/customers' : '/suppliers', label: `打开${label}列表` }],
      },
      ctx,
    )
  }

  if (cmd.mode === 'archive' || cmd.mode === 'restore') {
    if (!ctx.isAdmin) return adminDenied(ctx, 'party', `${label}归档/恢复`)
    const targetActive = cmd.mode === 'restore'
    if (party.active === targetActive) {
      return reply(
        { intent: 'party', message: `${label}「${party.name}」已经是${targetActive ? '启用' : '归档'}状态，无需重复操作。` },
        ctx,
      )
    }
    const warnings = targetActive ? [] : await archiveWarnings(cmd.kind, party)
    const proposal: AiActionProposal = {
      type: 'archive_party',
      title: `${targetActive ? '恢复' : '归档'}${label} · ${party.name}`,
      summary: `${targetActive ? '恢复启用' : '归档'}${label}「${party.name}」（${party.code}）`,
      diff: [
        { label: '状态', before: party.active ? '启用' : '已归档', after: targetActive ? '启用' : '归档' },
        ...warnings.map((w) => ({ label: '警告', before: null, after: w })),
      ].slice(0, 12),
      adminOnly: true,
      missing: [],
      payload: {
        partyKind: cmd.kind,
        partyId: party.id,
        partyName: party.name,
        active: targetActive,
        warnings,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore: { active: party.active },
      },
    }
    return reply(
      {
        intent: 'party',
        message: warnings.length
          ? `归档前检查发现需要注意的事项（见确认卡警告），确认无误再点「允许」。`
          : `已准备${targetActive ? '恢复' : '归档'}${label}「${party.name}」，请核对确认卡。`,
        actionProposal: proposal,
        warnings,
      },
      ctx,
    )
  }

  // update
  const fields = { ...cmd.fields }
  if (fields.name === party.name) delete fields.name
  if (cmd.kind === 'customer') {
    delete fields.taxRegistrationNo
    delete fields.category
    delete fields.rating
  } else {
    delete fields.address
  }
  if (Object.keys(fields).length === 0) {
    return reply(
      {
        intent: 'party',
        message: `想改${label}「${party.name}」的什么？例如「把${party.name}联系人改成李四」「${party.name}电话改成 13800000000」${cmd.kind === 'supplier' ? '「税号改成…」' : ''}「账期改成 45 天」。`,
      },
      ctx,
    )
  }
  // 改税号/编码时查与他人冲突
  if (fields.taxRegistrationNo || fields.code || fields.name) {
    const clash = parties.find(
      (p) =>
        p.id !== party.id &&
        ((fields.taxRegistrationNo &&
          p.taxRegistrationNo?.toUpperCase() === fields.taxRegistrationNo.toUpperCase()) ||
          (fields.code && p.code.toUpperCase() === fields.code.toUpperCase()) ||
          (fields.name && p.name.replace(/\s+/g, '') === fields.name.replace(/\s+/g, ''))),
    )
    if (clash) {
      return reply(
        {
          intent: 'party',
          message: `⚠ 要改的${fields.taxRegistrationNo ? '税号' : fields.code ? '编码' : '名称'}与另一家${label}「${clash.name}」（${clash.code}）相同，我先不改，请核对是不是同一家。`,
        },
        ctx,
      )
    }
  }
  const adminOnly = fields.termsDays !== undefined
  if (adminOnly && !ctx.isAdmin) return adminDenied(ctx, 'party', '账期维护')
  const termsBefore = fields.termsDays !== undefined ? await currentTermsDays(cmd.kind, party.id) : null
  const proposal: AiActionProposal = {
    type: 'update_party',
    title: `修改${label} · ${party.name}`,
    summary: `修改${label}「${party.name}」（${party.code}）`,
    diff: partyDiff(cmd.kind, party, fields, termsBefore),
    adminOnly,
    missing: [],
    payload: {
      partyKind: cmd.kind,
      partyId: party.id,
      partyName: party.name,
      fields,
      originalText: ctx.text.slice(0, 2000),
      expectedBefore: {
        name: party.name,
        code: party.code,
        contactPerson: party.contactPerson,
        phone: party.phone,
        email: party.email,
        taxRegistrationNo: party.taxRegistrationNo,
        active: party.active,
      },
    },
  }
  return reply(
    {
      intent: 'party',
      message: `已准备修改${label}「${party.name}」${fields.taxRegistrationNo ? '（⚠ 含税号变更，请重点核对新旧税号）' : ''}，请核对确认卡，点「允许」才保存。`,
      actionProposal: proposal,
    },
    ctx,
  )
}

// ─── 字典 ────────────────────────────────────────────────────────────────────

async function buildDictionaryReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parseDictionaryCommand(ctx.text)
  if (!cmd.groupKey || !cmd.groupLabel) {
    return reply(
      {
        intent: 'dictionary',
        message:
          '请指明哪个字典组：卡牌纸型、卡牌工艺、盒型、外纸、芯纸/灰板、盒子工艺、订纸纸名、表面处理、配件类型、产品名。例如「字典里有哪些卡牌纸型」「新增卡牌纸型 350g黑芯纸」。',
      },
      ctx,
    )
  }
  const entries = await listDictionaryAll(cmd.groupKey)

  if (cmd.mode === 'query') {
    const active = entries.filter((e) => e.active)
    const disabled = entries.filter((e) => !e.active)
    return reply(
      {
        intent: 'dictionary',
        message: `字典「${cmd.groupLabel}」共 ${entries.length} 个值（启用 ${active.length} 个${disabled.length ? `，停用 ${disabled.length} 个` : ''}）：`,
        summaryLines: [
          ...active.slice(0, 15).map((e) => `${e.value}（用过 ${e.usageCount} 次）`),
          ...disabled.slice(0, 5).map((e) => `${e.value}（已停用，用过 ${e.usageCount} 次）`),
        ],
      },
      ctx,
    )
  }

  if (!ctx.isAdmin) return adminDenied(ctx, 'dictionary', '字典维护')
  if (!cmd.value) {
    return reply(
      {
        intent: 'dictionary',
        message: `请给出要${{ create: '新增', rename: '改名', disable: '停用', restore: '恢复' }[cmd.mode]}的字典值，例如「新增${cmd.groupLabel} 350g黑芯纸」。`,
        summaryLines: entries.slice(0, 10).map((e) => `${e.value}${e.active ? '' : '（已停用）'}`),
      },
      ctx,
    )
  }
  const existing =
    entries.find((e) => e.value.toLowerCase() === cmd.value!.toLowerCase()) ?? null
  if (cmd.mode !== 'create' && !existing) {
    const partial = entries.filter((e) => e.value.includes(cmd.value!) || cmd.value!.includes(e.value))
    if (partial.length !== 1) {
      return reply(
        {
          intent: 'dictionary',
          message: `字典「${cmd.groupLabel}」里没有「${cmd.value}」${partial.length ? '，相近的有：' : '。'}`,
          summaryLines: partial.slice(0, 10).map((e) => e.value),
        },
        ctx,
      )
    }
  }
  const target = existing ?? entries.find((e) => e.value.includes(cmd.value!)) ?? null
  const value = target?.value ?? cmd.value
  if (cmd.mode === 'create' && target?.active) {
    return reply(
      { intent: 'dictionary', message: `字典「${cmd.groupLabel}」里已有「${target.value}」（用过 ${target.usageCount} 次），无需重复新增。` },
      ctx,
    )
  }
  if (cmd.mode === 'disable' && target && !target.active) {
    return reply({ intent: 'dictionary', message: `「${target.value}」已经停用。` }, ctx)
  }
  if (cmd.mode === 'restore' && target?.active) {
    return reply({ intent: 'dictionary', message: `「${target.value}」已经是启用状态。` }, ctx)
  }
  if (cmd.mode === 'rename' && !cmd.newValue) {
    return reply(
      { intent: 'dictionary', message: `把「${value}」改成什么？例如「把字典里的「${value}」改成「新值」」。` },
      ctx,
    )
  }
  const modeLabel = { create: '新增', rename: '改名', disable: '停用', restore: '恢复' }[cmd.mode]
  const warnings: string[] = []
  if (cmd.mode === 'disable' && target && target.usageCount > 0) {
    warnings.push(
      `⚠ 「${target.value}」已被现有数据引用（用过 ${target.usageCount} 次）：只停用不硬删，历史单据不受影响，之后表单候选里不再出现`,
    )
  }
  if (cmd.mode === 'rename') {
    warnings.push('⚠ 改名只改字典候选值，历史单据里已存的旧文本不会回写')
  }
  if (cmd.mode === 'create' && target && !target.active) {
    warnings.push(`「${target.value}」此前已停用，本次将恢复启用`)
  }
  const proposal: AiActionProposal = {
    type: 'update_dictionary',
    title: `字典${modeLabel} · ${cmd.groupLabel}`,
    summary: `${modeLabel}字典「${cmd.groupLabel}」的值「${value}」${cmd.newValue ? ` →「${cmd.newValue}」` : ''}`,
    diff: [
      { label: '字典组', before: null, after: cmd.groupLabel },
      {
        label: '值',
        before: target ? `${target.value}（${target.active ? '启用' : '已停用'}，用过 ${target.usageCount} 次）` : '不存在',
        after:
          cmd.mode === 'rename'
            ? (cmd.newValue ?? '')
            : cmd.mode === 'disable'
              ? `${value}（停用）`
              : `${value}（启用）`,
      },
      ...warnings.map((w) => ({ label: '警告', before: null, after: w })),
    ].slice(0, 12),
    adminOnly: true,
    missing: [],
    payload: {
      mode: cmd.mode,
      groupKey: cmd.groupKey,
      groupLabel: cmd.groupLabel,
      value,
      newValue: cmd.mode === 'rename' ? cmd.newValue : null,
      originalText: ctx.text.slice(0, 2000),
      expectedBefore: {
        exists: Boolean(target),
        active: target?.active ?? false,
        usageCount: target?.usageCount ?? 0,
      },
    },
  }
  return reply(
    {
      intent: 'dictionary',
      message: `已准备${modeLabel}字典值，请核对确认卡，点「允许」才保存。`,
      actionProposal: proposal,
      warnings,
    },
    ctx,
  )
}

// ─── 订单文件 ────────────────────────────────────────────────────────────────

function fileLine(f: OrderFileRow): string {
  const scope = [f.productName, f.componentLabel].filter(Boolean).join('·') || '整单/未归属'
  return `${scope} · ${ORDER_FILE_CATEGORY_LABELS[f.category]} · ${f.fileName} v${f.version}${f.isReference ? '（引用）' : ''}`
}

function pickFile(files: OrderFileRow[], hint: string | null, category: string | null) {
  let pool = files
  if (category) pool = pool.filter((f) => f.category === category)
  if (hint) {
    const exact = pool.filter((f) => f.fileName.toLowerCase() === hint.toLowerCase())
    if (exact.length === 1) return { ok: true as const, item: exact[0] }
    const partial = pool.filter(
      (f) =>
        f.fileName.toLowerCase().includes(hint.toLowerCase()) ||
        (f.componentLabel ?? '').includes(hint) ||
        (f.productName ?? '').includes(hint),
    )
    if (partial.length === 1) return { ok: true as const, item: partial[0] }
    if (partial.length > 1) return { ok: false as const, reason: 'ambiguous' as const, candidates: partial }
    return { ok: false as const, reason: 'none' as const, candidates: [] as OrderFileRow[] }
  }
  if (pool.length === 1) return { ok: true as const, item: pool[0] }
  return {
    ok: false as const,
    reason: pool.length === 0 ? ('none' as const) : ('ambiguous' as const),
    candidates: pool,
  }
}

async function buildFileReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parseFileCommand(ctx.text)
  const order = await resolveOrder(ctx)
  if (!order) return needOrder(ctx, 'order_file', '文件')
  const orderLink = { href: `/orders/${order.id}`, label: `打开订单 ${order.code}（文件区）` }

  // 部件「无需印刷稿件」确认/撤销：定位部件生成确认卡，点允许才执行，不直接写库
  if (cmd.mode === 'print_exemption') {
    const options = scopeOptionsFromBom(order.components.items)
    const pool = cmd.gameHint
      ? options.filter((o) => (o.productName ?? '').includes(cmd.gameHint!))
      : options
    const hits = pool.filter(
      (o) =>
        ctx.text.includes(o.label.replace(/（.*）$/, '')) ||
        (cmd.componentLabel != null && o.label.includes(cmd.componentLabel)) ||
        (cmd.componentType != null && o.componentType === cmd.componentType),
    )
    const unique = [...new Map(hits.map((o) => [o.componentId, o])).values()]
    if (unique.length !== 1) {
      return reply(
        {
          intent: 'order_file',
          message:
            unique.length === 0
              ? `没定位到要确认的部件，请带上部件名再说一次，例如「${order.code} 的棋子无需印刷稿件」。该订单部件：${options.map((o) => `${o.productName ?? '未命名游戏'}·${o.label}`).join('、')}`
              : `有 ${unique.length} 个部件都符合，请指明游戏名再说一次：${unique.map((o) => `${o.productName ?? '未命名游戏'}·${o.label}`).join('、')}`,
          links: [orderLink],
        },
        ctx,
      )
    }
    const option = unique[0]
    const exempt = cmd.printExempt !== false
    const exemptions = await listPrintExemptions(order.id)
    const already = exemptions.some((e) => e.componentId === option.componentId)
    if (exempt === already) {
      return reply(
        {
          intent: 'order_file',
          message: exempt
            ? `「${option.productName ?? '未命名游戏'}·${option.label}」已确认无需印刷稿件，无需重复确认。`
            : `「${option.productName ?? '未命名游戏'}·${option.label}」没有无需印刷稿标记，无需恢复。`,
          links: [orderLink],
        },
        ctx,
      )
    }
    const label = `${option.productName ?? '未命名游戏'}·${option.label}`
    const proposal: AiActionProposal = {
      type: 'set_print_exemption',
      title: exempt ? `确认无需印刷稿件 · ${order.code}` : `恢复需要印刷稿 · ${order.code}`,
      summary: exempt
        ? `确认订单 ${order.code} 的「${label}」无需印刷稿件，之后不再出现在缺必备印刷稿提醒`
        : `撤销订单 ${order.code} 的「${label}」无需印刷稿标记，恢复需要印刷稿`,
      diff: [
        {
          label: '部件文稿要求',
          before: already ? '已确认无需印刷稿件' : '需要印刷稿（缺稿会提醒）',
          after: exempt ? '无需印刷稿件（不再报缺稿）' : '需要印刷稿（缺稿恢复提醒）',
        },
        { label: '范围', before: label, after: '只改这一个部件，其他部件与订单不受影响' },
      ],
      adminOnly: false,
      missing: [],
      payload: {
        orderId: order.id,
        orderCode: order.code,
        componentId: option.componentId,
        componentLabel: label,
        exempt,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore: { printExempt: already },
      },
    }
    return reply(
      {
        intent: 'order_file',
        message: '已准备确认卡，请核对部件，点「允许」才执行。',
        actionProposal: proposal,
        links: [orderLink],
      },
      ctx,
    )
  }

  if (cmd.mode === 'query' || cmd.mode === 'missing' || cmd.mode === 'upload_guide') {
    const [files, missingLabels] = await Promise.all([
      listOrderFiles(order.id, { currentOnly: true }),
      missingComponentLabelsForOrder(order.id, order.status),
    ])
    let shown = files
    if (cmd.category) shown = shown.filter((f) => f.category === cmd.category)
    if (cmd.componentType) shown = shown.filter((f) => f.componentType === cmd.componentType)
    if (cmd.gameHint) shown = shown.filter((f) => (f.productName ?? '').includes(cmd.gameHint!))
    const scopeNote = [
      cmd.gameHint ? `游戏「${cmd.gameHint}」` : '',
      cmd.componentLabel ?? '',
      cmd.categoryLabel ? `${cmd.categoryLabel}类别` : '',
    ]
      .filter(Boolean)
      .join(' ')
    if (cmd.mode === 'upload_guide') {
      return reply(
        {
          intent: 'order_file',
          message:
            `上传文件需在页面选择本地文件，我帮你定位到订单 ${order.code} 的文件区：打开后按游戏/部件选择对应上传位（${scopeNote || '图稿/刀模等类别'}），不要把不同游戏的文件混传。` +
            (missingLabels.length ? `当前还缺：${missingLabels.join('、')}。` : ''),
          summaryLines: missingLabels.map((l) => `缺失：${l}`),
          links: [orderLink, { href: '/order-files', label: '打开订单文件库' }],
        },
        ctx,
      )
    }
    return reply(
      {
        intent: 'order_file',
        message:
          cmd.mode === 'missing'
            ? missingLabels.length
              ? `订单 ${order.code} 还缺以下文件（按游戏/部件逐项）：`
              : `订单 ${order.code} 必填文件已齐（当前共 ${files.length} 个当前版文件）。`
            : `订单 ${order.code} ${scopeNote ? `「${scopeNote}」` : ''}当前版文件共 ${shown.length} 个：`,
        summaryLines: [
          ...(cmd.mode === 'missing' ? missingLabels.map((l) => `缺失：${l}`) : []),
          ...shown.slice(0, 15).map(fileLine),
          ...(cmd.mode === 'query' && missingLabels.length
            ? [`⚠ 还缺：${missingLabels.join('、')}`]
            : []),
        ],
        links: [orderLink, { href: '/order-files', label: '打开订单文件库' }],
      },
      ctx,
    )
  }

  // 写操作：定位文件（删除/恢复/回滚看全部版本，其余看当前版）
  const includeDeleted = cmd.mode === 'restore'
  const all = await listOrderFiles(order.id, { includeDeleted })
  const pool =
    cmd.mode === 'rollback'
      ? all.filter((f) => !f.deletedAt && (cmd.version === null || f.version === cmd.version))
      : cmd.mode === 'restore'
        ? all.filter((f) => f.deletedAt)
        : all.filter((f) => f.isCurrent && !f.deletedAt)
  const pick = pickFile(pool, cmd.fileHint, cmd.mode === 'recategorize' ? null : cmd.category)
  if (!pick.ok) {
    if (pick.reason === 'none') {
      return reply(
        {
          intent: 'order_file',
          message: `订单 ${order.code} 里没找到你说的文件${cmd.fileHint ? `「${cmd.fileHint}」` : ''}，请带上文件名再说一次。`,
          summaryLines: pool.slice(0, 10).map(fileLine),
          links: [orderLink],
        },
        ctx,
      )
    }
    return ambiguous(ctx, 'order_file', '文件', pick.candidates.map(fileLine))
  }
  const file = pick.item
  const expectedBefore = {
    fileName: file.fileName,
    category: file.category,
    componentId: file.componentId,
    version: file.version,
    isCurrent: file.isCurrent,
  }

  if (cmd.mode === 'delete' || cmd.mode === 'restore' || cmd.mode === 'rollback') {
    if (!ctx.isAdmin) return adminDenied(ctx, 'order_file', '文件删除/恢复/回滚')
    const modeLabel = { delete: '删除', restore: '恢复', rollback: '回滚为当前版' }[cmd.mode]
    const proposal: AiActionProposal = {
      type: 'delete_order_file',
      title: `${modeLabel}文件 · ${file.fileName}`,
      summary: `${modeLabel}订单 ${order.code} 的文件「${file.fileName}」v${file.version}（${fileLine(file)}）`,
      diff: [
        { label: '文件', before: fileLine(file), after: modeLabel },
        {
          label: '版本链',
          before: `v${file.version}${file.isCurrent ? '（当前版）' : ''}`,
          after:
            cmd.mode === 'delete'
              ? '软删除（可恢复）；删当前版时上一版自动顶上'
              : cmd.mode === 'restore'
                ? '恢复（版本链冲突会被拒绝）'
                : `v${file.version} 设为当前版，其余版本保留`,
        },
      ],
      adminOnly: true,
      missing: [],
      payload: {
        mode: cmd.mode,
        orderId: order.id,
        orderCode: order.code,
        fileId: file.id,
        fileName: file.fileName,
        version: file.version,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore: {
          deleted: Boolean(file.deletedAt),
          isCurrent: file.isCurrent,
          version: file.version,
        },
      },
    }
    return reply(
      {
        intent: 'order_file',
        message: `已准备${modeLabel}文件，请核对确认卡，点「允许」才执行。`,
        actionProposal: proposal,
        links: [orderLink],
      },
      ctx,
    )
  }

  if (cmd.mode === 'rename') {
    if (!cmd.newFileName) {
      return reply(
        { intent: 'order_file', message: `把「${file.fileName}」改名成什么？例如「把文件 ${file.fileName} 改名为 new-name.pdf」。` },
        ctx,
      )
    }
    const proposal: AiActionProposal = {
      type: 'update_order_file',
      title: `文件重命名 · ${order.code}`,
      summary: `把「${file.fileName}」整条版本链改名为「${cmd.newFileName}」`,
      diff: [
        { label: '文件名', before: file.fileName, after: cmd.newFileName },
        { label: '范围', before: fileLine(file), after: '整条版本链一起改名，版本与当前版不变' },
      ],
      adminOnly: false,
      missing: [],
      payload: {
        mode: 'rename',
        orderId: order.id,
        orderCode: order.code,
        fileId: file.id,
        fileName: file.fileName,
        newFileName: cmd.newFileName,
        category: null,
        componentId: file.componentId,
        componentLabel: file.componentLabel,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore,
      },
    }
    return reply(
      { intent: 'order_file', message: '已准备重命名，请核对确认卡。', actionProposal: proposal, links: [orderLink] },
      ctx,
    )
  }

  if (cmd.mode === 'recategorize') {
    if (!cmd.category || !cmd.categoryLabel) {
      return reply(
        {
          intent: 'order_file',
          message: `把「${file.fileName}」改到哪个类别？可选：刀模、图稿、打样照片、客户确认、合同、其他。`,
        },
        ctx,
      )
    }
    const proposal: AiActionProposal = {
      type: 'update_order_file',
      title: `文件改类别 · ${order.code}`,
      summary: `把「${file.fileName}」整条版本链改到「${cmd.categoryLabel}」类别`,
      diff: [
        {
          label: '类别',
          before: ORDER_FILE_CATEGORY_LABELS[file.category],
          after: cmd.categoryLabel,
        },
        { label: '文件', before: fileLine(file), after: '整条版本链一起改类别' },
      ],
      adminOnly: false,
      missing: [],
      payload: {
        mode: 'recategorize',
        orderId: order.id,
        orderCode: order.code,
        fileId: file.id,
        fileName: file.fileName,
        newFileName: null,
        category: cmd.category as OrderFileRow['category'],
        componentId: file.componentId,
        componentLabel: file.componentLabel,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore,
      },
    }
    return reply(
      { intent: 'order_file', message: '已准备改类别，请核对确认卡。', actionProposal: proposal, links: [orderLink] },
      ctx,
    )
  }

  // assign：指派到游戏部件 / 移回未归属
  const toUnassigned = /未归属|整单/.test(ctx.text)
  let componentId: string | null = null
  let componentLabel: string | null = null
  if (!toUnassigned) {
    const options = scopeOptionsFromBom(order.components.items)
    const filtered = options.filter(
      (o) =>
        (!cmd.componentType || o.componentType === cmd.componentType) &&
        (!cmd.gameHint || (o.productName ?? '').includes(cmd.gameHint)),
    )
    const optPick = pickCandidate(filtered, cmd.gameHint, (o) => `${o.productName ?? ''}·${o.label}`)
    if (!optPick.ok) {
      if (optPick.reason === 'none') {
        return reply(
          {
            intent: 'order_file',
            message: `订单 ${order.code} 里没有匹配的部件，请指明游戏名与部件（盒子/卡牌/说明书等）。`,
            summaryLines: options.map((o) => `${o.productName ?? '游戏'}·${o.label}`),
            links: [orderLink],
          },
          ctx,
        )
      }
      return ambiguous(
        ctx,
        'order_file',
        '部件',
        optPick.candidates.map((o) => `${o.productName ?? '游戏'}·${o.label}`),
      )
    }
    componentId = optPick.item.componentId
    componentLabel = `${optPick.item.productName ?? '游戏'}·${optPick.item.label}`
  }
  const proposal: AiActionProposal = {
    type: 'update_order_file',
    title: `文件指派 · ${order.code}`,
    summary: `把「${file.fileName}」整条版本链指派到${componentLabel ?? '未归属/整单'}`,
    diff: [
      {
        label: '归属',
        before: [file.productName, file.componentLabel].filter(Boolean).join('·') || '整单/未归属',
        after: componentLabel ?? '整单/未归属',
      },
      { label: '文件', before: fileLine(file), after: '整条版本链一起移动，同名链合并规则不变' },
    ],
    adminOnly: false,
    missing: [],
    payload: {
      mode: 'assign',
      orderId: order.id,
      orderCode: order.code,
      fileId: file.id,
      fileName: file.fileName,
      newFileName: null,
      category: null,
      componentId,
      componentLabel,
      originalText: ctx.text.slice(0, 2000),
      expectedBefore,
    },
  }
  return reply(
    { intent: 'order_file', message: '已准备指派文件，请核对确认卡。', actionProposal: proposal, links: [orderLink] },
    ctx,
  )
}

// ─── 出口六单证 ──────────────────────────────────────────────────────────────

async function buildCustomsReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parseCustomsCommand(ctx.text, ctx.today)
  if (!ctx.isAdmin) return adminDenied(ctx, 'customs', '出口单证生成/导出')
  const order = await resolveOrder(ctx)
  if (!order) return needOrder(ctx, 'customs', '出口单证')
  if (order.shipments.length === 0) {
    return reply(
      {
        intent: 'customs',
        message: `订单 ${order.code} 还没有发货批次，出口单证按发货批次生成，请先登记发货。`,
        links: [{ href: `/orders/${order.id}`, label: `打开订单 ${order.code}` }],
      },
      ctx,
    )
  }
  const pick = pickCandidate(
    order.shipments,
    cmd.batchNo ? `第${cmd.batchNo}批` : null,
    (s) => `第${s.batchNo}批`,
  )
  const shipment =
    cmd.batchNo !== null
      ? order.shipments.find((s) => s.batchNo === cmd.batchNo)
      : pick.ok
        ? pick.item
        : null
  if (!shipment) {
    if (cmd.batchNo !== null) {
      return reply(
        {
          intent: 'customs',
          message: `订单 ${order.code} 没有第 ${cmd.batchNo} 批发货（现有 ${order.shipments.map((s) => `第${s.batchNo}批`).join('、')}）。`,
        },
        ctx,
      )
    }
    return ambiguous(
      ctx,
      'customs',
      '发货批次',
      order.shipments.map((s) => `第${s.batchNo}批 ${s.code} · ${s.shipDate ?? '未填日期'}`),
    )
  }
  const existing = await getCustomsDeclaration(shipment.id)
  const docLinks = [
    { href: `/shipments/${shipment.id}/customs`, label: '打开单证编辑页' },
    { href: `/shipments/${shipment.id}/customs/print?doc=all`, label: '打印六单证' },
    { href: `/api/shipments/${shipment.id}/customs/export`, label: '导出六单证 Excel' },
  ]
  if (cmd.mode !== 'generate' || (existing && !cmd.regenerate)) {
    if (existing) {
      return reply(
        {
          intent: 'customs',
          message: `订单 ${order.code} 第 ${shipment.batchNo} 批（${shipment.code}）的出口六单证已生成，可直接打印或导出；如需按最新发货明细覆盖重做，请说「重新生成出口单证」（人工修正会丢失）。`,
          summaryLines: CUSTOMS_DOCUMENT_LABELS.map((l) => l),
          links: docLinks,
        },
        ctx,
      )
    }
    if (cmd.mode !== 'generate') {
      return reply(
        {
          intent: 'customs',
          message: `订单 ${order.code} 第 ${shipment.batchNo} 批尚未生成出口单证，请说「生成出口单证」先生成。`,
          links: [{ href: `/orders/${order.id}`, label: `打开订单 ${order.code}` }],
        },
        ctx,
      )
    }
  }
  const proposal: AiActionProposal = {
    type: 'generate_customs',
    title: `生成出口六单证 · ${order.code} 第${shipment.batchNo}批`,
    summary: `为订单 ${order.code} 第 ${shipment.batchNo} 批发货（${shipment.code}）生成出口六单证`,
    diff: [
      { label: '订单', before: null, after: `${order.code} · ${order.title} · ${order.customerName}` },
      {
        label: '发货批次',
        before: null,
        after: `第 ${shipment.batchNo} 批 ${shipment.code} · ${shipment.shipDate ?? '未填日期'} · ${shipment.carrier ?? '未填承运'}`,
      },
      { label: '单证清单', before: null, after: CUSTOMS_DOCUMENT_LABELS.join('、') },
      {
        label: '已有草稿',
        before: existing ? '已有单证草稿' : '无',
        after: cmd.regenerate
          ? '⚠ 重新生成并覆盖（人工修正会丢失）'
          : existing
            ? '保留已有草稿不覆盖'
            : '新建生成',
      },
    ],
    adminOnly: true,
    missing: [],
    payload: {
      orderId: order.id,
      orderCode: order.code,
      shipmentId: shipment.id,
      shipmentCode: shipment.code,
      batchNo: shipment.batchNo,
      regenerate: cmd.regenerate,
      originalText: ctx.text.slice(0, 2000),
      expectedBefore: { exists: Boolean(existing) },
    },
  }
  return reply(
    {
      intent: 'customs',
      message: `已准备生成出口六单证，请核对订单与单证清单，点「允许」才生成${cmd.regenerate ? '（⚠ 将覆盖已有草稿的人工修正）' : ''}。`,
      actionProposal: proposal,
      links: docLinks,
    },
    ctx,
  )
}

// ─── 订纸工单 ────────────────────────────────────────────────────────────────

function paperLine(p: PaperOrder, today: string): string {
  const overdue = p.deliveryDate && p.deliveryDate < today
  return `${p.code} · ${p.plateName ?? '未填版名'}（${p.customerName ?? '未关联客户'}）· 状态 ${p.status}${p.orderCode ? ` · 订单 ${p.orderCode}` : ''}${p.productName ? ` · 产品 ${p.productName}` : ''} · ${p.paperName ?? ''}${p.paperWeightGsm ? ` ${p.paperWeightGsm}g` : ''}${p.paperTotal ? ` · 总数 ${fmt(p.paperTotal)} 张` : ''}${p.deliveryDate ? ` · 交期 ${p.deliveryDate}${overdue ? '（已逾期）' : ''}` : ' · 未填交期'}${p.isStale && p.status === 'draft' ? ' · 草稿已过期，刷新数量后确认' : ''}`
}

async function buildPaperReply(ctx: Ctx): Promise<AssistantReply> {
  const cmd = parsePaperOrderCommand(ctx.text, ctx.today)

  // 为订单卡牌生成/补生成订纸草稿（确认卡，执行走统一执行器）
  if (/(生成|补生成|自动生成).{0,8}订纸|订纸.{0,8}(生成|补生成)/.test(ctx.text)) {
    const order = await resolveOrder(ctx)
    if (!order) return needOrder(ctx, 'paper_order_action', '要生成订纸工单的卡牌')
    const existing = await listPaperOrders({ orderId: order.id })
    const proposal: AiActionProposal = {
      type: 'generate_paper_orders',
      title: `生成订纸工单 · ${order.code}`,
      summary: `为订单 ${order.code} 每个卡牌部件生成/同步一张订纸草稿`,
      diff: [
        { label: '订单', before: null, after: `${order.code} ${order.title}` },
        { label: '现有订纸工单', before: null, after: `${existing.length} 张` },
        { label: '规则', before: null, after: '历史优先带入，无历史按成本计算候选；草稿待确认，不静默下单' },
      ],
      adminOnly: false,
      missing: [],
      payload: { orderId: order.id, orderCode: order.code, originalText: ctx.text.slice(0, 2000) },
    }
    return reply(
      { intent: 'paper_order_action', message: '已准备生成订纸工单确认卡，点「允许」后逐卡牌部件生成草稿。', actionProposal: proposal, links: [{ href: `/orders/${order.id}`, label: '打开订单' }] },
      ctx,
    )
  }

  // 明确问已取消（如「查已取消的订纸工单」）是查询，不是取消动作；
  // 默认查询排除已取消，明确问才返回（见下方 query 分支 status）
  const wantsCancelledQuery =
    wantsCancelledPaperOrders(ctx.text) &&
    /查|看|有哪些|多少|列表|显示/.test(ctx.text) &&
    !/(把|将).{0,30}(取消|作废)/.test(ctx.text)

  // 确认/下单/取消订纸工单（管理员确认卡）
  const transitionMatch = ctx.text.match(/(确认|下单|取消|退回草稿).{0,10}订纸|订纸.{0,14}(确认|标记已下单|已下单|取消|退回草稿)/)
  if (!wantsCancelledQuery && (transitionMatch || cmd.mode === 'cancel')) {
    if (!ctx.isAdmin) return adminDenied(ctx, 'paper_order_action', '确认/下单/取消订纸工单')
    const to = /取消/.test(ctx.text)
      ? 'cancelled' as const
      : /下单/.test(ctx.text)
        ? 'ordered' as const
        : /退回草稿/.test(ctx.text)
          ? 'draft' as const
          : 'confirmed' as const
    const all = await listPaperOrders()
    const codeHint = ctx.text.match(/\d{8}-\d+/)?.[0] ?? cmd.codeHint
    const pick = codeHint
      ? pickCandidate(all, codeHint, (p) => p.code)
      : cmd.plateName
        ? pickCandidate(all, cmd.plateName, (p) => p.plateName ?? '')
        : all.filter((p) => p.status === 'draft').length === 1
          ? { ok: true as const, item: all.find((p) => p.status === 'draft')! }
          : { ok: false as const, reason: 'ambiguous' as const, candidates: all }
    if (!pick.ok) {
      if (pick.reason === 'none') {
        return reply(
          { intent: 'paper_order_action', message: '没找到要处理的订纸工单，请带上工单编号再说一次。', links: [{ href: '/paper-orders', label: '打开订纸工单' }] },
          ctx,
        )
      }
      return ambiguous(ctx, 'paper_order_action', '订纸工单', pick.candidates.slice(0, 10).map((p) => paperLine(p, ctx.today)))
    }
    const target = pick.item
    const proposal: AiActionProposal = {
      type: 'confirm_paper_order',
      title: `订纸工单状态变更 · ${target.code}`,
      summary: `订纸工单 ${target.code} 状态 ${target.status} → ${to}`,
      diff: [
        { label: '工单', before: null, after: `${target.code} ${target.plateName ?? ''}` },
        { label: '状态', before: target.status, after: to },
        ...(target.isStale ? [{ label: '警告', before: null, after: '工单已过期，确认会被服务端拒绝，请先重新生成或手工核对' }] : []),
      ],
      adminOnly: true,
      missing: [],
      payload: {
        paperOrderId: target.id, code: target.code, to,
        expectedStatus: target.status, originalText: ctx.text.slice(0, 2000),
      },
    }
    return reply(
      { intent: 'paper_order_action', message: '已准备订纸工单状态变更确认卡（管理员），请核对。', actionProposal: proposal, links: [{ href: `/paper-orders/${target.id}`, label: '打开工单' }] },
      ctx,
    )
  }

  if (cmd.mode === 'query' || wantsCancelledQuery) {
    const kw = cmd.codeHint ?? cmd.plateName ?? cmd.customerHint ?? null
    const statusFilter = wantsCancelledQuery ? { status: 'cancelled' } : {}
    const list = kw
      ? cmd.codeHint
        ? await listPaperOrders({ code: kw, ...statusFilter })
        : await listPaperOrders({ plateName: kw, ...statusFilter })
      : await listPaperOrders(statusFilter)
    const filtered =
      !cmd.codeHint && cmd.customerHint && list.length === 0
        ? (await listPaperOrders(statusFilter)).filter((p) => (p.customerName ?? '').includes(cmd.customerHint!))
        : list
    const overdue = filtered.filter((p) => p.deliveryDate && p.deliveryDate < ctx.today)
    return reply(
      {
        intent: 'paper_order_action',
        message:
          filtered.length === 0
            ? '没有查到匹配的订纸工单。'
            : `共 ${filtered.length} 张订纸工单${overdue.length ? `，其中 ${overdue.length} 张交期已逾期` : ''}（状态含草稿/已确认/已下单，逾期按交期判断）：`,
        summaryLines: filtered.slice(0, 10).map((p) => paperLine(p, ctx.today)),
        links: [{ href: '/paper-orders', label: '打开订纸工单' }],
      },
      ctx,
    )
  }

  if (cmd.mode === 'update') {
    const all = await listPaperOrders()
    const pick = cmd.codeHint
      ? pickCandidate(all, cmd.codeHint, (p) => p.code)
      : cmd.plateName
        ? pickCandidate(all, cmd.plateName, (p) => p.plateName ?? '')
        : all.length === 1
          ? { ok: true as const, item: all[0] }
          : { ok: false as const, reason: 'ambiguous' as const, candidates: all }
    if (!pick.ok) {
      if (pick.reason === 'none') {
        return reply(
          { intent: 'paper_order_action', message: '没找到要修改的订纸工单，请带上工单编号或版名再说一次。', links: [{ href: '/paper-orders', label: '打开订纸工单' }] },
          ctx,
        )
      }
      return ambiguous(ctx, 'paper_order_action', '订纸工单', pick.candidates.slice(0, 10).map((p) => paperLine(p, ctx.today)))
    }
    const target = pick.item
    const changes: Record<string, unknown> = {}
    if (cmd.deliveryDate) changes.deliveryDate = cmd.deliveryDate
    if (cmd.paperTotal !== null) changes.paperTotal = cmd.paperTotal
    if (cmd.paperName) changes.paperName = cmd.paperName
    if (cmd.paperWeightGsm !== null) changes.paperWeightGsm = cmd.paperWeightGsm
    if (cmd.printQuantity) changes.printQuantity = cmd.printQuantity
    if (cmd.sheetSize) changes.sheetSize = cmd.sheetSize
    if (cmd.surfaceTreatment) changes.surfaceTreatment = cmd.surfaceTreatment
    if (cmd.colorCount !== null) changes.colorCount = cmd.colorCount
    if (Object.keys(changes).length === 0) {
      return reply(
        {
          intent: 'paper_order_action',
          message: `想改订纸工单 ${target.code} 的什么？例如「把订纸工单 ${target.code} 交期改到下周五」「数量改成 5000 张」。`,
        },
        ctx,
      )
    }
    const diffMap: Array<[string, string, string]> = []
    if (cmd.deliveryDate) diffMap.push(['交期', target.deliveryDate ?? '未填', cmd.deliveryDate])
    if (cmd.paperTotal !== null) diffMap.push(['纸张总数', target.paperTotal ? `${fmt(target.paperTotal)} 张` : '未填', `${fmt(cmd.paperTotal)} 张`])
    if (cmd.paperName) diffMap.push(['纸名', target.paperName ?? '未填', cmd.paperName])
    if (cmd.paperWeightGsm !== null) diffMap.push(['克重', target.paperWeightGsm ? `${target.paperWeightGsm}g` : '未填', `${cmd.paperWeightGsm}g`])
    if (cmd.printQuantity) diffMap.push(['印数', target.printQuantity ?? '未填', cmd.printQuantity])
    if (cmd.sheetSize) diffMap.push(['规格', target.sheetSize ?? '未填', cmd.sheetSize])
    if (cmd.surfaceTreatment) diffMap.push(['表面处理', target.surfaceTreatment ?? '未填', cmd.surfaceTreatment])
    if (cmd.colorCount !== null) diffMap.push(['色数', target.colorCount ? `${target.colorCount} 色` : '未填', `${cmd.colorCount} 色`])
    const proposal: AiActionProposal = {
      type: 'update_paper_order',
      title: `修改订纸工单 · ${target.code}`,
      summary: `修改订纸工单 ${target.code}（${target.plateName ?? ''}）`,
      diff: diffMap.map(([label, before, after]) => ({ label, before, after })),
      adminOnly: false,
      missing: [],
      payload: {
        paperOrderId: target.id,
        code: target.code,
        changes: changes as never,
        originalText: ctx.text.slice(0, 2000),
        expectedBefore: {
          plateName: target.plateName,
          paperName: target.paperName,
          paperWeightGsm: target.paperWeightGsm,
          deliveryDate: target.deliveryDate,
          paperTotal: target.paperTotal,
        },
      },
    }
    return reply(
      { intent: 'paper_order_action', message: '已准备修改订纸工单，请核对确认卡。', actionProposal: proposal, links: [{ href: '/paper-orders', label: '打开订纸工单' }] },
      ctx,
    )
  }

  // create：版名 + 纸名 + 客户必填；纸名走字典消歧
  const missing: string[] = []
  if (!cmd.plateName) missing.push('版名')
  if (!cmd.paperName) missing.push('纸名')
  let customerId: string | null = null
  let customerName: string | null = null
  let customerNote = ''
  const customers = await listCustomers()
  if (cmd.customerHint) {
    const pick = findPartyInText(customers.map(customerToParty), ctx.text, cmd.customerHint)
    if (pick.ok) {
      customerId = pick.item.id
      customerName = pick.item.name
    } else if (pick.reason === 'ambiguous') {
      return ambiguous(ctx, 'paper_order_action', '客户', pick.candidates.map((p) => `${p.code} · ${p.name}`))
    } else {
      missing.push(`客户「${cmd.customerHint}」在库里没找到`)
    }
  } else if (cmd.plateName) {
    const resolved = await resolveCustomerByPlateName(cmd.plateName)
    if (resolved.customerId) {
      customerId = resolved.customerId
      customerName = resolved.customerName
      customerNote = `（按版名前缀规则「${resolved.matchedPrefix}」匹配）`
    }
  }
  if (!customerId && !missing.some((m) => m.startsWith('客户'))) missing.push('客户')

  // 纸名字典消歧：部分匹配多个候选先追问；无匹配视为新纸名（确认卡标注将加入字典）
  let paperNote = ''
  if (cmd.paperName) {
    const [dict, types] = await Promise.all([
      listDictionaryAll('paper_order.paper_name'),
      listPaperTypes(),
    ])
    const candidates = [
      ...dict.filter((e) => e.active).map((e) => e.value),
      ...types.map((t) => t.name),
    ]
    const unique = [...new Set(candidates)]
    const exact = unique.find((v) => v.toLowerCase() === cmd.paperName!.toLowerCase())
    if (!exact) {
      const partial = unique.filter(
        (v) => v.includes(cmd.paperName!) || cmd.paperName!.includes(v),
      )
      if (partial.length > 1) {
        return reply(
          {
            intent: 'paper_order_action',
            message: `纸名「${cmd.paperName}」在字典里匹配到多个候选，我不猜，请指明是哪一个（或带全名再说一次）：`,
            summaryLines: partial.slice(0, 10).map((v, i) => `${i + 1}. ${v}`),
          },
          ctx,
        )
      }
      if (partial.length === 1) {
        paperNote = `（字典候选「${partial[0]}」，按你说的「${cmd.paperName}」记录）`
      } else {
        paperNote = '（字典里没有这个纸名，保存后将加入字典）'
      }
    }
  }

  const fields = {
    plateName: cmd.plateName ?? '',
    paperName: cmd.paperName ?? '',
    paperWeightGsm: cmd.paperWeightGsm,
    customerId: customerId ?? '',
    customerName: customerName ?? '',
    deliveryDate: cmd.deliveryDate,
    paperTotal: cmd.paperTotal,
    printQuantity: cmd.printQuantity,
    sheetSize: cmd.sheetSize,
    surfaceTreatment: cmd.surfaceTreatment,
    colorCount: cmd.colorCount,
    frontPlates: cmd.frontPlates,
    backPlates: cmd.backPlates,
  }
  const proposal: AiActionProposal = {
    type: 'create_paper_order',
    title: `新建订纸工单 · ${cmd.plateName ?? '待补版名'}`,
    summary: `新建订纸工单「${cmd.plateName ?? ''}」`,
    diff: [
      { label: '版名', before: null, after: cmd.plateName ?? '待补' },
      { label: '纸名', before: null, after: `${cmd.paperName ?? '待补'}${cmd.paperWeightGsm ? ` ${cmd.paperWeightGsm}g` : ''}${paperNote}` },
      { label: '客户', before: null, after: `${customerName ?? '待补'}${customerNote}` },
      ...(cmd.deliveryDate ? [{ label: '交期', before: null, after: cmd.deliveryDate }] : []),
      ...(cmd.paperTotal !== null ? [{ label: '纸张总数', before: null, after: `${fmt(cmd.paperTotal)} 张` }] : []),
      ...(cmd.printQuantity ? [{ label: '印数', before: null, after: cmd.printQuantity }] : []),
      ...(cmd.sheetSize ? [{ label: '规格', before: null, after: cmd.sheetSize }] : []),
      ...(cmd.surfaceTreatment ? [{ label: '表面处理', before: null, after: cmd.surfaceTreatment }] : []),
      ...(cmd.colorCount !== null ? [{ label: '色数', before: null, after: `${cmd.colorCount} 色` }] : []),
    ].slice(0, 12),
    adminOnly: false,
    missing,
    payload:
      missing.length === 0
        ? { ...fields, customerId: customerId!, originalText: ctx.text.slice(0, 2000) }
        : null,
  }
  return reply(
    {
      intent: 'paper_order_action',
      message:
        missing.length === 0
          ? '已准备新建订纸工单，请核对确认卡，点「允许」才保存。'
          : `新建订纸工单还缺：${missing.join('、')}。例如「新建订纸工单，版名示例版，纸名双胶纸 300g，客户示例贸易，交期下周五，数量 5000 张」。`,
      actionProposal: proposal,
      links: [{ href: '/paper-orders', label: '打开订纸工单' }],
    },
    ctx,
  )
}

// ─── 报表导出 / 查询类顺手接通 ───────────────────────────────────────────────

async function buildReportExportReply(ctx: Ctx): Promise<AssistantReply | null> {
  const kind = parseReportExportIntent(ctx.text)
  if (!kind) return null
  if (!ctx.isAdmin) return adminDenied(ctx, 'report_export', '报表导出')
  if (kind === 'statement') {
    // 对账单需往来单位 + 币种 + 期间：定位到客户/供应商后给直达导出链接
    const [customers, suppliers] = await Promise.all([loadParties('customer'), loadParties('supplier')])
    const custPick = findPartyInText(customers, ctx.text, null)
    const supPick = findPartyInText(suppliers, ctx.text, null)
    const party = custPick.ok
      ? { ...custPick.item, partyType: 'customer' as const }
      : supPick.ok
        ? { ...supPick.item, partyType: 'supplier' as const }
        : null
    if (!party) {
      return reply(
        {
          intent: 'report_export',
          message: '导出对账单请带上客户或供应商全名，例如「导出示例贸易的对账单」；也可以在对账单页选单位、币种与期间。',
          links: [{ href: '/finance/statement', label: '打开对账单页' }],
        },
        ctx,
      )
    }
    const currency = /美金|美元|USD/i.test(ctx.text)
      ? 'USD'
      : /欧元|EUR/i.test(ctx.text)
        ? 'EUR'
        : /人民币|CNY/i.test(ctx.text)
          ? 'CNY'
          : 'USD'
    const from = `${ctx.today.slice(0, 4)}-01-01`
    const href = `/api/finance/statement-export?partyType=${party.partyType}&partyId=${party.id}&currency=${currency}&from=${from}&to=${ctx.today}`
    return reply(
      {
        intent: 'report_export',
        message: `已准备「${party.name}」对账单导出（${currency}，${from} 至 ${ctx.today}；币种/期间不对请在对账单页调整）：`,
        links: [
          { href, label: '下载对账单 Excel' },
          { href: '/finance/statement', label: '打开对账单页调整' },
        ],
      },
      ctx,
    )
  }
  const map = {
    ar_ap: { href: '/api/finance/export', label: '下载应收应付 Excel', page: '/finance', pageLabel: '打开应收应付' },
    tax_rebate: { href: '/api/tax-rebates/export', label: '下载退税跟踪 Excel', page: '/tax-rebates', pageLabel: '打开退税跟踪' },
    profit: { href: '/api/quotes/export', label: '下载利润报表 Excel', page: '/quotes', pageLabel: '打开报价与利润' },
  } as const
  const target = map[kind]
  return reply(
    {
      intent: 'report_export',
      message: '报表已准备好，点击下载（导出接口会再次校验管理员权限）：',
      links: [
        { href: target.href, label: target.label },
        { href: target.page, label: target.pageLabel },
      ],
    },
    ctx,
  )
}

async function buildMiscQueryReply(ctx: Ctx): Promise<AssistantReply | null> {
  const kind = parseMiscQueryIntent(ctx.text)
  if (!kind) return null
  switch (kind) {
    case 'exchange_rate': {
      const rates = await listExchangeRates()
      return reply(
        {
          intent: 'misc_query',
          message: rates.length ? '当前汇率（对人民币）：' : '还没有维护汇率记录。',
          summaryLines: rates.map((r) => `${r.currency} ${r.rateToCny}（${r.rateDate}${r.note ? `，${r.note}` : ''}）`),
          links: [{ href: '/quotes', label: '打开报价与利润（汇率维护）' }],
        },
        ctx,
      )
    }
    case 'product_template': {
      const templates = await listProductTemplates()
      return reply(
        {
          intent: 'misc_query',
          message: `商品库共有商品 ${templates.length} 个（产品模板已退役，改查商品库）：`,
          summaryLines: templates
            .slice(0, 12)
            .map((t) => `${t.name} · ${t.sets ? `${fmt(t.sets)} 套` : '套数未填'} · ${t.componentCount} 个部件 · 用过 ${t.usageCount} 次`),
        },
        ctx,
      )
    }
    case 'product_library': {
      // 商品身份层查询：带客户名查该客户商品；带产品名查规格（跨客户同名列候选追问）
      const customers = await listCustomers({ activeOnly: true })
      const customer = customers
        .filter((c) => c.name && ctx.text.includes(c.name))
        .sort((a, b) => b.name.length - a.name.length)[0]
      let products
      try {
        products = await listCustomerProducts({
          customerId: customer?.id ?? null,
          limit: 200,
        })
      } catch {
        return reply(
          {
            intent: 'misc_query',
            message: '商品库尚未迁移（0046），部署迁移回填后即可按商品查询；当前可先查产品模板。',
          },
          ctx,
        )
      }
      const specMatch = ctx.text.match(/(?:查一下|查|看一下)?\s*([^\s，。；;、]{1,40}?)\s*的规格/)
      const productHint = specMatch?.[1]?.replace(/^(?:这个|该)/, '').trim()
      if (productHint && !/有哪些|列表/.test(ctx.text)) {
        const hint = normalizeProductName(productHint)
        const exact = products.filter((prod) => prod.normalizedName === hint)
        const hits =
          exact.length > 0
            ? exact
            : products.filter((prod) => prod.normalizedName.includes(hint))
        if (hits.length === 0) {
          return reply(
            {
              intent: 'misc_query',
              message: customer
                ? `商品库里没有${customer.name}的「${productHint}」，该客户现有产品：${products.map((prod) => prod.name).join('、') || '无'}。`
                : `商品库里没有「${productHint}」，请确认产品名或带上客户名再查。`,
            },
            ctx,
          )
        }
        if (hits.length > 1 && exact.length !== 1) {
          return reply(
            {
              intent: 'misc_query',
              message: `有多个相近产品，我不猜，请指明客户或全名：`,
              summaryLines: hits.map(
                (prod) => `${prod.customerName} · ${prod.name}（${prod.components.length} 个部件）`,
              ),
            },
            ctx,
          )
        }
        const prod = hits[0]
        return reply(
          {
            intent: 'misc_query',
            message: `${prod.customerName} · ${prod.name} 的规格（商品库，来源订单 ${prod.sourceOrderCode ?? '—'}，用过 ${prod.usageCount} 次）：`,
            summaryLines: prod.components.map((c) =>
              componentSummary({
                type: c.accessoryCode,
                alias: c.alias ?? null,
                values: c.values ?? {},
              }),
            ),
          },
          ctx,
        )
      }
      return reply(
        {
          intent: 'misc_query',
          message: customer
            ? `${customer.name} 在商品库有 ${products.length} 个产品：`
            : `商品库共有 ${products.length} 个产品（带客户名可只看该客户）：`,
          summaryLines: products
            .slice(0, 20)
            .map(
              (prod) =>
                `${customer ? '' : `${prod.customerName} · `}${prod.name} · ${prod.components.length} 个部件 · 用过 ${prod.usageCount} 次 · 来源 ${prod.sourceOrderCode ?? '—'}`,
            ),
        },
        ctx,
      )
    }
    case 'dieline_project': {
      const { projects, migrated } = await listDielineProjects()
      return reply(
        {
          intent: 'misc_query',
          message: migrated
            ? `共有刀线项目 ${projects.length} 个（项目编辑/校准在刀线工具内完成）：`
            : '刀线项目表尚未迁移，暂无数据库项目。',
          summaryLines: projects
            .slice(0, 12)
            .map((p) => `${p.name} · ${p.components.length} 个部件 · 更新 ${p.updatedAt.slice(0, 10)}`),
          links: [{ href: '/tools/box-3d', label: '打开刀线工具' }],
        },
        ctx,
      )
    }
    case 'settings': {
      const [reminder, fileSettings] = await Promise.all([
        getDeliveryReminderSettings(),
        getOrderFileSettings(),
      ])
      const s = reminder.settings
      return reply(
        {
          intent: 'misc_query',
          message: '当前设置（修改需在页面表单保存，AI 只查不改）：',
          summaryLines: [
            `交期提醒：出货日前 ${s.orderLeadDays} 天开始提醒`,
            `拆单提醒：交付日前 ${s.subcontractLeadDays} 天`,
            `部分发货停滞提醒：${s.partialStaleDays} 天无新批次`,
            `订单文件必填类别：${fileSettings.requiredCategories.map((c) => ORDER_FILE_CATEGORY_LABELS[c]).join('、') || '无'}`,
          ],
          links: [
            { href: '/', label: '打开控制台（提醒设置）' },
            { href: '/order-files', label: '打开订单文件（必填设置）' },
          ],
        },
        ctx,
      )
    }
    case 'quote_list': {
      if (!ctx.isAdmin) return adminDenied(ctx, 'misc_query', '报价查询')
      const quotes = await listQuotes()
      return reply(
        {
          intent: 'misc_query',
          message: `共有报价 ${quotes.length} 张，最近的：`,
          summaryLines: quotes
            .slice(0, 10)
            .map(
              (q) =>
                `${q.code} · ${q.gameName} · ${fmt(q.sets)} 套 · ${q.currency}${q.quoteTotalCents !== null ? ` ${(q.quoteTotalCents / 100).toLocaleString('zh-CN')}` : ''} · ${q.status} · ${q.createdAt}`,
            ),
          links: [{ href: '/quotes', label: '打开报价与利润' }],
        },
        ctx,
      )
    }
    case 'subcontract_document':
    case 'supplier_invoice_document': {
      const order = await resolveOrder(ctx)
      if (!order) return needOrder(ctx, 'misc_query', kind === 'subcontract_document' ? '拆单合同' : '供应商发票')
      if (kind === 'subcontract_document') {
        if (order.subContracts.length === 0) {
          return reply(
            { intent: 'misc_query', message: `订单 ${order.code} 还没有拆单。`, links: [{ href: `/orders/${order.id}`, label: `打开订单 ${order.code}` }] },
            ctx,
          )
        }
        return reply(
          {
            intent: 'misc_query',
            message: `订单 ${order.code} 的拆单合同入口：`,
            summaryLines: order.subContracts.map((sc) => `${sc.code} · ${sc.supplierName} · ${sc.status}`),
            links: order.subContracts.slice(0, 6).map((sc) => ({
              href: `/sub-contracts/${sc.id}/print`,
              label: `打印拆单合同 ${sc.code}`,
            })),
          },
          ctx,
        )
      }
      if (order.shipments.length === 0) {
        return reply(
          { intent: 'misc_query', message: `订单 ${order.code} 还没有发货批次，供应商发票按批次开。`, links: [{ href: `/orders/${order.id}`, label: `打开订单 ${order.code}` }] },
          ctx,
        )
      }
      return reply(
        {
          intent: 'misc_query',
          message: `订单 ${order.code} 各批次供应商发票入口（开票信息在页面核对）：`,
          links: order.shipments.slice(0, 6).map((s) => ({
            href: `/shipments/${s.id}/invoice`,
            label: `第${s.batchNo}批供应商发票`,
          })),
        },
        ctx,
      )
    }
  }
}

// ─── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 第三批指令入口：命中返回回复，未命中返回 null 交回原有意图链。
 * 守卫：纯统计/比较问法（卡牌超过20张的订单有多少）不截胡，
 * 除非同时带明确的第三批写动作词。
 */
export async function buildBatch3Reply(ctx: Ctx): Promise<AssistantReply | null> {
  const { text } = ctx
  const statsLike = /超过|大于|多于|少于|低于|至少|至多/.test(text) && /订单|卡牌|套数|金额/.test(text)
  const writeLike = /新建|新增|改成|改为|归档|恢复|停用|删除|生成|导出|上传|指派|改名/.test(text)
  if (statsLike && !writeLike) return null

  if (isCustomsIntent(text)) return buildCustomsReply(ctx)
  const report = await buildReportExportReply(ctx)
  if (report) return report
  if (isDictionaryIntent(text)) return buildDictionaryReply(ctx)
  if (isPaperOrderIntent(text)) return buildPaperReply(ctx)
  if (isFileIntent(text)) return buildFileReply(ctx)
  if (isPartyIntent(text)) return buildPartyReply(ctx)
  const misc = await buildMiscQueryReply(ctx)
  if (misc) return misc
  return null
}
