import { AI_ACTION_REGISTRY, type AiActionDef } from './ai-control'

/**
 * 智能体 MCP 接入纯逻辑层（迁移 0072）。
 *
 * 权限三档（令牌级勾选，用户 2026-12-21 定）：
 * - read 只读：查订单/客户/供应商/交期/订纸/发货/刀模/文件等，不改数据；
 * - create 创建：新建类动作，先生成待确认单，人在 ERP 点确认才执行；
 * - modify 修改：修改类动作，同样走待确认单。
 * 删除、账号管理、金额财务（财务/退税/报价/发票/收付款）一律不开放给智能体：
 * 注册表里 permission=admin、kind=delete、财务相关模块的动作全部过滤掉，
 * 即使令牌三档全开也看不到、调不动。
 */

export type AgentScope = 'read' | 'create' | 'modify'

export const AGENT_SCOPES: readonly AgentScope[] = ['read', 'create', 'modify']

export const AGENT_SCOPE_LABELS: Record<AgentScope, string> = {
  read: '只读',
  create: '创建',
  modify: '修改',
}

/** 财务/账号相关模块：金额与账号不开放给智能体 */
const BLOCKED_MODULES = new Set(['财务', '退税', '报价', '发票', '审计', '账号', '导航'])

/** 动作 → 所需权限档；null = 不开放给智能体 */
export function agentScopeForAction(action: AiActionDef): AgentScope | null {
  if (!action.connected) return null
  if (action.permission === 'admin') return null
  if (BLOCKED_MODULES.has(action.module)) return null
  switch (action.kind) {
    case 'query':
      return 'read'
    case 'create':
      return 'create'
    case 'update':
      return 'modify'
    case 'generate':
      // 生成类（订纸草稿等）按创建档走确认；刀线生成不写库按只读
      return action.id === 'dieline.generate' ? 'read' : 'create'
    default:
      // delete / export / navigate 不开放
      return null
  }
}

export type AgentToolDef = {
  /** MCP 工具名，如 erp_order_query */
  name: string
  actionId: string
  module: string
  label: string
  scope: AgentScope
  description: string
  examples: string[]
}

export function agentToolName(actionId: string): string {
  return `erp_${actionId.replaceAll('.', '_')}`
}

/** 全部可暴露给智能体的工具（未按令牌权限过滤） */
export function allAgentTools(): AgentToolDef[] {
  const tools: AgentToolDef[] = []
  for (const action of AI_ACTION_REGISTRY) {
    const scope = agentScopeForAction(action)
    if (!scope) continue
    tools.push({
      name: agentToolName(action.id),
      actionId: action.id,
      module: action.module,
      label: action.label,
      scope,
      description:
        scope === 'read'
          ? `${action.label}（只读，直接返回结果）`
          : `${action.label}（${AGENT_SCOPE_LABELS[scope]}：提交后生成待确认单，人在 ERP 确认后才执行，返回确认单号）`,
      examples: action.examples,
    })
  }
  return tools
}

/** 按令牌权限过滤工具列表；另加确认单状态查询（只读档即可） */
export function agentToolsForScopes(scopes: readonly string[]): AgentToolDef[] {
  const allowed = new Set(scopes)
  const tools = allAgentTools().filter((t) => allowed.has(t.scope))
  if (allowed.has('read')) {
    tools.push({
      name: 'erp_confirmation_status',
      actionId: 'agent.confirmation_status',
      module: '智能体接入',
      label: '查待确认单状态',
      scope: 'read',
      description: '凭确认单号查询创建/修改待确认单的状态（待确认/已执行/已拒绝/失败）',
      examples: ['查确认单状态'],
    })
  }
  return tools
}

export function findAgentTool(name: string): AgentToolDef | null {
  if (name === 'erp_confirmation_status') {
    return agentToolsForScopes(['read']).find((t) => t.name === name) ?? null
  }
  return allAgentTools().find((t) => t.name === name) ?? null
}

/** 校验并归一化权限勾选；至少一档，只保留三档内的值 */
export function normalizeAgentScopes(input: readonly string[]): AgentScope[] | null {
  const scopes = AGENT_SCOPES.filter((s) => input.includes(s))
  return scopes.length ? scopes : null
}

// ─── 令牌 ────────────────────────────────────────────────────────────────────

export const AGENT_TOKEN_PREFIX = 'erp_agent_'

/** 列表展示用前缀（不泄露完整令牌） */
export function agentTokenDisplayPrefix(token: string): string {
  return `${token.slice(0, AGENT_TOKEN_PREFIX.length + 6)}…`
}

export type AgentTokenState = {
  disabledAt: string | null
  expiresAt: string | null
  ownerActive: boolean
}

/** 令牌当前是否可用；返回拒绝原因或 null */
export function agentTokenDenial(state: AgentTokenState, now = new Date()): string | null {
  if (!state.ownerActive) return '令牌归属账号已停用'
  if (state.disabledAt) return '令牌已停用'
  if (state.expiresAt && Date.parse(state.expiresAt) <= now.getTime()) return '令牌已过期'
  return null
}

/** 工具调用权限校验：令牌没勾对应档位直接拒绝 */
export function agentToolDenial(tool: AgentToolDef, scopes: readonly string[]): string | null {
  if (!scopes.includes(tool.scope)) {
    return `该令牌没有「${AGENT_SCOPE_LABELS[tool.scope]}」权限，不能调用 ${tool.name}（${tool.label}）`
  }
  return null
}

/** 待确认单摘要（人在 ERP 确认页看到的一行说明） */
export function confirmationSummary(input: {
  agentName: string
  tool: AgentToolDef
  instruction?: string | null
}): string {
  const base = `${input.agentName} 申请${AGENT_SCOPE_LABELS[input.tool.scope]}：${input.tool.label}`
  const text = input.instruction?.trim()
  return text ? `${base}｜${text.slice(0, 200)}` : base
}
