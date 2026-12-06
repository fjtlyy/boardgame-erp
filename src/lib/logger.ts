import 'server-only'

import pino from 'pino'

/**
 * 简单的 JSON 日志：开发期人类可读，生产由 systemd journalctl 收集。
 * 故意不引 transports / pretty 之类复杂依赖，保持单进程。
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  base: { app: 'boardgame-erp' },
  timestamp: pino.stdTimeFunctions.isoTime,
})
