import { describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'

vi.mock('server-only', () => ({}))

import {
  compressContractImage,
  CONTRACT_IMAGE_MAX_WIDTH_PX,
} from '@/server/contract-image-compress'

async function solidPng(width: number, height: number, alpha = 1): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 180, g: 60, b: 40, alpha },
    },
  })
    .png()
    .toBuffer()
}

describe('合同图片强制压缩 RGB + 宽≤600', () => {
  it('2000px 宽图压到 600px、RGB JPEG、体积下降', async () => {
    // 噪点图让原图体积明显大于压缩后
    const raw = Buffer.alloc(2000 * 1200 * 3)
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 251
    const src = await sharp(raw, { raw: { width: 2000, height: 1200, channels: 3 } })
      .jpeg({ quality: 98 })
      .toBuffer()
    const out = await compressContractImage(src)
    expect(out).not.toBeNull()
    expect(out!.type).toBe('jpg')
    expect(out!.widthPx).toBe(CONTRACT_IMAGE_MAX_WIDTH_PX)
    expect(out!.heightPx).toBe(360)
    expect(out!.data.length).toBeLessThan(src.length)
    const meta = await sharp(out!.data).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.space).toBe('srgb')
    expect(meta.channels).toBe(3)
  })

  it('CMYK JPEG 转 RGB', async () => {
    const src = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 20, g: 120, b: 200 } },
    })
      .toColourspace('cmyk')
      .jpeg()
      .toBuffer()
    expect((await sharp(src).metadata()).space).toBe('cmyk')
    const out = await compressContractImage(src)
    expect(out).not.toBeNull()
    expect(out!.widthPx).toBe(600)
    const meta = await sharp(out!.data).metadata()
    expect(meta.space).toBe('srgb')
    expect(meta.channels).toBe(3)
  })

  it('透明 PNG 铺白底转 JPEG', async () => {
    const src = await solidPng(900, 900, 0.5)
    const out = await compressContractImage(src)
    expect(out).not.toBeNull()
    expect(out!.widthPx).toBe(600)
    const meta = await sharp(out!.data).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.hasAlpha).toBe(false)
    // 半透明红铺白后应明显变浅（R 通道高）
    const px = await sharp(out!.data).extract({ left: 10, top: 10, width: 1, height: 1 }).raw().toBuffer()
    expect(px[0]).toBeGreaterThan(200)
  })

  it('小图不放大，仍统一转 RGB JPEG', async () => {
    const src = await solidPng(200, 150)
    const out = await compressContractImage(src)
    expect(out).not.toBeNull()
    expect(out!.widthPx).toBe(200)
    expect(out!.heightPx).toBe(150)
    expect((await sharp(out!.data).metadata()).format).toBe('jpeg')
  })

  it('WebP 也能压缩嵌入（此前不支持）', async () => {
    const src = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: { r: 10, g: 200, b: 90 } },
    })
      .webp()
      .toBuffer()
    const out = await compressContractImage(src)
    expect(out).not.toBeNull()
    expect(out!.widthPx).toBe(600)
    expect(out!.type).toBe('jpg')
  })

  it('坏数据返回 null，调用方回退原图不阻断导出', async () => {
    const out = await compressContractImage(Buffer.from('not an image at all'))
    expect(out).toBeNull()
  })
})
