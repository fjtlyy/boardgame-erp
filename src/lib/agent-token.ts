import { createHash, randomBytes } from 'node:crypto'

/** 智能体令牌生成/哈希（仅服务端引用，勿在客户端组件 import） */

export function generateAgentToken(): string {
  return 'erp_agent_' + randomBytes(32).toString('base64url')
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token.trim()).digest('hex')
}
