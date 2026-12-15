import { z } from 'zod'

/**
 * 日期字段输入校验：前端 <input type="date"> 发送 YYYY-MM-DD 或 null，
 * 数据库列也是 date。自由字符串会把格式错误拖到数据库层才报错，
 * 这里在入口统一校验为真实存在的日期。
 * 空字符串按“未填写”处理（转 null），与前端 `value || null` 语义一致。
 */
export function isValidDateString(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(2000, month - 1, day))
  d.setUTCFullYear(year)
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

export const optionalDateString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .pipe(
    z
      .string()
      .refine(isValidDateString, '日期格式应为 YYYY-MM-DD 且为真实日期')
      .nullable(),
  )
  .optional()
  .nullable()
