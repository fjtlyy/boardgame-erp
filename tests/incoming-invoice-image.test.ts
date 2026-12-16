import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { validateImportFile } from '@/lib/assistant-file-import'
import {
  detectInvoiceImageKind,
  invoiceImageImportDenial,
  normalizeAiInvoiceExtraction,
  validateInvoiceImageFile,
} from '@/lib/incoming-invoice-image'
import { validateInvoiceSave } from '@/lib/incoming-invoice-validate'
import {
  extractInvoiceFromImage,
  InvoiceImageAiError,
} from '@/server/incoming-invoice-image'

// 合成图片头（只含魔数，不含真实发票内容）
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46])
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
const WEBP_HEAD = new Uint8Array([
  ...[...'RIFF'].map((c) => c.charCodeAt(0)),
  0x24, 0, 0, 0,
  ...[...'WEBP'].map((c) => c.charCodeAt(0)),
])

describe('发票图片类型校验（魔数）', () => {
  it('JPG/PNG/WebP 魔数与扩展名一致时放行', () => {
    expect(detectInvoiceImageKind(JPEG_HEAD)).toBe('jpeg')
    expect(detectInvoiceImageKind(PNG_HEAD)).toBe('png')
    expect(detectInvoiceImageKind(WEBP_HEAD)).toBe('webp')
    expect(
      validateInvoiceImageFile({
        fileName: '发票.jpg', mimeType: 'image/jpeg', sizeBytes: 1024, head: JPEG_HEAD,
      }),
    ).toEqual({ ok: true, kind: 'jpeg', mimeType: 'image/jpeg' })
    expect(
      validateInvoiceImageFile({
        fileName: 'a.webp', mimeType: '', sizeBytes: 1024, head: WEBP_HEAD,
      }).ok,
    ).toBe(true)
  })

  it('改扩展名/MIME 不一致/超限/GIF 一律拒绝', () => {
    const mismatch = validateInvoiceImageFile({
      fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 1024, head: PNG_HEAD,
    })
    expect(mismatch.ok).toBe(false)
    const mimeMismatch = validateInvoiceImageFile({
      fileName: 'a.png', mimeType: 'image/jpeg', sizeBytes: 1024, head: PNG_HEAD,
    })
    expect(mimeMismatch.ok).toBe(false)
    const tooBig = validateInvoiceImageFile({
      fileName: 'a.jpg', mimeType: 'image/jpeg',
      sizeBytes: 11 * 1024 * 1024, head: JPEG_HEAD,
    })
    expect(tooBig.ok).toBe(false)
    if (!tooBig.ok) expect(tooBig.error).toContain('10MB')
    const gif = validateInvoiceImageFile({
      fileName: 'a.gif', mimeType: 'image/gif', sizeBytes: 1024,
      head: new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0))),
    })
    expect(gif.ok).toBe(false)
    if (!gif.ok) expect(gif.error).toContain('JPG/PNG/WebP')
    const fake = validateInvoiceImageFile({
      fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 1024,
      head: new Uint8Array([...'%PDF-1.7'].map((c) => c.charCodeAt(0))),
    })
    expect(fake.ok).toBe(false)
  })

  it('助手文件导入接受发票图片，GIF 明确拒绝', () => {
    const ok = validateImportFile({
      fileName: '发票.png', mimeType: 'image/png', sizeBytes: 2048, head: PNG_HEAD,
    })
    expect(ok).toEqual({ ok: true, kind: 'image', extension: 'png' })
    const gif = validateImportFile({
      fileName: 'a.gif', mimeType: 'image/gif', sizeBytes: 2048,
      head: new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0))),
    })
    expect(gif.ok).toBe(false)
  })

  it('权限门槛：非管理员或未确认隐私提示都拒绝', () => {
    expect(invoiceImageImportDenial(false, true)).toContain('仅管理员')
    expect(invoiceImageImportDenial(true, false)).toContain('隐私')
    expect(invoiceImageImportDenial(true, true)).toBeNull()
  })
})

