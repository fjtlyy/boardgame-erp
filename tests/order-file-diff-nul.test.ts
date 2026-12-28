vi.mock('server-only', () => ({}))
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { sanitizeDbJsonValue, sanitizeDbText, sanitizeDbTextOrNull } from '@/lib/text-sanitize'
import { extractPrintMeta } from '@/server/print-file-diff'
import { computeArtworkDiffSafely } from '@/server/order-files'

/**
 * 2026-12-28 事故回归：上传盒子 V2 印刷稿时版本对比抽出的图层名含
 * NUL/乱码，diff_summary jsonb 入库被 PostgreSQL 22P05 拒绝，整笔上传
 * 回滚且页面只显示笼统出错。修复：入库清洗 + UTF-16 图层名正确解码 +
 * 对比失败降级（文件照常保存、标注 diff_failed 可重试）。
 * 真实数据库执行验证（PGlite 全迁移链）见预览报告，合成数据不用真实订单。
 */

const NUL = String.fromCharCode(0)
const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('入库文本清洗', () => {
  it('剥 NUL/控制符，保留中文英文与换行制表', () => {
    expect(sanitizeDbText(`图层${NUL}名\u0007\u001B[31m Box\tv2\n第二行`)).toBe('图层名[31m Box\tv2\n第二行')
    expect(sanitizeDbText('þÿVþ\\B' + NUL)).not.toContain(NUL)
  })
  it('孤立代理项剥离，正常代理对保留', () => {
    expect(sanitizeDbText('a\uD800b\uDC00c')).toBe('abc')
    expect(sanitizeDbText('😀')).toBe('😀')
  })
  it('jsonb 深清洗：字符串与键都洗', () => {
    const dirty = [{ kind: 'layers', label: `图层${NUL}变化`, detail: `无图层 → þÿ${NUL}盒子` }]
    const cleaned = sanitizeDbJsonValue(dirty)
    expect(JSON.stringify(cleaned)).not.toContain('\\u0000')
    expect(cleaned[0].detail).toContain('盒子')
  })
  it('全是控制符的摘要降为 null，空串保持空串', () => {
    expect(sanitizeDbTextOrNull(NUL + '\u0001')).toBeNull()
    expect(sanitizeDbTextOrNull('')).toBe('')
    expect(sanitizeDbTextOrNull(null)).toBeNull()
  })
})

describe('PDF 图层名解码', () => {
  // 合成 PDF：OCG 图层名字面串为 UTF-16BE 带 BOM（事故同型），另一图层为十六进制串
  const utf16beLiteral = (text: string) => {
    let out = 'þÿ'
    for (const ch of text) {
      const code = ch.charCodeAt(0)
      // PDF 字面串里反斜杠/括号字节须转义写出（层=U+5C42 高字节即反斜杠）
      for (const b of [code >> 8, code & 0xff]) {
        if (b === 0x5c || b === 0x28 || b === 0x29) out += '\\'
        out += String.fromCharCode(b)
      }
    }
    return out
  }
  it('字面串 UTF-16BE 图层名正确解码且无 NUL', async () => {
    const pdf = Buffer.from(
      `%PDF-1.6\n1 0 obj<</Type/OCG/Name(${utf16beLiteral('盒子图层')})>>endobj\n` +
      `2 0 obj<</Type/OCG/Name<FEFF${[...'刀模层'].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>>>endobj\n%%EOF`,
      'latin1',
    )
    const meta = await extractPrintMeta(pdf)
    expect(meta?.layers).toContain('盒子图层')
    expect(meta?.layers).toContain('刀模层')
    expect(JSON.stringify(meta)).not.toContain('\\u0000')
  })
  it('专色名坏百分号编码不抛错', async () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</ColorSpace<</CS1[/Separation/PANTONE#ZZ#2/DeviceCMYK]>>>>endobj\n%%EOF',
    )
    const meta = await extractPrintMeta(pdf)
    expect(meta?.spotColors.join()).toContain('PANTONE')
  })
})

describe('对比失败降级不拖垮上传', () => {
  const buf = new Uint8Array([37, 80, 68, 70])
  it('diff 生成抛错 → diff_failed 标注，aiSummary 为 null', async () => {
    const r = await computeArtworkDiffSafely(
      { beforeBuf: buf, beforeName: 'box.pdf', afterBuf: buf, afterName: 'box.pdf' },
      { build: async () => { throw new Error('boom') } },
    )
    expect(r.diffFailed).toBe(true)
    expect(r.diff[0].kind).toBe('diff_failed')
    expect(r.diff[0].label).toContain('文件已保存')
    expect(r.aiSummary).toBeNull()
  })
  it('diff 含 NUL 乱码 → 清洗后返回，AI 摘要抛错只降级摘要', async () => {
    const r = await computeArtworkDiffSafely(
      { beforeBuf: buf, beforeName: 'box.pdf', afterBuf: buf, afterName: 'box.pdf' },
      {
        build: async () => [{ kind: 'layers', label: '图层变化', detail: `无图层 → þÿ${NUL}盒子` }],
        summarize: async () => { throw new Error('llm down') },
      },
    )
    expect(r.diffFailed).toBe(false)
    expect(JSON.stringify(r.diff)).not.toContain('\\u0000')
    expect(r.aiSummary).toBeNull()
  })
})

describe('写路径清洗扫描（防同类再犯）', () => {
  it('order-files 三处 diff/ai 入库都过清洗', () => {
    const src = read('src/server/order-files.ts')
    expect(src).toContain('JSON.stringify(sanitizeDbJsonValue(diffSummary))')
    expect(src).toContain('JSON.stringify(sanitizeDbJsonValue(diff))')
    expect((src.match(/sanitizeDbTextOrNull\(aiSummary\)/g) ?? []).length).toBeGreaterThanOrEqual(3)
    expect(src).toContain("kind: 'diff_failed'")
    expect(src).toContain('export async function recomputeOrderFileDiff')
  })
  it('发票抽字/批注/实体审计入库前清洗', () => {
    expect(read('src/server/incoming-invoice-pdf.ts')).toContain('sanitizeDbText(allLines.join')
    expect(read('src/server/order-file-annotations.ts')).toContain('sanitizeDbText(v.value.body)')
    expect(read('src/server/entity-audit.ts')).toContain('JSON.stringify(sanitizeDbJsonValue(diff.after))')
  })
  it('上传接口 500 带具体中文原因与 requestId，分片不外泄原始错误', () => {
    const files = read('src/app/api/orders/[id]/files/route.ts')
    expect(files).toContain('文件未保存')
    expect(files).toContain('requestId=${requestId}')
    const chunk = read('src/app/api/orders/[id]/files/chunk/route.ts')
    expect(chunk).not.toContain('e instanceof Error?e.message')
    expect(chunk).toContain('文件未保存')
  })
})
