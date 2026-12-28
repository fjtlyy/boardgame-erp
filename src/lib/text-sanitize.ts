/**
 * 入库文本清洗（2026-12-28 事故：印刷稿版本对比从 PDF 抽出的图层名含
 * NUL 与乱码控制符，diff_summary jsonb 入库被 PostgreSQL 以 22P05
 * 「unsupported Unicode escape sequence」拒绝，整笔上传回滚）。
 *
 * PostgreSQL text/jsonb 不接受 U+0000，jsonb 还拒绝 \u0000 转义；
 * PDF 原始字符串（UTF-16BE 图层名、未解码的文字层）很容易带出这类字符。
 * 一切由文件抽取/模型生成、最终写进 text/jsonb 列的字符串，入库前
 * 必须过这里：剥离 NUL 与不可打印控制符，保留正常中英文与 \t \n \r。
 */

// C0 控制符（保留 \t \n \r）、DEL、C1 控制符
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g
// 孤立代理项（乱码解码常见产物，JSON.stringify 会原样输出 \udXXX 转义）
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export function sanitizeDbText(value: string): string {
  return value.replace(CONTROL_CHARS, '').replace(LONE_SURROGATE, '')
}

export function sanitizeDbTextOrNull(value: string | null | undefined): string | null {
  if (value == null) return null
  const cleaned = sanitizeDbText(value)
  return cleaned === '' && value !== '' ? null : cleaned
}

/** 深度清洗将要 JSON.stringify 进 jsonb 列的值（字符串与对象键都洗）。 */
export function sanitizeDbJsonValue<T>(value: T): T {
  if (typeof value === 'string') return sanitizeDbText(value) as T
  if (Array.isArray(value)) return value.map((v) => sanitizeDbJsonValue(v)) as T
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[sanitizeDbText(k)] = sanitizeDbJsonValue(v)
    }
    return out as T
  }
  return value
}
