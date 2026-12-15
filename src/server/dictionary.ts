import 'server-only'

import { query, withTransaction } from '@/lib/db'

import { requireUser } from './auth'

export type DictionaryEntry = {
  value: string
  label: string | null
  usageCount: number
}

/** 取某个 group 下的所有候选（按使用次数 / 最近使用排序） */
export async function listDictionary(groupKey: string, limit = 50): Promise<DictionaryEntry[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  const r = await query<{ value: string; label: string | null; usage_count: number }>(
    `SELECT value, label, usage_count
     FROM erp.dictionary
     WHERE group_key = $1
     ORDER BY usage_count DESC, last_used_at DESC
     LIMIT $2`,
    [groupKey, limit],
  )
  return r.rows.map((row) => ({ value: row.value, label: row.label, usageCount: row.usage_count }))
}

/** 一次性预取多个 group（首屏展开表单时用） */
export async function listDictionaryGroups(
  groupKeys: readonly string[],
): Promise<Record<string, DictionaryEntry[]>> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  if (groupKeys.length === 0) return {}
  const r = await query<{ group_key: string; value: string; label: string | null; usage_count: number }>(
    `SELECT group_key, value, label, usage_count
     FROM erp.dictionary
     WHERE group_key = ANY($1::text[])
     ORDER BY group_key, usage_count DESC, last_used_at DESC`,
    [groupKeys],
  )
  const out: Record<string, DictionaryEntry[]> = {}
  for (const k of groupKeys) out[k] = []
  for (const row of r.rows) {
    out[row.group_key]?.push({ value: row.value, label: row.label, usageCount: row.usage_count })
  }
  return out
}

/** 单个 upsert（自学习写入） */
export async function touchDictionary(
  groupKey: string,
  value: string,
  userId?: string,
): Promise<void> {
  if (!value || !value.trim()) return
  await query(`SELECT erp.dictionary_touch($1, $2, $3)`, [groupKey, value.trim(), userId ?? null])
}

/** 批量 upsert（保存合同时一次性把所有 datalist 字段写入字典） */
export async function touchDictionaryBatch(
  entries: ReadonlyArray<{ groupKey: string; value: string }>,
  userId?: string,
): Promise<void> {
  const valid = entries.filter((e) => e.value && e.value.trim())
  if (valid.length === 0) return
  await withTransaction(async (client) => {
    for (const e of valid) {
      await client.query(`SELECT erp.dictionary_touch($1, $2, $3)`, [
        e.groupKey,
        e.value.trim(),
        userId ?? null,
      ])
    }
  })
}
