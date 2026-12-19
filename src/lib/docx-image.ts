/**
 * Word 合同贴图工具：按文件头识别格式与像素尺寸，并等比放入统一展示框。
 * docx 库仅支持 png/jpg/gif/bmp；WebP 等格式返回 unsupported，调用方
 * 必须明确占位说明，不能静默丢图或把 URL 文字冒充图片。
 */

export type DocxImageType = 'png' | 'jpg' | 'gif' | 'bmp'

export type DocxImageInfo = {
  type: DocxImageType
  widthPx: number
  heightPx: number
}

/** 产品明细图片统一展示框：24×24mm（docx transformation 以 96dpi 像素计） */
export const SUBCONTRACT_DOCX_IMAGE_BOX_PX = 90
export const SUBCONTRACT_DOCX_IMAGE_BOX_MM = 24
/** 单图嵌入上限，防合同 docx 被原图撑爆 */
export const SUBCONTRACT_DOCX_IMAGE_MAX_BYTES = 10 * 1024 * 1024

function pngSize(data: Buffer): { widthPx: number; heightPx: number } | null {
  if (data.length < 24) return null
  if (!data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return null
  }
  return { widthPx: data.readUInt32BE(16), heightPx: data.readUInt32BE(20) }
}

function gifSize(data: Buffer): { widthPx: number; heightPx: number } | null {
  if (data.length < 10) return null
  const sig = data.toString('ascii', 0, 6)
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null
  return { widthPx: data.readUInt16LE(6), heightPx: data.readUInt16LE(8) }
}

function bmpSize(data: Buffer): { widthPx: number; heightPx: number } | null {
  if (data.length < 26 || data.toString('ascii', 0, 2) !== 'BM') return null
  return {
    widthPx: Math.abs(data.readInt32LE(18)),
    heightPx: Math.abs(data.readInt32LE(22)),
  }
}

function jpegSize(data: Buffer): { widthPx: number; heightPx: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) return null
    const marker = data[offset + 1]
    // SOF0-SOF15（排除 DHT C4、JPG C8、DAC CC）含帧尺寸
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { heightPx: data.readUInt16BE(offset + 5), widthPx: data.readUInt16BE(offset + 7) }
    }
    const segmentLength = data.readUInt16BE(offset + 2)
    if (segmentLength < 2) return null
    offset += 2 + segmentLength
  }
  return null
}

/** 按文件头识别 docx 可嵌入图片；WebP/未知格式返回 null */
export function inspectDocxImage(data: Buffer): DocxImageInfo | null {
  const candidates: Array<[DocxImageType, { widthPx: number; heightPx: number } | null]> = [
    ['png', pngSize(data)],
    ['jpg', jpegSize(data)],
    ['gif', gifSize(data)],
    ['bmp', bmpSize(data)],
  ]
  for (const [type, size] of candidates) {
    if (size && size.widthPx > 0 && size.heightPx > 0) return { type, ...size }
  }
  return null
}

export function isWebpImage(data: Buffer): boolean {
  return (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  )
}

/** 等比放入统一方框：长边贴满框，短边按比例，不拉伸变形 */
export function fitImageInBox(
  widthPx: number,
  heightPx: number,
  boxPx: number = SUBCONTRACT_DOCX_IMAGE_BOX_PX,
): { width: number; height: number } {
  if (!(widthPx > 0) || !(heightPx > 0)) return { width: boxPx, height: boxPx }
  const scale = boxPx / Math.max(widthPx, heightPx)
  return {
    width: Math.max(1, Math.round(widthPx * scale)),
    height: Math.max(1, Math.round(heightPx * scale)),
  }
}
