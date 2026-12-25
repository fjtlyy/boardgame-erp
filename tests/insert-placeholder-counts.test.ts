import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * 手写 INSERT 字段数 / VALUES 表达式数一致性回归
 * （2026-12-25 事故：进项发票保存 INSERT 28 个字段只有 27 个表达式，
 * PostgreSQL 42601 使任何发票都保存不了，台账为空；单测没执行真实
 * SQL、也没数占位符，所以一直没发现）。
 *
 * 本测试静态扫描 src 下全部手写 INSERT INTO ... (字段) VALUES (...)
 * 并断言两者数量相等；动态拼字段的 INSERT（如报关单 cols.join）
 * 与 INSERT ... SELECT 跳过并计数，防止扫描器静默扫不到东西。
 * 修复时另在隔离 PGlite 真实执行 saveIncomingInvoice 全路径验证
 * （合成数据）：修复前复现 42601，修复后保存成功且明细/审计齐全。
 */

function listSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full))
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(full)
  }
  return out
}

/** 从 start 处的 '(' 开始提取配平括号内的文本，跳过字符串字面量。 */
function extractParen(text: string, start: number): { inner: string; end: number } | null {
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++
        else inString = false
      }
    } else if (ch === "'") {
      inString = true
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth === 0) return { inner: text.slice(start + 1, i), end: i }
    }
  }
  return null
}

/** 按顶层逗号拆分（括号内、字符串内的逗号不拆）。 */
function splitTopLevel(s: string): string[] {
  const parts: string[] = []
  let depth = 0
  let inString = false
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      cur += ch
      if (ch === "'") {
        if (s[i + 1] === "'") {
          cur += s[i + 1]
          i++
        } else {
          inString = false
        }
      }
    } else if (ch === "'") {
      inString = true
      cur += ch
    } else if (ch === '(') {
      depth++
      cur += ch
    } else if (ch === ')') {
      depth--
      cur += ch
    } else if (ch === ',' && depth === 0) {
      parts.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

type InsertScan = {
  checked: number
  skippedDynamic: number
  skippedSelect: number
  mismatches: string[]
  incomingInvoice: { columns: number; values: number; tail: string[] } | null
}

function scanInserts(): InsertScan {
  const srcDir = path.resolve(__dirname, '../src')
  const result: InsertScan = {
    checked: 0,
    skippedDynamic: 0,
    skippedSelect: 0,
    mismatches: [],
    incomingInvoice: null,
  }
  for (const file of listSourceFiles(srcDir)) {
    const text = readFileSync(file, 'utf8')
    const re = /INSERT\s+INTO\s+([\w."]+)\s*\(/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const cols = extractParen(text, m.index + m[0].length - 1)
      if (!cols) continue
      const rest = text.slice(cols.end + 1, cols.end + 401)
      const vm = /^\s*VALUES\s*\(/i.exec(rest)
      if (!vm) {
        if (/^\s*SELECT/i.test(rest)) result.skippedSelect++
        else result.skippedDynamic++
        continue
      }
      const vals = extractParen(rest, vm[0].length - 1)
      if (!vals) continue
      if (cols.inner.includes('${') || vals.inner.includes('${')) {
        result.skippedDynamic++
        continue
      }
      const columns = splitTopLevel(cols.inner)
      const values = splitTopLevel(vals.inner)
      result.checked++
      const line = text.slice(0, m.index).split('\n').length
      if (columns.length !== values.length) {
        result.mismatches.push(
          `${path.relative(srcDir, file)}:${line} INSERT INTO ${m[1]} ` +
            `字段 ${columns.length} 个、VALUES 表达式 ${values.length} 个`,
        )
      }
      if (m[1] === 'erp.incoming_invoices') {
        result.incomingInvoice = {
          columns: columns.length,
          values: values.length,
          tail: values.slice(-3),
        }
      }
    }
  }
  return result
}

describe('手写 INSERT 字段数与 VALUES 表达式数', () => {
  it('src 下全部静态 INSERT 两者数量相等（防 42601 保存全灭）', () => {
    const scan = scanInserts()
    // 扫描器必须真的扫到东西，避免路径变化后静默全绿
    expect(scan.checked).toBeGreaterThanOrEqual(70)
    expect(scan.mismatches).toEqual([])
  })

  it('进项发票保存 INSERT：28 字段 28 表达式，created_by/updated_by 共用 $27', () => {
    const scan = scanInserts()
    expect(scan.incomingInvoice).not.toBeNull()
    expect(scan.incomingInvoice!.columns).toBe(28)
    expect(scan.incomingInvoice!.values).toBe(28)
    expect(scan.incomingInvoice!.tail).toEqual(['$26', '$27', '$27'])
  })
})