describe('AI 提取结构容错归一（合成数据）', () => {
  it('标准结构：字段落位、金额转分、逐字段标注 AI 提取', () => {
    const { parsed, fieldSources } = normalizeAiInvoiceExtraction({
      invoiceKind: 'special',
      invoiceNumber: '11112222333344445555',
      invoiceDate: '2026年12月1日',
      buyerName: '示例购方有限公司',
      buyerTaxNo: '91330200MA0000000X',
      sellerName: '示例销方有限公司',
      sellerTaxNo: '91330100MA0000000Y',
      amount: '92.92',
      tax: '12.08',
      total: '105.00',
      lines: [
        {
          itemName: '*办公用品*硒鼓', spec: 'A4', unit: '个', quantity: 1,
          unitPrice: 92.92, taxRate: 0.13, amount: '92.92', tax: '12.08',
        },
      ],
    })
    expect(parsed.invoiceKind).toBe('special')
    expect(parsed.invoiceDate).toBe('2026-12-01')
    expect(parsed.amountCents).toBe(9292)
    expect(parsed.taxCents).toBe(1208)
    expect(parsed.totalCents).toBe(10500)
    expect(parsed.lines).toHaveLength(1)
    expect(parsed.lines[0].taxRate).toBe(0.13)
    expect(fieldSources.invoiceNumber).toBe('AI 提取')
    expect(fieldSources.totalCents).toBe('AI 提取')
    expect(fieldSources.lines).toBe('AI 提取')
    expect(parsed.warnings.join('')).not.toContain('勾稽不平')
  })

  it('别名/嵌套/百分数税率/金额数字与千分位都容错', () => {
    const { parsed } = normalizeAiInvoiceExtraction({
      data: {
        type: '增值税普通发票',
        invoice_number: '12345678',
        date: '2026/11/30',
        seller: { name: '示例销方', tax_no: '91330100ma0000000y' },
        buyer: { name: '示例购方', 纳税人识别号: '91330200MA0000000X' },
        amount: 1000,
        tax: '130.00',
        total: '¥1,130.00',
        items: [{ name: '服务费', quantity: '2', taxRate: '13%', amount: 1000, tax: 130 }],
      },
    })
    expect(parsed.invoiceKind).toBe('ordinary')
    expect(parsed.sellerName).toBe('示例销方')
    expect(parsed.sellerTaxNo).toBe('91330100MA0000000Y')
    expect(parsed.totalCents).toBe(113000)
    expect(parsed.lines[0].taxRate).toBe(0.13)
    expect(parsed.lines[0].quantity).toBe(2)
  })

  it('异常字段只丢弃该字段留空警告，其余部分采纳，不编造', () => {
    const { parsed, fieldSources } = normalizeAiInvoiceExtraction({
      invoiceKind: 'unknown',
      invoiceNumber: '123', // 位数异常
      invoiceDate: '2026-02-30', // 不存在日期
      sellerName: '示例销方',
      sellerTaxNo: 'ABC', // 税号异常
      amount: '看不清',
      tax: null,
      total: '105.00',
      lines: [
        { itemName: '硒鼓', amount: '92.92', tax: '12.08', taxRate: 13 },
        { amount: '1.00' }, // 缺品名/税额整行丢弃
      ],
    })
    expect(parsed.invoiceNumber).toBeNull()
    expect(parsed.invoiceDate).toBeNull()
    expect(parsed.sellerTaxNo).toBeNull()
    expect(parsed.amountCents).toBeNull()
    expect(parsed.sellerName).toBe('示例销方')
    expect(parsed.totalCents).toBe(10500)
    expect(parsed.lines).toHaveLength(1)
    expect(fieldSources.invoiceNumber).toBeUndefined()
    const w = parsed.warnings.join('；')
    expect(w).toContain('位数异常')
    expect(w).toContain('未提取到')
  })

  it('勾稽不平只警告不改数，保存校验拦截', () => {
    const { parsed } = normalizeAiInvoiceExtraction({
      invoiceKind: 'ordinary',
      invoiceNumber: '12345678',
      invoiceDate: '2026-12-01',
      buyerName: '示例购方有限公司',
      buyerTaxNo: '91330200MA0000000X',
      sellerName: '示例销方有限公司',
      amount: '100.00',
      tax: '13.00',
      total: '999.00', // 与金额+税额不平
      lines: [{ itemName: '服务费', amount: '100.00', tax: '13.00', taxRate: 0.13 }],
    })
    expect(parsed.totalCents).toBe(99900) // 原样保留待人工修正，不凑平
    expect(parsed.warnings.join('')).toContain('勾稽不平')
    const v = validateInvoiceSave(
      {
        invoiceNumber: parsed.invoiceNumber!,
        invoiceType: 'expense',
        invoiceKind: parsed.invoiceKind,
        sellerName: parsed.sellerName!,
        buyerName: parsed.buyerName,
        buyerTaxNo: parsed.buyerTaxNo,
        buyerTitleAck: true,
        invoiceDate: parsed.invoiceDate!,
        amountCents: parsed.amountCents!,
        taxCents: parsed.taxCents!,
        totalCents: parsed.totalCents!,
        lines: parsed.lines,
      },
      { name: '示例购方有限公司', taxNo: '91330200MA0000000X' },
      '2026-12-16',
    )
    expect(v.errors.join('')).toContain('勾稽不平')
  })

  it('非对象输出不假装识别', () => {
    const { parsed } = normalizeAiInvoiceExtraction('看不清')
    expect(parsed.invoiceNumber).toBeNull()
    expect(parsed.lines).toHaveLength(0)
    expect(parsed.warnings.join('')).toContain('未能从图片提取')
  })
})

