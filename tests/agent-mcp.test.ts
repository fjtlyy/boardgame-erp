import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  agentScopeForAction,
  agentTokenDenial,
  agentTokenDisplayPrefix,
  agentToolDenial,
  agentToolsForScopes,
  allAgentTools,
  confirmationSummary,
  findAgentTool,
  normalizeAgentScopes,
} from '@/lib/agent-mcp'
import { AI_ACTION_REGISTRY } from '@/lib/ai-control'
import { generateAgentToken, hashAgentToken } from '@/lib/agent-token'

const root = process.cwd()
const read = (p: string) => readFileSync(path.join(root, p), 'utf8')

describe('智能体 MCP 工具目录与三档权限', () => {
  it('删除/账号/金额财务动作不暴露给智能体', () => {
    const names = allAgentTools().map((t) => t.name)
    for (const banned of [
      'erp_order_delete',
      'erp_shipment_delete',
      'erp_file_delete',
      'erp_payment_record',
      'erp_finance_query',
      'erp_tax_rebate_query',
      'erp_quote_estimate',
      'erp_invoice_query',
      'erp_auth_account',
      'erp_order_merge',
    ]) {
      expect(names).not.toContain(banned)
    }
    // 注册表里所有 admin 权限与 delete 动作都被过滤
    for (const action of AI_ACTION_REGISTRY) {
      if (action.permission === 'admin' || action.kind === 'delete') {
        expect(agentScopeForAction(action)).toBeNull()
      }
    }
  })

  it('工具列表按令牌权限过滤，只读令牌看不到创建/修改工具', () => {
    const readOnly = agentToolsForScopes(['read']).map((t) => t.name)
    expect(readOnly).toContain('erp_order_query')
    expect(readOnly).toContain('erp_confirmation_status')
    expect(readOnly).not.toContain('erp_customer_create')
    expect(readOnly).not.toContain('erp_order_update')

    const full = agentToolsForScopes(['read', 'create', 'modify']).map((t) => t.name)
    expect(full).toContain('erp_customer_create')
    expect(full).toContain('erp_order_update')
    expect(full.length).toBeGreaterThan(readOnly.length)
  })

  it('只读令牌调用创建工具被拒绝并说明档位', () => {
    const tool = findAgentTool('erp_customer_create')
    expect(tool).not.toBeNull()
    expect(agentToolDenial(tool!, ['read'])).toContain('创建')
    expect(agentToolDenial(tool!, ['read', 'create'])).toBeNull()
    expect(findAgentTool('erp_no_such_tool')).toBeNull()
  })

  it('权限勾选归一化：至少一档，非法值剔除', () => {
    expect(normalizeAgentScopes(['read', 'create'])).toEqual(['read', 'create'])
    expect(normalizeAgentScopes(['admin', 'delete'])).toBeNull()
    expect(normalizeAgentScopes([])).toBeNull()
  })
})

describe('智能体令牌', () => {
  it('生成令牌带前缀、哈希稳定且不等于明文、展示前缀不泄露全令牌', () => {
    const token = generateAgentToken()
    expect(token.startsWith('erp_agent_')).toBe(true)
    expect(token.length).toBeGreaterThan(40)
    expect(hashAgentToken(token)).toBe(hashAgentToken(token))
    expect(hashAgentToken(token)).not.toContain(token)
    expect(generateAgentToken()).not.toBe(token)
    const prefix = agentTokenDisplayPrefix(token)
    expect(prefix.length).toBeLessThan(token.length)
    expect(token.startsWith(prefix.replace('…', ''))).toBe(true)
  })

  it('停用/过期/归属账号停用都拒绝', () => {
    const base = { disabledAt: null, expiresAt: null, ownerActive: true }
    expect(agentTokenDenial(base)).toBeNull()
    expect(agentTokenDenial({ ...base, disabledAt: '2026-12-21T00:00:00Z' })).toContain('停用')
    expect(agentTokenDenial({ ...base, expiresAt: '2020-01-01T00:00:00Z' })).toContain('过期')
    expect(agentTokenDenial({ ...base, ownerActive: false })).toContain('归属账号')
  })

  it('确认单摘要标明智能体与动作', () => {
    const tool = findAgentTool('erp_customer_create')!
    const summary = confirmationSummary({
      agentName: 'Muse-小王',
      tool,
      instruction: '给示例客户建档',
    })
    expect(summary).toContain('Muse-小王')
    expect(summary).toContain('创建')
    expect(summary).toContain('给示例客户建档')
  })
})

describe('智能体 MCP 服务端接线（静态核查）', () => {
  it('迁移 0072 建令牌/确认单表且幂等，审计实体含 agent_token', () => {
    const sql = read('db/migrations/0072_agent_mcp.sql')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.agent_tokens')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.agent_confirmations')
    expect(sql).toContain('token_hash')
    expect(sql).toContain("'agent_token'")
    expect(sql).not.toMatch(/token_plain|plain_token/)
  })

  it('MCP 路由支持 initialize/tools/list/tools/call 且先认证令牌', () => {
    const route = read('src/app/api/mcp/route.ts')
    expect(route).toContain('authenticateAgentToken')
    expect(route).toContain("'initialize'")
    expect(route).toContain("'tools/list'")
    expect(route).toContain("'tools/call'")
    expect(route).toContain('agentToolsForScopes')
  })

  it('创建/修改只生成待确认单，人确认才执行；调用写操作日志', () => {
    const server = read('src/server/agent-mcp.ts')
    expect(server).toContain('createConfirmation')
    expect(server).toContain('decideAgentConfirmation')
    expect(server).toContain("entityType: 'agent_token'")
    expect(server).toContain('hashAgentToken(token)')
    // 明文令牌不入审计：审计 after 只含名称/归属/权限
    expect(server).not.toMatch(/after: \{[^}]*token[,}]/)
  })

  it('接入与使用文档齐全，含配置示例与确认流程', () => {
    const integration = read('docs/agent-mcp-integration.md')
    const usage = read('docs/agent-mcp-usage.md')
    expect(integration).toContain('mcpServers')
    expect(integration).toContain('Authorization')
    expect(integration).toContain('待确认单')
    expect(integration).toContain('SCOPE_DENIED')
    expect(usage).toContain('查单')
    expect(usage).toContain('常见问题')
  })
})
