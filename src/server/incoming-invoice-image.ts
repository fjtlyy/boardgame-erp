import 'server-only'

import {
  normalizeAiInvoiceExtraction,
  type AiInvoiceExtraction,
} from '@/lib/incoming-invoice-image'
import { logServerError } from '@/lib/server-errors'

/**
 * 发票图片 AI 提取：复用智能录入的 LLM 配置（OpenAI 兼容接口），
 * 图片以 base64 data URL 传给视觉模型，结构化抽取后容错归一。
 *
 * 配置：LLM_API_BASE_URL + LLM_MODEL（须为支持图片输入的视觉模型），
 * 可选 LLM_VISION_MODEL 单独指定图片模型（文本模型与视觉模型不同时用），
 * LLM_API_KEY 本地 Ollama 等可不填。未配置/模型不支持图片时明确报错，
 * 不假装识别；不引入本地 OCR 重依赖（见 lib/incoming-invoice-image.ts）。
 *
 * 隐私：图片含购销方税号、金额等信息，会原样发送给模型服务；
 * 调用方须先管理员权限 + 隐私确认（invoiceImageImportDenial）。
 * 日志不记录图片内容与密钥。
 */

export class InvoiceImageAiError extends Error {
  code: 'AI_NOT_CONFIGURED' | 'AI_UNSUPPORTED' | 'AI_FAILED'
  constructor(code: InvoiceImageAiError['code'], message: string) {
    super(message)
    this.code = code
  }
}

type VisionConfig = { baseUrl: string; apiKey: string; model: string }

function visionConfigFromEnv(env: Record<string, string | undefined>): VisionConfig | null {
  const baseUrl = env.LLM_API_BASE_URL?.trim()
  const model = env.LLM_VISION_MODEL?.trim() || env.LLM_MODEL?.trim()
  if (!baseUrl || !model) return null
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY?.trim() ?? '',
    model,
  }
}

export function invoiceImageAiConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return visionConfigFromEnv(env) !== null
}

const VISION_SYSTEM_PROMPT = `你是中国增值税发票信息抽取助手。从发票图片中抽取字段，只输出 JSON，不要解释。
结构：{"invoiceKind":"special"|"ordinary"|"unknown","isRedLetter":boolean,"invoiceNumber":string|null,"invoiceDate":"YYYY-MM-DD"|null,"buyerName":string|null,"buyerTaxNo":string|null,"sellerName":string|null,"sellerTaxNo":string|null,"amount":string|null,"tax":string|null,"total":string|null,"remark":string|null,"lines":[{"itemName":string,"spec":string|null,"unit":string|null,"quantity":number|null,"unitPrice":number|null,"taxRate":number|null,"amount":string,"tax":string}]}
规则：amount 是不含税合计金额，tax 是合计税额，total 是价税合计小写，金额一律用元为单位的字符串（如 "1234.56"，红字/折扣为负数）；taxRate 用小数（如 0.13），免税/不征税填 0；invoiceKind 增值税专用发票填 special，普通发票填 ordinary，看不清填 unknown。只抽取图片上明确可见的信息，看不清或没有的一律填 null，绝不猜测发票号码、税号、金额和日期。`

type FetchImpl = typeof fetch

/**
 * 调用视觉模型提取发票图片。fetchImpl/env 可注入供单测 mock，
 * 不连真实模型。返回归一后的解析结果 + 逐字段来源标注。
 */
export async function extractInvoiceFromImage(
  buffer: Uint8Array,
  mimeType: string,
  opts?: { fetchImpl?: FetchImpl; env?: Record<string, string | undefined> },
): Promise<AiInvoiceExtraction & { model: string }> {
  const cfg = visionConfigFromEnv(opts?.env ?? process.env)
  if (!cfg) {
    throw new InvoiceImageAiError(
      'AI_NOT_CONFIGURED',
      '未配置视觉模型，图片发票无法自动提取：请在服务器环境变量配置 LLM_API_BASE_URL 与 LLM_MODEL（须支持图片输入的视觉模型，可用 LLM_VISION_MODEL 单独指定），或改传电子发票 PDF / 手动录入',
    )
  }
  const fetchImpl = opts?.fetchImpl ?? fetch
  const dataUrl = `data:${mimeType};base64,${Buffer.from(buffer).toString('base64')}`
  let res: Response
  try {
    res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: VISION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: '抽取这张发票图片的信息，只输出 JSON。' },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch (e) {
    logServerError('extractInvoiceFromImage fetch', e)
    throw new InvoiceImageAiError(
      'AI_FAILED',
      '视觉模型调用失败（网络或超时），未提取任何数据；请稍后重试，或改传电子发票 PDF / 手动录入',
    )
  }
  if (!res.ok) {
    // 400/404/415/422 多为模型不支持图片输入或模型名不对，明确引导换视觉模型
    if ([400, 404, 415, 422].includes(res.status)) {
      throw new InvoiceImageAiError(
        'AI_UNSUPPORTED',
        `视觉模型拒绝了图片请求（HTTP ${res.status}）：当前模型 ${cfg.model} 可能不支持图片输入，请换支持视觉的模型（可用 LLM_VISION_MODEL 单独指定）后重试`,
      )
    }
    throw new InvoiceImageAiError(
      'AI_FAILED',
      `视觉模型调用失败（HTTP ${res.status}），未提取任何数据；请检查模型配置后重试`,
    )
  }
  let content = ''
  try {
    const j = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>
    }
    const raw = j.choices?.[0]?.message?.content
    content = typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map((p) => p.text ?? '').join('')
        : ''
  } catch {
    throw new InvoiceImageAiError('AI_FAILED', '视觉模型返回无法解析，未提取任何数据，请重试')
  }
  const jsonText = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(jsonText)
  } catch {
    throw new InvoiceImageAiError(
      'AI_FAILED',
      'AI 未能从图片提取出结构化发票信息，请换清晰、正对拍摄的图片重试，或手动录入',
    )
  }
  return { ...normalizeAiInvoiceExtraction(parsedJson), model: cfg.model }
}
