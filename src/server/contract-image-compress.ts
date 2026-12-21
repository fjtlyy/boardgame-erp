import 'server-only'

import sharp from 'sharp'

/**
 * 合同嵌入图片统一压缩：所有导入合同（子合同 Word/Excel 等）的图片，
 * 导出时强制转 sRGB/RGB JPEG、宽度上限 600px 等比缩放（小图不放大）、
 * 透明通道铺白底。原图文件不动，只压缩导出嵌入副本。
 * 压缩失败回退原图字节，不阻断导出（调用方再按原格式校验）。
 */

export const CONTRACT_IMAGE_MAX_WIDTH_PX = 600
export const CONTRACT_IMAGE_JPEG_QUALITY = 82

export type CompressedContractImage = {
  data: Buffer
  type: 'jpg'
  widthPx: number
  heightPx: number
  /** true 表示已按规则压缩；false 表示失败回退（data 为原图） */
  compressed: boolean
}

export async function compressContractImage(
  data: Buffer,
): Promise<CompressedContractImage | null> {
  try {
    const pipeline = sharp(data, { failOn: 'none' })
      .rotate() // 按 EXIF 方向摆正，避免压缩后图片躺倒
      .flatten({ background: '#ffffff' }) // alpha 铺白底
      .toColourspace('srgb') // CMYK/灰度等统一转 sRGB/RGB
      .resize({
        width: CONTRACT_IMAGE_MAX_WIDTH_PX,
        withoutEnlargement: true, // 小图不放大
      })
      .jpeg({ quality: CONTRACT_IMAGE_JPEG_QUALITY, mozjpeg: true })
    const { data: out, info } = await pipeline.toBuffer({ resolveWithObject: true })
    if (!out.length || !info.width || !info.height) return null
    return {
      data: out,
      type: 'jpg',
      widthPx: info.width,
      heightPx: info.height,
      compressed: true,
    }
  } catch (err) {
    console.warn(
      '[contract-image] 图片压缩失败，回退原图嵌入:',
      err instanceof Error ? err.message : err,
    )
    return null
  }
}
