/**
 * 卡牌背面模式（必选项）：同一背面 / 不同背面。
 *
 * - same：全部卡牌共用同一个背面，拼版时正面多版、背面只出一个背面版，
 *   背面印数 = 各正面印数之和，背面纸规尺寸与正面一致（多张纸同尺寸）。
 * - different：每版正面对应各自的背面版，版数/印数逐版计。
 *
 * 存量推断只认明确标识：colorMode=4c-1c（通用牌背口径）或规格文字明说
 * 「通用牌背/同一背面/统一牌背」→ same；明说「不同背面/每张背面不同」→
 * different。其余返回 null 标「待确认」，绝不静默猜。
 */

export type CardBackMode = 'same' | 'different'

export const CARD_BACK_MODE_LABELS: Record<CardBackMode, string> = {
  same: '同一背面',
  different: '不同背面',
}

export function isCardBackMode(v: unknown): v is CardBackMode {
  return v === 'same' || v === 'different'
}

const SAME_RE =
  /通用牌背|同一背面|同一个背面|统一牌背|统一背面|共用(?:一个)?背面|背面(?:都)?一样|same\s*back|common\s*back|shared\s*back/i
const DIFFERENT_RE =
  /不同背面|每张(?:卡)?背面不同|背面各不相同|双面不同图|正反面不同图|different\s*backs?|unique\s*backs?/i

/** 从自然语言识别背面模式；两种说法都出现或都没出现时返回 null（待确认）。 */
export function parseCardBackModeFromText(text: string | null | undefined): CardBackMode | null {
  if (!text) return null
  const same = SAME_RE.test(text)
  const different = DIFFERENT_RE.test(text)
  if (same === different) return null
  return same ? 'same' : 'different'
}

/**
 * 从卡牌部件 values 解析背面模式：
 * 显式 cardBackMode 优先；存量无字段时按明确标识推断；推断不出返回 null。
 */
export function resolveCardBackMode(
  values: Record<string, unknown> | null | undefined,
): CardBackMode | null {
  if (!values) return null
  if (isCardBackMode(values.cardBackMode)) return values.cardBackMode
  const colorMode =
    typeof values.colorMode === 'string' ? values.colorMode.trim().toLowerCase() : ''
  if (colorMode === '4c-1c') return 'same'
  const textParts = [values.remark, values.note, values.backNote, values.alias]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
  const fromText = parseCardBackModeFromText(textParts)
  if (fromText) return fromText
  const ext = values.extensions
  if (Array.isArray(ext)) {
    const extText = ext
      .map((n) => {
        if (!n || typeof n !== 'object') return ''
        const o = n as Record<string, unknown>
        return `${typeof o.name === 'string' ? o.name : ''} ${typeof o.value === 'string' ? o.value : ''}`
      })
      .join(' ')
    return parseCardBackModeFromText(extText)
  }
  return null
}

/** 规格文字：同一背面 / 不同背面 / 背面待确认（存量未补选）。 */
export function cardBackModeSpecText(
  values: Record<string, unknown> | null | undefined,
): string {
  const mode = resolveCardBackMode(values)
  return mode ? CARD_BACK_MODE_LABELS[mode] : '背面待确认'
}
