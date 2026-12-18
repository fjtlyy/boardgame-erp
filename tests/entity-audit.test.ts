import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getAdminUser: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ query: mocks.query }))
vi.mock('@/server/auth', () => ({ getAdminUser: mocks.getAdminUser }))

import {
  AUDIT_VALUE_MAX_CHARS,
  diffChangedFields,
  formatAuditValue,
  isOrderAuditQuestion,
  sanitizeAuditValue,
  summarizeAuditDiff,
} from '@/lib/entity-audit'
import {
  EntityAuditPermissionError,
  getAuditContext,
  listEntityAudit,
  listOrderAuditHistory,
  recordEntityAudit,
  withAuditContext,
  type AuditExecutor,
} from '@/server/entity-audit'

const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ACTOR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const AI_KEY = '123e4567-e89b-42d3-a456-426614174111'

describe('diffChangedFields 只存变更字段', () => {
  it('未变化字段不进 before/after，金额/交期变化可见', () => {
    const diff = diffChangedFields(
      { title: '星际卡牌', totalAmount: 1000, expectedShipDate: '2026-12-20', status: 'draft' },
      { title: '星际卡牌', totalAmount: 1200, expectedShipDate: '2026-12-25', status: 'draft' },
    )
    expect(diff.changedFields.sort()).toEqual(['expectedShipDate', 'totalAmount'])
    expect(diff.before).toEqual({ totalAmount: 1000, expectedShipDate: '2026-12-20' })
    expect(diff.after).toEqual({ totalAmount: 1200, expectedShipDate: '2026-12-25' })
  })

  it('无变化时 changedFields 为空（调用方跳过噪音行）', () => {
    const diff = diffChangedFields({ a: 1, b: { x: [1, 2] } }, { b: { x: [1, 2] }, a: 1 })
    expect(diff.changedFields).toEqual([])
  })

  it('新建存全部 after、删除存全部 before', () => {
    const created = diffChangedFields(null, { code: 'BG-1', totalAmount: null })
    expect(created.before).toBeNull()
    expect(created.after).toEqual({ code: 'BG-1', totalAmount: null })
    const deleted = diffChangedFields({ code: 'BG-1' }, null)
    expect(deleted.after).toBeNull()
    expect(deleted.before).toEqual({ code: 'BG-1' })
  })

  it('嵌套对象键序不同不算变化', () => {
    const diff = diffChangedFields(
      { components: { items: [{ type: 'card', quantity: 54 }] } },
      { components: { items: [{ quantity: 54, type: 'card' }] } },
    )
    expect(diff.changedFields).toEqual([])
  })
})

describe('敏感字段掩码/剔除', () => {
  it('密码/哈希/密钥值剔除，只留字段名', () => {
    const diff = diffChangedFields(
      { password_hash: 'old-hash-value', apiKey: 'sk-old', name: '甲' },
      { password_hash: 'new-hash-value', apiKey: 'sk-new', name: '甲' },
    )
    expect(diff.changedFields.sort()).toEqual(['apiKey', 'password_hash'])
    expect(diff.before).toEqual({ password_hash: '[已剔除]', apiKey: '[已剔除]' })
    expect(JSON.stringify(diff)).not.toContain('hash-value')
    expect(JSON.stringify(diff)).not.toContain('sk-')
  })

  it('税号掩码保留尾 4 位（snake 与 camel 两种命名）', () => {
    expect(sanitizeAuditValue('tax_registration_no', '91310000EXAMPLE1234')).toBe('****1234')
    expect(sanitizeAuditValue('sellerTaxNo', '91310000EXAMPLE5678')).toBe('****5678')
    expect(sanitizeAuditValue('taxRegistrationNo', null)).toBeNull()
    expect(sanitizeAuditValue('tax_no', '123')).toBe('****')
  })

  it('银行账号与电话掩码，嵌套对象内同样处理', () => {
    expect(sanitizeAuditValue('bank_account', '6222021234567890')).toBe('****7890')
    const nested = sanitizeAuditValue('shipAddress', {
      recipient: '示例收件人',
      phone: '13800001111',
    }) as Record<string, unknown>
    expect(nested.phone).toBe('****1111')
    expect(nested.recipient).toBe('示例收件人')
  })
})

describe('大 JSON 截断摘要', () => {
  it('超阈值 components 存截断标记/字节/哈希/条目数，不存原文', () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      type: 'card',
      productName: `示例游戏${i}`,
      values: { sizeMm: '63x88', finish: '哑膜'.repeat(20) },
    }))
    const value = sanitizeAuditValue('components', { items }) as Record<string, unknown>
    expect(value._truncated).toBe(true)
    expect(value.itemCount).toBe(200)
    expect(typeof value.hash).toBe('string')
    expect((value.bytes as number) > AUDIT_VALUE_MAX_CHARS).toBe(true)
    expect(JSON.stringify(value)).not.toContain('示例游戏199')
    expect(formatAuditValue(value)).toContain('大内容已截断')
  })

  it('未超阈值原样保留', () => {
    expect(sanitizeAuditValue('components', { items: [{ type: 'card' }] })).toEqual({
      items: [{ type: 'card' }],
    })
  })
})

