/**
 * 部件种类受控代码（kind_code，DB 审计第 4 批）。
 *
 * 背景：配件 type 只有 box/card/custom，说明书/骰子/棋子等全靠
 * values.kindLabel 自由文本，写法不同（说明书/规则书/manual）就分裂
 * 最近值、统计与 AI 判断。本模块是种类码的唯一事实源：
 *  - kind_code 受控清单 + 显示名 + 历史自由文本别名映射；
 *  - 解析顺序：已落库 kindCode（受控）→ type=box/card → kindLabel/alias
 *    精确映射 → 包含映射（最长别名优先）→ 未知保留 custom 并报告，不猜；
 *  - kindLabel 继续保留作显示名，kind_code 只做机器判断（AI 补齐、
 *    文件分类、最近值键、排序、刀线匹配），不替代用户写法。
 * 新增种类：先在本清单加代码+别名，再走字典 accessory.kind_label
 * 维护显示候选；不要在业务代码里再写字符串判断。
 */

export const COMPONENT_KINDS = [
  { code: 'box', label: '盒子', aliases: ['盒子', '外盒', '彩盒', '天地盖', '盒', 'box', 'boxes', 'carton'] },
  { code: 'card', label: '卡牌', aliases: ['卡牌', '卡片', '牌组', '卡组', '基础卡牌', 'card', 'cards', 'playing cards'] },
  { code: 'manual', label: '说明书', aliases: ['说明书', '规则书', '规则册', '说明册', '手册', '说明单', 'manual', 'rulebook', 'rule book', 'instructions', 'instruction', 'booklet'] },
  { code: 'board', label: '棋盘', aliases: ['棋盘', '版图', '游戏板', 'board', 'game board', 'main board'] },
  { code: 'pawn', label: '棋子', aliases: ['棋子', '棋', 'pawn', 'pawns', 'meeple', 'meeples'] },
  { code: 'token', label: '标记', aliases: ['标记', '指示物', '筹码', 'token', 'tokens', 'marker', 'markers'] },
  { code: 'dice', label: '骰子', aliases: ['骰子', '色子', 'dice', 'die'] },
  { code: 'miniature', label: '模型', aliases: ['模型', '微缩模型', '微缩', 'miniature', 'miniatures', 'mini', 'figure', 'figures'] },
  { code: 'insert', label: '内托', aliases: ['内托', '内衬', '内盒', 'insert', 'tray'] },
  { code: 'tile', label: '板块', aliases: ['板块', '拼块', 'tile', 'tiles'] },
  { code: 'sticker', label: '贴纸', aliases: ['贴纸', 'sticker', 'stickers'] },
  { code: 'bag', label: '袋子', aliases: ['袋子', '自封袋', '收纳袋', '布袋', 'bag', 'bags', 'pouch'] },
  { code: 'coin', label: '钱币', aliases: ['钱币', '硬币', '金币', 'coin', 'coins'] },
  { code: 'standee', label: '立牌', aliases: ['立牌', 'standee', 'standees'] },
  { code: 'screen', label: '屏风', aliases: ['屏风', '挡板', 'screen', 'player screen'] },
  { code: 'scorepad', label: '计分纸', aliases: ['计分纸', '记分纸', '计分本', '记分本', 'scorepad', 'score pad', 'scoresheet'] },
  { code: 'custom', label: '自定义配件', aliases: ['自定义配件', '其他配件', 'custom'] },
] as const

export type ComponentKindCode = (typeof COMPONENT_KINDS)[number]['code']

const KIND_BY_CODE = new Map<string, (typeof COMPONENT_KINDS)[number]>(
  COMPONENT_KINDS.map((k) => [k.code, k]),
)

/** 种类文案归一：NFKC、去空白与常见标点、小写（映射口径，SQL 侧 0050 对齐） */
export function normalizeKindLabel(label: string): string {
  return label
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_·・.。/\\()（）[\]]+/g, '')
}

