import 'server-only'

import { query, withTransaction } from '@/lib/db'

import { getAdminUser, requireUser } from './auth'
import { recordEntityAudit } from './entity-audit'

export type DictionaryEntry = {
  value: string
  label: string | null
  usageCount: number
  /** 停用后不再出现在候选里（迁移 0045；未迁移时恒为 true） */
  active: boolean
}

function isMissingActiveColumn(e: unknown): boolean {
  return (e as { code?: string })?.code === '42703'
}

/** 取某个 group 下的所有候选（按使用次数 / 最近使用排序） */
export async function listDictionary(groupKey: string, limit = 50): Promise<DictionaryEntry[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  try {
    const r = await query<{ value: string; label: string | null; usage_count: number }>(
      `SELECT value, label, usage_count
       FROM erp.dictionary
       WHERE group_key = $1 AND active = true
       ORDER BY usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [groupKey, limit],
    )
    return r.rows.map((row) => ({ value: row.value, label: row.label, usageCount: row.usage_count, active: true }))
  } catch (e) {
    if (!isMissingActiveColumn(e)) throw e
    // 0045 未跑：降级为旧查询（无停用概念），不拖垮表单候选
    const r = await query<{ value: string; label: string | null; usage_count: number }>(
      `SELECT value, label, usage_count
       FROM erp.dictionary
       WHERE group_key = $1
       ORDER BY usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [groupKey, limit],
    )
    return r.rows.map((row) => ({ value: row.value, label: row.label, usageCount: row.usage_count, active: true }))
  }
}

