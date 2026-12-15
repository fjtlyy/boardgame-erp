'use server'

import { collectExtensionDictionaryTouches } from '@/config/accessory-extensions-schema'
import {
  collectDictKeys,
  getAccessorySchema,
  requireAccessoryDef,
} from '@/config/accessoryConfig'
import type { DatalistField } from '@/config/accessory-types'
import { generateAccessorySku } from '@/lib/accessory-sku'

import { requireUser } from './auth'
import { touchDictionaryBatch } from './dictionary'

export type ValidateResult =
  | { ok: true; values: Record<string, unknown>; touchedDictKeys: string[] }
  | {
      ok: false
      errors: Array<{ path: string[]; message: string }>
    }

/**
 * 服务端：
 *   1) 用 Zod 二次校验配件 values（前端可能被绕过）
 *   2) 把所有 datalist 字段值 upsert 到 dictionary（自学习）
 *   3) 返回已清理的 values（供调用方写入 orders.components.items[].values）
 */
export async function validateAndPersistAccessoryValues(
  code: string,
  rawValues: Record<string, unknown>,
): Promise<ValidateResult> {
  await requireUser()
  const def = requireAccessoryDef(code)
  const schema = getAccessorySchema(code)

  const parsed = schema.safeParse(rawValues)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        path: i.path.map(String),
        message: i.message,
      })),
    }
  }

  let data = { ...(parsed.data as Record<string, unknown>) }
  const skuMissing =
    data.sku === undefined ||
    data.sku === null ||
    (typeof data.sku === 'string' && data.sku.trim() === '')
  if (skuMissing) {
    data = { ...data, sku: generateAccessorySku() }
  }

  // 收集所有 datalist 字段并把当前值写入字典
  const datalistEntries: Array<{ groupKey: string; value: string }> = []
  for (const section of def.sections) {
    for (const field of section.fields) {
      if (field.kind !== 'datalist') continue
      const dl = field as DatalistField
      const v = data[dl.id]
      if (typeof v === 'string' && v.trim()) {
        datalistEntries.push({ groupKey: dl.dictKey, value: v })
      }
    }
  }

  const dictBatch = [...datalistEntries, ...collectExtensionDictionaryTouches(data.extensions)]
  if (dictBatch.length > 0) {
    await touchDictionaryBatch(dictBatch)
  }

  const touched = new Set(dictBatch.map((e) => e.groupKey))

  return {
    ok: true,
    values: data,
    touchedDictKeys: Array.from(touched),
  }
}

/** 公开版本：列出当前注册的所有 dict keys（首屏预取用）*/
export async function getAllDictKeys(): Promise<string[]> {
  await requireUser() // 纵深防御：读入口自身校验登录，不只靠 middleware
  return collectDictKeys()
}
