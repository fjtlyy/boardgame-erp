import 'server-only'

import { randomUUID } from 'node:crypto'

import { dbConstraintMessage } from './db-error-messages'
import { logger } from './logger'

/**
 * 把异常打到服务端日志，并产生一个稳定的 requestId 给客户端。
 * 客户端只看到 requestId，避免数据库错误细节、堆栈、内部表名等外泄。
 */
export function logServerError(context: string, err: unknown): string {
  const requestId = randomUUID()
  logger.error({ context, requestId, err }, 'server error')
  return requestId
}

/** 给 Server Action 用：返回稳定文案 + requestId 作为兜底错误。 */
export function genericActionError(requestId: string): string {
  return `操作失败，请稍后重试或联系管理员（requestId=${requestId}）`
}

/**
 * pg 抛出的 DatabaseError 都带有字符串 `code`（SQLSTATE）和 `severity`。
 * 业务代码里 `throw new Error('xxx')` 没有这些字段。借此区分系统错误和可外露的业务错误。
 */
function isDbError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  const obj = e as { code?: unknown; severity?: unknown }
  return typeof obj.code === 'string' && typeof obj.severity === 'string'
}

/**
 * Server Action 兜底：把异常转成 `{ path: [], message }` 的形式。
 * - 业务代码主动 `throw new Error('xxx')`：直接外露 message
 * - pg / 未知系统错误：服务端打日志 + 客户端只看到 requestId
 */
export function redactActionError(
  context: string,
  e: unknown,
): { path: string[]; message: string } {
  if (!isDbError(e) && e instanceof Error && e.message) {
    return { path: [], message: e.message }
  }
  // 已知结构一致性约束/触发器错误：给中文业务提示而非脱敏兜底（第 5 批）
  const constraintMessage = dbConstraintMessage(e)
  if (constraintMessage) {
    return { path: [], message: constraintMessage }
  }
  const requestId = logServerError(context, e)
  return { path: [], message: genericActionError(requestId) }
}