/** 一次性预取多个 group（首屏展开表单时用） */
export async function listDictionaryGroups(
  groupKeys: readonly string[],
): Promise<Record<string, DictionaryEntry[]>> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  if (groupKeys.length === 0) return {}
  let rows: Array<{ group_key: string; value: string; label: string | null; usage_count: number }>
  try {
    const r = await query<{ group_key: string; value: string; label: string | null; usage_count: number }>(
      `SELECT group_key, value, label, usage_count
       FROM erp.dictionary
       WHERE group_key = ANY($1::text[]) AND active = true
       ORDER BY group_key, usage_count DESC, last_used_at DESC`,
      [groupKeys],
    )
    rows = r.rows
  } catch (e) {
    if (!isMissingActiveColumn(e)) throw e
    const r = await query<{ group_key: string; value: string; label: string | null; usage_count: number }>(
      `SELECT group_key, value, label, usage_count
       FROM erp.dictionary
       WHERE group_key = ANY($1::text[])
       ORDER BY group_key, usage_count DESC, last_used_at DESC`,
      [groupKeys],
    )
    rows = r.rows
  }
  const out: Record<string, DictionaryEntry[]> = {}
  for (const k of groupKeys) out[k] = []
  for (const row of rows) {
    out[row.group_key]?.push({ value: row.value, label: row.label, usageCount: row.usage_count, active: true })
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

// ─── AI 总控第三批：字典维护（管理员；被引用值只停用、绝不硬删） ─────────────

/** 列出某组全部字典值（含已停用，供维护与消歧）；0045 未跑时 active 恒 true */
export async function listDictionaryAll(groupKey: string, limit = 200): Promise<DictionaryEntry[]> {
  await requireUser()
  try {
    const r = await query<{ value: string; label: string | null; usage_count: number; active: boolean }>(
      `SELECT value, label, usage_count, active
       FROM erp.dictionary
       WHERE group_key = $1
       ORDER BY active DESC, usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [groupKey, limit],
    )
    return r.rows.map((row) => ({
      value: row.value,
      label: row.label,
      usageCount: row.usage_count,
      active: row.active,
    }))
  } catch (e) {
    if (!isMissingActiveColumn(e)) throw e
    const r = await query<{ value: string; label: string | null; usage_count: number }>(
      `SELECT value, label, usage_count
       FROM erp.dictionary
       WHERE group_key = $1
       ORDER BY usage_count DESC, last_used_at DESC
       LIMIT $2`,
      [groupKey, limit],
    )
    return r.rows.map((row) => ({ value: row.value, label: row.label, usageCount: row.usage_count, active: true }))
  }
}

export type DictionaryMutationResult =
  | { ok: true; entry: DictionaryEntry }
  | { ok: false; error: string }

/**
 * 字典维护统一入口（仅管理员）：
 * - create：新增候选值（已存在则恢复启用，不重复建）；
 * - rename：改值（历史单据里的旧文本不回写，调用方须在确认卡警告）；
 * - disable：停用（被现有数据引用的值也只停用，绝不硬删）；
 * - restore：恢复启用。
 */
export async function mutateDictionary(input: {
  mode: 'create' | 'rename' | 'disable' | 'restore'
  groupKey: string
  value: string
  newValue?: string | null
  expectedBefore?: { exists: boolean; active: boolean; usageCount: number }
}): Promise<DictionaryMutationResult> {
  const admin = await getAdminUser()
  if (!admin) return { ok: false, error: '字典维护仅管理员可用' }
  const groupKey = input.groupKey.trim().slice(0, 80)
  const value = input.value.trim().slice(0, 200)
  if (!groupKey || !value) return { ok: false, error: '字典组与值不能为空' }
  try {
    return await withTransaction(async (client): Promise<DictionaryMutationResult> => {
      const cur = await client.query<{
        id: string; value: string; label: string | null; usage_count: number; active: boolean
      }>(
        `SELECT id, value, label, usage_count, active FROM erp.dictionary
         WHERE group_key = $1 AND lower(value::text) = lower($2) FOR UPDATE`,
        [groupKey, value],
      )
      const existing = cur.rows[0] ?? null
      if (input.expectedBefore) {
        const eb = input.expectedBefore
        if (
          eb.exists !== Boolean(existing) ||
          (existing && (eb.active !== existing.active || eb.usageCount !== existing.usage_count))
        ) {
          return { ok: false, error: '字典值在确认卡生成后已被修改，请重新下指令核对最新值' }
        }
      }
      const auditDict = async (
        entityId: string,
        action: 'create' | 'restore' | 'archive' | 'rename',
        before: Record<string, unknown> | null,
        after: Record<string, unknown> | null,
      ) => {
        await recordEntityAudit(client, {
          entityType: 'dictionary',
          entityId,
          entityLabel: `${groupKey}·${value}`,
          action,
          actorId: admin.id,
          before,
          after,
        })
      }
      if (input.mode === 'create') {
        if (existing) {
          if (existing.active) return { ok: false, error: `字典里已有「${existing.value}」，无需重复新增` }
          const r = await client.query<{ id: string; value: string; label: string | null; usage_count: number; active: boolean }>(
            `UPDATE erp.dictionary SET active = true
             WHERE group_key = $1 AND lower(value::text) = lower($2)
             RETURNING id, value, label, usage_count, active`,
            [groupKey, value],
          )
          const row = r.rows[0]
          await auditDict(row.id, 'restore',
            { groupKey, value: existing.value, active: false },
            { groupKey, value: row.value, active: true })
          return { ok: true, entry: { value: row.value, label: row.label, usageCount: row.usage_count, active: row.active } }
        }
        const r = await client.query<{ id: string; value: string; label: string | null; usage_count: number; active: boolean }>(
          `INSERT INTO erp.dictionary (group_key, value, usage_count, created_by, active)
           VALUES ($1, $2, 0, $3, true)
           RETURNING id, value, label, usage_count, active`,
          [groupKey, value, admin.id],
        )
        const row = r.rows[0]
        await auditDict(row.id, 'create', null, { groupKey, value: row.value, active: true })
        return { ok: true, entry: { value: row.value, label: row.label, usageCount: row.usage_count, active: row.active } }
      }
      if (!existing) return { ok: false, error: `字典里没有「${value}」，请先查字典核对` }
      if (input.mode === 'disable' || input.mode === 'restore') {
        const target = input.mode === 'restore'
        if (existing.active === target) {
          return { ok: false, error: target ? `「${existing.value}」已经是启用状态` : `「${existing.value}」已经停用` }
        }
        const r = await client.query<{ id: string; value: string; label: string | null; usage_count: number; active: boolean }>(
          `UPDATE erp.dictionary SET active = $3
           WHERE group_key = $1 AND lower(value::text) = lower($2)
           RETURNING id, value, label, usage_count, active`,
          [groupKey, value, target],
        )
        const row = r.rows[0]
        await auditDict(row.id, target ? 'restore' : 'archive',
          { groupKey, value: existing.value, active: existing.active },
          { groupKey, value: row.value, active: row.active })
        return { ok: true, entry: { value: row.value, label: row.label, usageCount: row.usage_count, active: row.active } }
      }
      // rename
      const newValue = (input.newValue ?? '').trim().slice(0, 200)
      if (!newValue) return { ok: false, error: '请给出改名后的新值' }
      const clash = await client.query(
        `SELECT 1 FROM erp.dictionary
         WHERE group_key = $1 AND lower(value::text) = lower($2) AND lower(value::text) <> lower($3)`,
        [groupKey, newValue, value],
      )
      if (clash.rows[0]) return { ok: false, error: `字典里已有「${newValue}」，改名会冲突，请先停用或合并` }
      const r = await client.query<{ id: string; value: string; label: string | null; usage_count: number; active: boolean }>(
        `UPDATE erp.dictionary SET value = $3
         WHERE group_key = $1 AND lower(value::text) = lower($2)
         RETURNING id, value, label, usage_count, active`,
        [groupKey, value, newValue],
      )
      const row = r.rows[0]
      await auditDict(row.id, 'rename',
        { groupKey, value: existing.value, active: existing.active },
        { groupKey, value: row.value, active: row.active })
      return { ok: true, entry: { value: row.value, label: row.label, usageCount: row.usage_count, active: row.active } }
    })
  } catch (e) {
    if (isMissingActiveColumn(e)) {
      return { ok: false, error: '字典停用功能需先部署迁移 0045，请部署后再试' }
    }
    throw e
  }
}