const ALIAS_TO_CODE = new Map<string, ComponentKindCode>()
for (const kind of COMPONENT_KINDS) {
  ALIAS_TO_CODE.set(normalizeKindLabel(kind.label), kind.code)
  for (const alias of kind.aliases) {
    const key = normalizeKindLabel(alias)
    if (key && !ALIAS_TO_CODE.has(key)) ALIAS_TO_CODE.set(key, kind.code)
  }
}
// 包含映射候选按别名长度降序，避免「卡」抢「卡牌」、「盒」抢「内盒」
const CONTAINS_CANDIDATES = [...ALIAS_TO_CODE.entries()]
  .filter(([alias]) => alias.length >= 2)
  .sort((a, b) => b[0].length - a[0].length)

export function isComponentKindCode(value: unknown): value is ComponentKindCode {
  return typeof value === 'string' && KIND_BY_CODE.has(value.trim().toLowerCase())
}

export function componentKindLabel(code: string | null | undefined): string | null {
  if (!code) return null
  return KIND_BY_CODE.get(code.trim().toLowerCase())?.label ?? null
}

export type ComponentKindInput = {
  /** 配件 type：box/card/custom（或历史 kind_code 本身） */
  type?: string | null
  kindCode?: string | null
  kindLabel?: string | null
  alias?: string | null
  values?: Record<string, unknown> | null
}

export type ResolvedComponentKind = {
  kindCode: ComponentKindCode
  /** 显示名：优先保留用户 kindLabel/alias 原写法，未知种类不改写 */
  kindLabel: string
  /** 是否命中受控清单；false=未知自由文本，保留 custom 待人工归类 */
  known: boolean
  source: 'stored' | 'type' | 'label-exact' | 'label-contains' | 'unknown'
}

function textOf(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** 解析部件种类。未知不猜：kindCode=custom、known=false，调用方报告清单。 */
export function resolveComponentKind(input: ComponentKindInput): ResolvedComponentKind {
  const values = input.values ?? {}
  const label =
    textOf(input.kindLabel) ||
    textOf(values.kindLabel) ||
    textOf(input.alias) ||
    textOf(values.alias)
  const stored = textOf(input.kindCode) || textOf(values.kindCode)
  if (isComponentKindCode(stored)) {
    const code = stored.toLowerCase() as ComponentKindCode
    return {
      kindCode: code,
      kindLabel: label || componentKindLabel(code) || code,
      known: code !== 'custom' || normalizeKindLabel(label) === normalizeKindLabel('自定义配件'),
      source: 'stored',
    }
  }
  const type = textOf(input.type).toLowerCase()
  if (type === 'box' || type === 'card') {
    return {
      kindCode: type,
      kindLabel: label || componentKindLabel(type)!,
      known: true,
      source: 'type',
    }
  }
  if (isComponentKindCode(type) && type !== 'custom') {
    return { kindCode: type, kindLabel: label || componentKindLabel(type)!, known: true, source: 'type' }
  }
  const normalized = normalizeKindLabel(label)
  if (normalized) {
    const exact = ALIAS_TO_CODE.get(normalized)
    if (exact && exact !== 'custom') {
      return { kindCode: exact, kindLabel: label, known: true, source: 'label-exact' }
    }
    for (const [alias, code] of CONTAINS_CANDIDATES) {
      if (code !== 'custom' && normalized.includes(alias)) {
        return { kindCode: code, kindLabel: label, known: true, source: 'label-contains' }
      }
    }
  }
  return {
    kindCode: 'custom',
    kindLabel: label || '自定义配件',
    known: false,
    source: 'unknown',
  }
}

/** 给部件对象盖 kindCode（顶层字段），保留原 kindLabel 显示；返回新对象 */
export function stampComponentKind<T extends ComponentKindInput & Record<string, unknown>>(
  component: T,
): T & { kindCode: ComponentKindCode } {
  const resolved = resolveComponentKind(component)
  return { ...component, kindCode: resolved.kindCode }
}

/** 一组部件里未知种类清单（数据质量报告用，按文案聚合计数） */
export function unknownKindLabels(
  components: readonly ComponentKindInput[],
): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const c of components) {
    const r = resolveComponentKind(c)
    if (!r.known) counts.set(r.kindLabel, (counts.get(r.kindLabel) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/** 部件集合是否含某种类（AI 补齐三部件等判断走 kind_code，不靠字符串） */
export function hasComponentKind(
  components: readonly ComponentKindInput[],
  code: ComponentKindCode,
): boolean {
  return components.some((c) => resolveComponentKind(c).kindCode === code)
}
