import 'server-only'

import { getDocumentProxy } from 'unpdf'

import { sanitizeDbText } from '@/lib/text-sanitize'

/**
 * 从电子发票 PDF 提取文字层，并按坐标重建逐行文本。
 *
 * 直接用 extractText 会打乱购/销方左右两栏的顺序；按 y 坐标分行、
 * 行内按 x 排序后，版式与 pdftotext -layout 基本一致，解析器可按行处理。
 *
 * 无文字层（扫描件/图片 PDF）时抛 NO_TEXT_LAYER：本期不做 OCR，
 * 后续可在调用方 catch 后接 OCR 服务兜底。
 */
export const MAX_PDF_PAGES = 20

export class InvalidPdfError extends Error {
  code = 'INVALID_PDF' as const
  constructor(message: string) { super(message) }
}

export class NoTextLayerError extends Error {
  code = 'NO_TEXT_LAYER' as const
  constructor() {
    super('PDF 没有可提取的文字层（可能是扫描件），本期暂不支持 OCR，请手动录入或换电子发票原件')
  }
}

type TextItem = { str: string; x: number; y: number; width: number }

export async function extractPdfTextLines(buffer: Uint8Array): Promise<string> {
  let pdf
  try {
    // pdf.js 会 transfer（detach）传入的 ArrayBuffer，提取后原 buffer 长度变 0；
    // 调用方还要用原 buffer 做发票二次解析/哈希/落库，必须传副本。
    pdf = await getDocumentProxy(buffer.slice())
  } catch {
    throw new InvalidPdfError('PDF 文件损坏或无法解析，请换电子发票原件')
  }
  if (pdf.numPages > MAX_PDF_PAGES) {
    throw new InvalidPdfError(`PDF 页数 ${pdf.numPages} 超过 ${MAX_PDF_PAGES} 页上限`)
  }
  const allLines: string[] = []

  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo)
    const content = await page.getTextContent()
    const items: TextItem[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue
      items.push({
        str: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
      })
    }
    items.sort((a, b) => b.y - a.y || a.x - b.x)

    const rows: { y: number; items: TextItem[] }[] = []
    for (const item of items) {
      const row = rows.find((r) => Math.abs(r.y - item.y) < 2)
      if (row) row.items.push(item)
      else rows.push({ y: item.y, items: [item] })
    }
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x)
      let line = ''
      let prevEnd: number | null = null
      let prevStr = ''
      for (const item of row.items) {
        if (prevEnd !== null) {
          const gap = item.x - prevEnd
          // 数量/单价等数字列间距可小至约 3pt，阈值过大会把两列粘成一个数字
          // （如 1856 与 5.8407… 粘成 18565.8407…）；数字边界小间距也分隔
          const digitBoundary = /\d$/.test(prevStr) && /^\d/.test(item.str)
          if (gap > 1.5 || (digitBoundary && gap > 0.3)) line += '  '
        }
        line += item.str
        prevEnd = item.x + item.width
        prevStr = item.str
      }
      if (line.trim()) allLines.push(line.trim())
    }
  }

  // 抽取文字后续会进解析字段入库，先剥 NUL/控制符防 22P05
  const text = sanitizeDbText(allLines.join('\n'))
  if (text.replace(/\s/g, '').length < 20) throw new NoTextLayerError()
  return text
}
