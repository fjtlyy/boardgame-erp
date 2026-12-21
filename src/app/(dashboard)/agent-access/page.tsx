import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { FirstUseGuide } from '@/components/first-use-guide'
import {
  listAgentConfirmations,
  listAgentOwnerCandidates,
  listAgentTokens,
} from '@/server/agent-mcp'
import { getAdminUser } from '@/server/auth'

import { AgentAccessClient } from './AgentAccessClient'

export const dynamic = 'force-dynamic'

async function readDoc(file: string): Promise<string> {
  try {
    return await readFile(path.join(process.cwd(), 'docs', file), 'utf8')
  } catch {
    return '（文档文件未找到，请查看仓库 docs/ 目录）'
  }
}

/** 智能体接入（仅管理员）：令牌三档权限、待确认单、接入/使用文档 */
export default async function AgentAccessPage() {
  const admin = await getAdminUser()
  if (!admin) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold">智能体接入</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          智能体接入仅管理员可用。员工使用智能体查单/建单的方法见管理员转发的《智能体使用文档》。
        </p>
      </main>
    )
  }
  const [tokens, confirmations, owners, integrationDoc, usageDoc] = await Promise.all([
    listAgentTokens(),
    listAgentConfirmations(),
    listAgentOwnerCandidates(),
    readDoc('agent-mcp-integration.md'),
    readDoc('agent-mcp-usage.md'),
  ])
  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 md:px-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">智能体接入</h1>
        <p className="text-sm text-muted-foreground">
          给 Muse、Grok 和员工的智能体发专属令牌（MCP 接入），权限只读/创建/修改三档；
          创建和修改先生成待确认单，你在这里确认后才执行。删除、账号、金额财务不开放。
          全部调用记入操作日志。
        </p>
      </div>
      <FirstUseGuide
        title="智能体接入怎么用"
        intro="每个智能体一个令牌，员工智能体默认只读+创建，老板自己的可三档全开。"
        steps={[
          '下方填智能体名称、选归属员工、勾权限，点「生成令牌」，把只显示一次的令牌交给对应智能体。',
          '智能体按《接入文档》的配置示例连上后即可查单；创建/修改会生成待确认单。',
          '在本页核对确认清单点「确认执行」；令牌泄露点「轮换」，不用了点「停用」。',
        ]}
        actions={[{ href: '/audit', label: '去操作日志' }]}
        defaultOpen={(tokens ?? []).length === 0}
      />
      <AgentAccessClient
        tokens={tokens ?? []}
        confirmations={confirmations ?? []}
        owners={owners ?? []}
      />
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">文档</h2>
        <p className="text-sm text-muted-foreground">
          接入文档与使用文档随代码入库（docs/agent-mcp-integration.md、docs/agent-mcp-usage.md），
          可复制下方全文转发给员工。
        </p>
        <details className="rounded-md border p-4">
          <summary className="cursor-pointer font-medium">智能体 MCP 接入文档</summary>
          <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap text-sm">
            {integrationDoc}
          </pre>
        </details>
        <details className="rounded-md border p-4">
          <summary className="cursor-pointer font-medium">智能体使用文档</summary>
          <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap text-sm">
            {usageDoc}
          </pre>
        </details>
      </section>
    </main>
  )
}
