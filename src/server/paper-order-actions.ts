'use server'

import {
  backfillPaperOrdersForOpenOrders as backfillImpl,
  generatePaperOrdersForOrder as generateImpl,
} from './paper-order-generation'

/** 客户端/AI 可调用的订纸生成 Server Actions（核心编排在 server-only 模块）。 */
export async function generatePaperOrdersForOrder(orderId: string) {
  return generateImpl(orderId)
}

export async function backfillPaperOrdersForOpenOrders() {
  return backfillImpl()
}
