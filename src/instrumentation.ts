/**
 * Next.js 服务端启动钩子：在 Node.js 运行时启动每日汇率自动同步调度器。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV !== 'test') {
    const { startDailyExchangeRateScheduler } = await import('@/server/exchange-rate-sync')
    startDailyExchangeRateScheduler()
  }
}
