import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { extractPdfTextLines } from '@/server/incoming-invoice-pdf'
import { validateImportFile } from '@/lib/assistant-file-import'

/** 合成最小 PDF（带文字层），不含任何真实发票信息。 */
function makeSyntheticPdf(text: string): Uint8Array {
  const content = `BT /F1 24 Tf 100 700 Td (${text}) Tj ET`
  const pdf = [
    '%PDF-1.4',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj',
    `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj`,
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj',
    'trailer<</Root 1 0 R>>',
    '%%EOF',
  ].join('\n')
  return new Uint8Array(Buffer.from(pdf, 'latin1'))
}

describe('发票 PDF 上传 buffer 不被提取 detach', () => {
  it('同一 buffer 可提取两次且长度不变（手机聊天预览后二次解析）', async () => {
    const buffer = makeSyntheticPdf('Synthetic Invoice Preview Text 123456')
    const size = buffer.byteLength
    const first = await extractPdfTextLines(buffer)
    expect(first).toContain('Synthetic Invoice')
    // pdf.js transfer 后原 buffer 会变 0 字节，二次解析误报“文件为空”
    expect(buffer.byteLength).toBe(size)
    const second = await extractPdfTextLines(buffer)
    expect(second).toContain('Synthetic Invoice')
    expect(buffer.byteLength).toBe(size)
  })

  it('真空文件明确报为空文件，不与解析失败混淆', () => {
    const r = validateImportFile({
      fileName: 'digital_synthetic.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 0,
      head: new Uint8Array(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('为空文件')
  })

  it('类型错误明确报类型不支持，不误报为空', () => {
    const r = validateImportFile({
      fileName: 'digital_synthetic.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 128,
      head: new TextEncoder().encode('not a pdf at all........'),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).not.toContain('为空')
    }
  })
})

describe('发票 PDF 坐标重建列间距', () => {
  it('数量与单价列间距约 3pt 时不粘连成一个数字', async () => {
    // 两个文本项：1856 在 x=100，单价紧随其后（间距约 3pt），仿真实数电发票版式
    const content =
      'BT /F1 12 Tf 40 700 Td (Synthetic) Tj ET BT /F1 12 Tf 100 700 Td (1856) Tj ET BT /F1 12 Tf 130 700 Td (5.8407079646018) Tj ET'
    const pdf = [
      '%PDF-1.4',
      '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj',
      `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj`,
      '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj',
      'trailer<</Root 1 0 R>>',
      '%%EOF',
    ].join('\n')
    const text = await extractPdfTextLines(new Uint8Array(Buffer.from(pdf, 'latin1')))
    expect(text).toContain('1856')
    expect(text).toContain('5.8407079646018')
    expect(text).not.toContain('18565.8407079646018')
  })
})
