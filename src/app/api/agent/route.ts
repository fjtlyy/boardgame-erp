import { NextResponse } from 'next/server'

import { agentToolsForScopes } from '@/lib/agent-mcp'
import { authenticateAgentToken, callAgentTool } from '@/server/agent-mcp'

export const dynamic = 'force-dynamic'

/**
 * REST 备选通道（与 MCP 同一令牌、同一权限、同一确认流程）：
 * - GET  /api/agent          列出该令牌可用的工具
 * - POST /api/agent          { tool: 'erp_order_query', arguments: { keyword: '...' } }
 */

async function principalFrom(request: Request) {
  const authHeader = request.headers.get('authorization') ?? ''
  const rawToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7)
    : request.headers.get('x-agent-token')
  return authenticateAgentToken(rawToken)
}

export async function GET(request: Request) {
  const auth = await principalFrom(request)
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })
  return NextResponse.json({
    ok: true,
    agent: auth.principal.agentName,
    owner: auth.principal.ownerUsername,
    scopes: auth.principal.scopes,
    tools: agentToolsForScopes(auth.principal.scopes),
  })
}

export async function POST(request: Request) {
  const auth = await principalFrom(request)
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 })
  let body: { tool?: string; arguments?: Record<string, unknown> }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ ok: false, error: '请求体不是合法 JSON' }, { status: 400 })
  }
  if (!body.tool) return NextResponse.json({ ok: false, error: '缺少 tool' }, { status: 400 })
  const result = await callAgentTool(auth.principal, body.tool, body.arguments ?? {})
  return NextResponse.json(result, { status: result.ok ? 200 : 403 })
}
