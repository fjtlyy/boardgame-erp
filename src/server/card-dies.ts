import 'server-only'

import { query } from '@/lib/db'
import {
  matchDies,
  parseDieModel,
  type CardDie,
  type DieMatchResult,
} from '@/lib/die-match'
import { DIE_SEED_MODELS } from '@/lib/die-seed-data'

import { extractTableRows } from './assistant-file-import'
import { requireUser } from './auth'

/**
 * 已有卡牌刀模数据层。登录可查（匹配/列表），维护（新增/编辑/停用/导入）由
 * API 层校验管理员。迁移 0039 未跑时只读兜底为种子清单并标注 migrated=false，
 * 写操作明确报错引导先迁移，不静默假装保存。
 */

export type CardDieRow = CardDie & { id: string }

function seedDies(): CardDieRow[] {
  return DIE_SEED_MODELS.map((model, i) => {
    const p = parseDieModel(model)!
    return { id: `seed-${i}`, ...p, active: true }
  })
}

function isMissingTable(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === '42P01'
}

export async function listCardDies(): Promise<{ dies: CardDieRow[]; migrated: boolean }> {
  await requireUser()
  try {
    const r = await query<{
      id: string
      model: string
      width_mm: string
      height_mm: string
      corner_radius_mm: string | null
      note: string
      active: boolean
    }>(
      `SELECT id, model, width_mm, height_mm, corner_radius_mm, note, active
       FROM erp.card_dies ORDER BY width_mm, height_mm, model`,
    )
    return {
      migrated: true,
      dies: r.rows.map((row) => ({
        id: row.id,
        model: row.model,
        widthMm: Number(row.width_mm),
        heightMm: Number(row.height_mm),
        cornerRadiusMm: row.corner_radius_mm == null ? null : Number(row.corner_radius_mm),
        note: row.note,
        active: row.active,
      })),
    }
  } catch (e) {
    if (isMissingTable(e)) return { dies: seedDies(), migrated: false }
    throw e
  }
}

export async function matchCardDies(size: {
  widthMm: number
  heightMm: number
}): Promise<{ result: DieMatchResult; migrated: boolean }> {
  const { dies, migrated } = await listCardDies()
  return { result: matchDies(size, dies), migrated }
}

export type CardDieInput = {
  model: string
  widthMm?: number
  heightMm?: number
  cornerRadiusMm?: number | null
  note?: string
  active?: boolean
}

function normalizeInput(input: CardDieInput): Required<Omit<CardDieInput, 'cornerRadiusMm'>> & {
  cornerRadiusMm: number | null
} {
  const model = input.model?.trim()
  if (!model || model.length > 120) throw new Error('刀模型号不能为空且不超过 120 字')
  const parsed = parseDieModel(model)
  const widthMm = input.widthMm ?? parsed?.widthMm
  const heightMm = input.heightMm ?? parsed?.heightMm
  if (!(widthMm && widthMm > 0 && widthMm <= 1000 && heightMm && heightMm > 0 && heightMm <= 1000)) {
    throw new Error('宽高须为 0–1000mm；型号无法解析宽高时请手动填写')
  }
  const cornerRadiusMm =
    input.cornerRadiusMm === undefined ? (parsed?.cornerRadiusMm ?? null) : input.cornerRadiusMm
  if (cornerRadiusMm != null && !(cornerRadiusMm >= 0 && cornerRadiusMm <= 100)) {
    throw new Error('圆角半径须为 0–100mm')
  }
  return {
    model,
    widthMm,
    heightMm,
    cornerRadiusMm,
    note: (input.note ?? parsed?.note ?? '').trim().slice(0, 200),
    active: input.active ?? true,
  }
}

export async function upsertCardDie(
  input: CardDieInput,
  userId: string,
  id?: string,
): Promise<void> {
  const v = normalizeInput(input)
  try {
    if (id) {
      const r = await query(
        `UPDATE erp.card_dies
         SET model=$2, width_mm=$3, height_mm=$4, corner_radius_mm=$5, note=$6, active=$7, updated_by=$8
         WHERE id=$1`,
        [id, v.model, v.widthMm, v.heightMm, v.cornerRadiusMm, v.note, v.active, userId],
      )
      if (r.rowCount === 0) throw new Error('刀模不存在或已被删除')
    } else {
      await query(
        `INSERT INTO erp.card_dies (model, width_mm, height_mm, corner_radius_mm, note, active, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
         ON CONFLICT (model) DO UPDATE SET width_mm=EXCLUDED.width_mm, height_mm=EXCLUDED.height_mm,
           corner_radius_mm=EXCLUDED.corner_radius_mm, note=EXCLUDED.note, active=EXCLUDED.active,
           updated_by=EXCLUDED.updated_by`,
        [v.model, v.widthMm, v.heightMm, v.cornerRadiusMm, v.note, v.active, userId],
      )
    }
  } catch (e) {
    if (isMissingTable(e)) throw new Error('刀模表还没迁移（0039），请先部署迁移再维护')
    if ((e as { code?: string }).code === '23505') throw new Error('该刀模型号已存在')
    throw e
  }
}

/** Excel/CSV 导入更新：扫描全部单元格，凡能解析为刀模型号的去重 upsert（兼容原清单版式） */
export async function importCardDies(
  kind: string,
  buffer: Uint8Array,
  userId: string,
): Promise<{ imported: number; models: string[] }> {
  const rows = extractTableRows(kind, buffer)
  const models = new Set<string>()
  for (const row of rows) {
    for (const cell of row) {
      const text = String(cell ?? '').trim()
      // 只收以尺寸开头的型号文本，避免把序号/表头误导入
      if (/^\d+(?:\.\d+)?\s*[xX×*]/.test(text) && parseDieModel(text)) models.add(text)
    }
  }
  if (models.size === 0) throw new Error('文件里没有识别到刀模型号（如 63X88R3）')
  if (models.size > 2000) throw new Error('单次导入不超过 2000 条刀模')
  for (const model of models) await upsertCardDie({ model }, userId)
  return { imported: models.size, models: [...models] }
}