describe('视觉模型调用（mock，不连真实模型）', () => {
  const env = {
    LLM_API_BASE_URL: 'https://example.invalid/v1',
    LLM_MODEL: 'text-model',
    LLM_VISION_MODEL: 'vision-model',
    LLM_API_KEY: 'test-key',
  }

  it('未配置模型明确报错引导，不假装识别', async () => {
    await expect(
      extractInvoiceFromImage(JPEG_HEAD, 'image/jpeg', { env: {} }),
    ).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' })
  })

  it('图片以 base64 data URL 传视觉模型，结构化结果归一', async () => {
    let requestBody = ''
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      requestBody = String(init?.body ?? '')
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  invoiceKind: 'ordinary',
                  invoiceNumber: '12345678',
                  invoiceDate: '2026-12-01',
                  sellerName: '示例销方',
                  amount: '100.00',
                  tax: '13.00',
                  total: '113.00',
                  lines: [{ itemName: '服务费', amount: '100.00', tax: '13.00', taxRate: 0.13 }],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch
    const r = await extractInvoiceFromImage(JPEG_HEAD, 'image/jpeg', { env, fetchImpl })
    expect(r.model).toBe('vision-model')
    expect(r.parsed.invoiceNumber).toBe('12345678')
    expect(r.parsed.totalCents).toBe(11300)
    const body = JSON.parse(requestBody) as {
      model: string
      messages: Array<{ content: unknown }>
    }
    expect(body.model).toBe('vision-model')
    expect(JSON.stringify(body.messages)).toContain('data:image/jpeg;base64,')
  })

  it('模型不支持图片（HTTP 400）明确引导换视觉模型', async () => {
    const fetchImpl = (async () =>
      new Response('bad request', { status: 400 })) as typeof fetch
    await expect(
      extractInvoiceFromImage(JPEG_HEAD, 'image/jpeg', { env, fetchImpl }),
    ).rejects.toBeInstanceOf(InvoiceImageAiError)
    await expect(
      extractInvoiceFromImage(JPEG_HEAD, 'image/jpeg', { env, fetchImpl }),
    ).rejects.toMatchObject({ code: 'AI_UNSUPPORTED' })
  })

  it('模型返回非 JSON 时报错，不落任何数据', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '这张图看不清' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch
    await expect(
      extractInvoiceFromImage(JPEG_HEAD, 'image/jpeg', { env, fetchImpl }),
    ).rejects.toMatchObject({ code: 'AI_FAILED' })
  })
})
