'use server'

import {
  backfillPaperOrdersForOpenOrders as backfillImpl,
  generatePaperOrdersForOrder as generateImpl,
  previewBatchRegeneratePaperDrafts as previewBatchImpl,
  previewRegeneratePaperOrder as previewRegenerateImpl,
  regeneratePaperDraftBatch as regenerateBatchImpl,
  regeneratePaperOrder as regenerateImpl,
  regeneratePaperOrdersForOrder as regenerateForOrderImpl,
} from './paper-order-generation'

/** 客户端/AI 可调用的订纸生成 Server Actions（核心编排在 server-only 模块）。 */
export async function generatePaperOrdersForOrder(orderId: string) {
  return generateImpl(orderId)
}

export async function backfillPaperOrdersForOpenOrders() {
  return backfillImpl()
}

export async function previewRegeneratePaperOrder(paperOrderId: string) {
  return previewRegenerateImpl(paperOrderId)
}

export async function regeneratePaperOrder(input: {
  paperOrderId: string
  confirmOverwriteManual?: boolean
}) {
  return regenerateImpl(input)
}

export async function regeneratePaperOrdersForOrder(orderId: string) {
  return regenerateForOrderImpl(orderId)
}

export async function previewBatchRegeneratePaperDrafts() {
  return previewBatchImpl()
}

export async function regeneratePaperDraftBatch(input: {
  paperOrderIds: string[]
  confirmManualIds?: string[]
}) {
  return regenerateBatchImpl(input)
}
