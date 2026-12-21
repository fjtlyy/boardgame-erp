import { NextResponse, type NextRequest } from 'next/server'

import { isAiFileName, isPdfCompatibleHead, isPreviewableImage, parseRange } from '@/lib/order-files'
import { logServerError } from '@/lib/server-errors'
import { getCurrentUser } from '@/server/auth'
import { downloadOrderFile } from '@/server/order-files'
import { readStored } from '@/server/order-file-storage'

export const dynamic = 'force-dynamic'

function mimeOf(fileName: string, mimeType: string): string {
  if (mimeType && mimeType !== 'application/octet-stream') return mimeType
  if (/\.pdf$/i.test(fileName)) return 'application/pdf'
  if (/\.png$/i.test(fileName)) return 'image/png'
  if (/\.jpe?g$/i.test(fileName)) return 'image/jpeg'
  if (/\.webp$/i.test(fileName)) return 'image/webp'
  if (/\.gif$/i.test(fileName)) return 'image/gif'
  return mimeType || 'application/octet-stream'
}


/**
 * GET /api/order-files/[id]/download — 下载/预览（登录可用，相对路径同源）。
 * PDF/图片 inline 同源 iframe 预览（SAMEORIGIN + frame-ancestors 'self'），
 * 支持 Range 分段（大 PDF 边下边看）；download=1 强制 attachment。
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 })
  try {
    const { id } = await params
    const file = await downloadOrderFile(id)
    if (!file) return NextResponse.json({ ok: false, error: 'NOT_FOUND' }, { status: 404 })
    const wantDownload = req.nextUrl.searchParams.get('download') === '1'
    let mimeType = mimeOf(file.fileName, file.mimeType)
    // .ai 只有 PDF 兼容版（文件头 %PDF-）能按 PDF 内嵌预览；非兼容版预览时明确提示另存，
    // 下载（download=1）仍给原文件。文件头以实际字节为准，不信任扩展名/存储 MIME。
    if (isAiFileName(file.fileName) && !wantDownload) {
      let head: Uint8Array
      if ('stream' in file) {
        const chunks: Buffer[] = []
        for await (const c of readStored(file.storagePath,file.storageKind, { start: 0, end: 4 })) chunks.push(Buffer.from(c as Buffer))
        head = Buffer.concat(chunks)
      } else head = file.buffer.subarray(0, 5)
      if (isPdfCompatibleHead(head)) mimeType = 'application/pdf'
      else {
        const esc = file.fileName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:system-ui;padding:24px;line-height:1.7"><h3>此 AI 文件不是 PDF 兼容版，无法直接预览</h3><p>「${esc}」保存时未勾选「创建 PDF 兼容文件」，浏览器无法内嵌显示。请在 Illustrator 中另存为 PDF 兼容版（或导出 PDF）后重新上传；原文件可照常下载。</p><p><a href="?download=1">下载原文件</a></p></body></html>`
        return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" } })
      }
    }
    const inline = !wantDownload &&
      (isPreviewableImage(mimeType) || mimeType === 'application/pdf')
    const size = 'stream' in file ? file.sizeBytes : file.buffer.length
    const range = parseRange(req.headers.get('range'), size)
    if (range === 'invalid') {
      return new NextResponse(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    }
    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      ...(inline
        ? { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" }
        : { 'Content-Security-Policy': 'sandbox' }),
    }
    if (range) {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`
      headers['Content-Length'] = String(range.end - range.start + 1)
      const body = 'stream' in file
        ? (readStored(file.storagePath,file.storageKind, range) as unknown as BodyInit)
        : new Uint8Array(file.buffer.subarray(range.start, range.end + 1))
      return new NextResponse(body, { status: 206, headers })
    }
    headers['Content-Length'] = String(size)
    const body = 'stream' in file ? (file.stream as unknown as BodyInit) : new Uint8Array(file.buffer)
    return new NextResponse(body, { headers })
  } catch (e) {
    const requestId = logServerError('GET /api/order-files/[id]/download', e)
    return NextResponse.json({ ok: false, error: '读取失败', requestId }, { status: 500 })
  }
}