describe('审计上下文来源传递', () => {
  it('withAuditContext 内可读来源/操作人/幂等键，结束后恢复', async () => {
    expect(getAuditContext()).toBeNull()
    await withAuditContext({ source: 'ai', actorId: ACTOR_ID, aiIdempotencyKey: AI_KEY }, async () => {
      expect(getAuditContext()).toEqual({
        source: 'ai',
        actorId: ACTOR_ID,
        aiIdempotencyKey: AI_KEY,
      })
      // 内层 manual 不覆盖外层 ai 来源（业务函数默认来源不抢 AI 标记）
      await withAuditContext({ source: 'manual' }, async () => {
        expect(getAuditContext()?.source).toBe('ai')
        expect(getAuditContext()?.actorId).toBe(ACTOR_ID)
      })
    })
    expect(getAuditContext()).toBeNull()
  })
})

function mockExecutor(handler: (sql: string, params?: unknown[]) => unknown): {
  executor: AuditExecutor
  calls: Array<{ sql: string; params?: unknown[] }>
} {
  const calls: Array<{ sql: string; params?: unknown[] }> = []
  const executor: AuditExecutor = {
    query: async (sql, params) => {
      calls.push({ sql, params })
      return handler(sql, params) as { rows: Array<Record<string, unknown>> }
    },
  }
  return { executor, calls }
}

