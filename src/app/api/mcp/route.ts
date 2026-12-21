import { NextResponse } from 'next/server'

import { agentToolsForScopes } from '@/lib/agent-mcp'
import { authenticateAgentToken, callAgentTool } from '@/server/agent-mcp'

export const dynamic = 'force-dynamic'

/**
 * 智能体 MCP 入口（Streamable HTTP，JSON-RPC 2.0，无状态）。
 *
 * 认证：Authorization: Bearer erp_agent_xxx（管理员在「智能体接入」页生成）。
 * 支持 initialize / ping / tools/list / tools/call；工具按令牌三档权限过滤，
 * 创建/修改工具只生成待确认单，人在 ERP 确认后才执行。
 */

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

function rpcResult(id: JsonRpcRequest['id'], result: unknown) {
  return NextResponse.json({ jsonrpc: '2.0', id: id ?? null, result })
}

function rpcError(id: JsonRpcRequest['id'], code: number, message: string, status = 200) {
  return NextResponse.json(
    { jsonrpc: '2.0', id: id ?? null, error: { code, message } },
    { status },
  )
}

const TOOL_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    instruction: {
      type: 'string',
      description: '自然语言说明（确认清单里给人看，如「给示例客户建档」）',
    },
    keyword: { type: 'string', description: '查询关键词（订单号/客户名/游戏名）' },
    orderCode: { type: 'string', description: '订单号，如 ORD-2026-0001' },
    confirmationId: { type: 'string', description: '待确认单号（查状态用）' },
    idempotencyKey: {
      type: 'string',
      description: '幂等键：同一令牌重复提交同一键只生成一张确认单',
    },
    limit: { type: 'number', description: '最多返回条数，默认 20，上限 100' },
    params: {
      type: 'object',
      description:
        '结构化参数（创建/修改用）。客户创建：{code,name,contactPerson?,phone?,email?,country?,notes?}；' +
        '订单修改：{orderId,expectedShipDate?,title?,notes?,poNumber?}；推进状态：{orderId,nextStatus}',
      additionalProperties: true,
    },
  },
  additionalProperties: true,
} as const

export async function POST(request: Request) {
  const authHeader = request.headers.get('authorization') ?? ''
  const rawToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7)
    : request.headers.get('x-agent-token')
  const auth = await authenticateAgentToken(rawToken)
  if (!auth.ok) return rpcError(null, -32001, auth.error, 401)
  const principal = auth.principal

  let body: JsonRpcRequest
  try {
    body = (await request.json()) as JsonRpcRequest
  } catch {
    return rpcError(null, -32700, '请求体不是合法 JSON', 400)
  }
  const { id, method, params } = body

  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'boardgame-erp-mcp', version: '1.0.0' },
        instructions:
          `你已以智能体「${principal.agentName}」（归属 ${principal.ownerUsername}）接入桌游 ERP，` +
          `权限：${principal.scopes.join('/')}。只读工具直接返回；创建/修改工具生成待确认单，` +
          '须人在 ERP「智能体接入」页确认后才执行，凭确认单号用 erp_confirmation_status 查结果。' +
          '删除、账号、金额财务不开放。',
      })
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return new NextResponse(null, { status: 202 })
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, {
        tools: agentToolsForScopes(principal.scopes).map((tool) => ({
          name: tool.name,
          description: `${tool.description} 示例：${tool.examples.join('；')}`,
          inputSchema: TOOL_INPUT_SCHEMA,
        })),
      })
    case 'tools/call': {
      const name = typeof params?.name === 'string' ? params.name : ''
      const args =
        params?.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {}
      const result = await callAgentTool(principal, name, args)
      if (!result.ok) {
        return rpcResult(id, {
          isError: true,
          content: [{ type: 'text', text: `[${result.code}] ${result.error}` }],
        })
      }
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }],
        structuredContent: result.data,
      })
    }
    default:
      return rpcError(id, -32601, `不支持的方法 ${method ?? '(空)'}`)
  }
}

export async function GET() {
  return NextResponse.json(
    {
      name: 'boardgame-erp-mcp',
      transport: 'streamable-http',
      usage: 'POST JSON-RPC 2.0，Authorization: Bearer <智能体令牌>。详见 docs/agent-mcp-integration.md',
    },
    { status: 405 },
  )
}
