const CN_NUM = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'] as const
const CN_INT_RADICE = ['', '拾', '佰', '仟'] as const
const CN_INT_UNITS = ['', '万', '亿', '兆'] as const
const CN_DEC_UNITS = ['角', '分'] as const

/**
 * 人民币中文大写金额（支持到分；四舍五入到 2 位小数）
 * 例：1234.56 -> 壹仟贰佰叁拾肆元伍角陆分
 */
export function toCnUpperMoney(input: number): string {
  if (!Number.isFinite(input)) return ''

  const negative = input < 0
  const n = Math.round(Math.abs(input) * 100) / 100
  if (n === 0) return '零元整'

  const [intPartRaw, decPartRaw = ''] = n.toFixed(2).split('.')
  const intPart = intPartRaw.replace(/^0+/, '') || '0'
  const decPart = decPartRaw.slice(0, 2)

  let out = ''

  // integer
  if (intPart === '0') {
    out = '零元'
  } else {
    let intStr = ''
    const len = intPart.length
    let zeroCount = 0

    for (let i = 0; i < len; i++) {
      const p = len - i - 1
      const d = Number(intPart.charAt(i))
      const quotient = Math.floor(p / 4)
      const modulus = p % 4

      if (d === 0) {
        zeroCount++
      } else {
        if (zeroCount > 0) {
          intStr += CN_NUM[0]
        }
        zeroCount = 0
        intStr += CN_NUM[d] + CN_INT_RADICE[modulus]
      }

      if (modulus === 0) {
        // group boundary (…, 万, 亿, 兆)
        if (zeroCount < 4) {
          intStr += CN_INT_UNITS[quotient]
        }
        zeroCount = 0
      }
    }

    // cleanup repeated 零
    intStr = intStr.replace(/零+/g, '零').replace(/零(万|亿|兆)/g, '$1').replace(/零+$/g, '')
    out = intStr + '元'
  }

  // decimal
  const jiao = Number(decPart.charAt(0))
  const fen = Number(decPart.charAt(1))
  if (jiao === 0 && fen === 0) {
    out += '整'
  } else {
    if (jiao > 0) out += CN_NUM[jiao] + CN_DEC_UNITS[0]
    if (jiao === 0 && fen > 0) out += '零'
    if (fen > 0) out += CN_NUM[fen] + CN_DEC_UNITS[1]
  }

  return negative ? '负' + out : out
}