describe('recordEntityAudit 写入', () => {
  it('同事务 executor 插入：diff 参数、来源、AI 日志子查询关联', async () => {
    const { executor, calls } = mockExecutor((sql) => {
      if (sql.includes('to_regclass')) return { rows: [{ regclass: 'erp.entity_audit' }] }
      return { rows: [] }
    })
    const written = await withAuditContext(
      { source: 'ai', actorId: ACTOR_ID, aiIdempotencyKey: AI_KEY },
      () =>
        recordEntityAudit(executor, {
          entityType: 'order',
          entityId: ORDER_ID,
          entityLabel: 'BG-2026-001 星际卡牌',
          action: 'update',
          orderId: ORDER_ID,
          before: { totalAmount: 1000, title: '星际卡牌' },
          after: { totalAmount: 1200, title: '星际卡牌' },
        }),
    )
    expect(written).toBe(true)
    expect(calls).toHaveLength(2)
    const insert = calls[1]
    expect(insert.sql).toContain('INSERT INTO erp.entity_audit')
    expect(insert.sql).toContain('ai_action_logs')
    expect(insert.sql).toContain('idempotency_key')
    expect(insert.params?.[0]).toBe('order')
    expect(insert.params?.[4]).toBe(ACTOR_ID)
    expect(insert.params?.[5]).toBe('ai')
    expect(JSON.parse(insert.params?.[8] as string)).toEqual({ totalAmount: 1000 })
    expect(JSON.parse(insert.params?.[9] as string)).toEqual({ totalAmount: 1200 })
    expect(insert.params?.[10]).toEqual(['totalAmount'])
    expect(insert.params?.[11]).toBe(AI_KEY)
  })

  it('默认来源 manual、无 AI 键时不关联 ai_action_logs', async () => {
    const { executor, calls } = mockExecutor((sql) =>
      sql.includes('to_regclass')
        ? { rows: [{ regclass: 'erp.entity_audit' }] }
        : { rows: [] },
    )
    await recordEntityAudit(executor, {
      entityType: 'customer',
      entityId: ORDER_ID,
      action: 'create',
      actorId: ACTOR_ID,
      before: null,
      after: { name: '示例客户' },
    })
    expect(calls[1].params?.[5]).toBe('manual')
    expect(calls[1].params?.[11]).toBeNull()
  })

  it('无字段变化跳过不插入', async () => {
    const { executor, calls } = mockExecutor(() => ({ rows: [{ regclass: 'erp.entity_audit' }] }))
    const written = await recordEntityAudit(executor, {
      entityType: 'order',
      entityId: ORDER_ID,
      action: 'update',
      before: { status: 'draft' },
      after: { status: 'draft' },
    })
    expect(written).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('表未迁移（to_regclass 为空）降级跳过不抛错', async () => {
    const { executor, calls } = mockExecutor(() => ({ rows: [{ regclass: null }] }))
    const written = await recordEntityAudit(executor, {
      entityType: 'order',
      entityId: ORDER_ID,
      action: 'create',
      before: null,
      after: { title: '星际卡牌' },
    })
    expect(written).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('插入撞 42P01 降级跳过；其他错误抛错回滚业务写', async () => {
    const missing = mockExecutor((sql) => {
      if (sql.includes('to_regclass')) return { rows: [{ regclass: 'erp.entity_audit' }] }
      throw Object.assign(new Error('relation does not exist'), { code: '42P01' })
    })
    await expect(
      recordEntityAudit(missing.executor, {
        entityType: 'order',
        action: 'create',
        before: null,
        after: { title: '星际卡牌' },
      }),
    ).resolves.toBe(false)

    const broken = mockExecutor((sql) => {
      if (sql.includes('to_regclass')) return { rows: [{ regclass: 'erp.entity_audit' }] }
      throw Object.assign(new Error('check violation'), { code: '23514' })
    })
    await expect(
      recordEntityAudit(broken.executor, {
        entityType: 'order',
        action: 'create',
        before: null,
        after: { title: '星际卡牌' },
      }),
    ).rejects.toThrow('check violation')
  })
})

describe('审计查询权限（仅管理员）', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.getAdminUser.mockReset()
  })

  it('非 admin 查询被拒（抛错，不返回空冒充无数据）', async () => {
    mocks.getAdminUser.mockResolvedValue(null)
    await expect(listEntityAudit()).rejects.toBeInstanceOf(EntityAuditPermissionError)
    await expect(listOrderAuditHistory(ORDER_ID)).rejects.toBeInstanceOf(
      EntityAuditPermissionError,
    )
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('admin 可查：过滤参数进 SQL、行映射正确', async () => {
    mocks.getAdminUser.mockResolvedValue({ id: ACTOR_ID, username: 'admin', role: 'admin' })
    mocks.query
      .mockResolvedValueOnce({ rows: [{ n: '1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            entity_type: 'order',
            entity_id: ORDER_ID,
            entity_label: 'BG-2026-001 星际卡牌',
            action: 'update',
            actor_id: ACTOR_ID,
            actor_name: 'admin',
            source: 'ai',
            order_id: ORDER_ID,
            order_code: 'BG-2026-001',
            customer_id: null,
            before: { totalAmount: 1000 },
            after: { totalAmount: 1200 },
            changed_fields: ['totalAmount'],
            ai_action_log_id: null,
            created_at: '2026-12-18 21:00:00+08',
          },
        ],
      })
    const result = await listEntityAudit({ entityType: 'order', source: 'ai', keyword: 'BG-2026' })
    expect(result.total).toBe(1)
    expect(result.items[0].actorName).toBe('admin')
    expect(result.items[0].changedFields).toEqual(['totalAmount'])
    const listSql = mocks.query.mock.calls[1][0] as string
    expect(listSql).toContain('a.entity_type = $1')
    expect(listSql).toContain('a.source = $2')
    expect(listSql).toContain('ILIKE')
  })

  it('表未迁移时查询返回 migrationMissing，不报错', async () => {
    mocks.getAdminUser.mockResolvedValue({ id: ACTOR_ID, username: 'admin', role: 'admin' })
    mocks.query.mockRejectedValue(
      Object.assign(new Error('relation does not exist'), { code: '42P01' }),
    )
    const result = await listEntityAudit()
    expect(result.migrationMissing).toBe(true)
    expect(result.items).toEqual([])
  })
})

describe('AI 审计问法识别与 diff 摘要', () => {
  it('谁改了什么类问法命中，修改指令不截胡', () => {
    expect(isOrderAuditQuestion('这个订单最近谁改了什么')).toBe(true)
    expect(isOrderAuditQuestion('BG-2026-001 的变更记录')).toBe(true)
    expect(isOrderAuditQuestion('把预计出货改到下周五')).toBe(false)
    expect(isOrderAuditQuestion('查一下上个月未发货的订单')).toBe(false)
  })

  it('summarizeAuditDiff 输出 before→after 行', () => {
    expect(
      summarizeAuditDiff({ totalAmount: 1000 }, { totalAmount: 1200 }, ['totalAmount']),
    ).toEqual(['totalAmount：1000 → 1200'])
  })
})

describe('迁移 0049 文件内容', () => {
  const sql = readFileSync(
    join(process.cwd(), 'db/migrations/0049_entity_audit.sql'),
    'utf8',
  )

  it('建表幂等、来源/动作 CHECK、actor 与 ai 日志 FK SET NULL', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS erp.entity_audit')
    expect(sql).toContain("CHECK (source IN ('manual', 'ai', 'import', 'system'))")
    expect(sql).toContain('REFERENCES erp.users (id) ON DELETE SET NULL')
    expect(sql).toContain('REFERENCES erp.ai_action_logs (id) ON DELETE SET NULL')
    expect(sql).toContain('changed_fields')
    expect(sql).toContain('730')
  })

  it('四个检索索引齐全', () => {
    expect(sql).toContain('(entity_type, entity_id, created_at DESC)')
    expect(sql).toContain('(order_id, created_at DESC)')
    expect(sql).toContain('(actor_id, created_at DESC)')
    expect(sql).toContain('idx_entity_audit_created')
  })
})
