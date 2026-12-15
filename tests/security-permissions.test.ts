import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 权限与合同保存的安全回归测试：
 * - 用真实 JWT（jose 签名）+ mock cookie 走真实的 getCurrentUser/getAdminUser，
 *   只 mock 数据库层（@/lib/db），不 mock 权限判断本身。
 */

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  dbRole: 'staff' as string,
  dbUsername: 'staff-user' as string,
  query: vi.fn(),
  txQuery: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.token ? { name, value: state.token } : undefined),
    set: () => {},
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`)
  },
}))
vi.mock('@/lib/db', () => ({
  query: state.query,
  withTransaction: async (cb: (client: { query: typeof state.txQuery }) => Promise<unknown>) =>
    cb({ query: state.txQuery }),
}))

import { GET as exportInvoice } from '@/app/api/invoices/[id]/export/route'
import { registerAction } from '@/server/auth'
import { archiveCustomer, restoreCustomer } from '@/server/customers'
import { getInvoiceById, upsertInvoice, type UpsertInvoiceInput } from '@/server/invoices'
import { archiveSupplier, restoreSupplier } from '@/server/suppliers'

process.env.SESSION_SECRET = 'test-session-secret-for-vitest-only'

const INVOICE_ID = '11111111-1111-4111-8111-111111111111'
const SHIPMENT_ID = '22222222-2222-4222-8222-222222222222'
const SUPPLIER_ID = '33333333-3333-4333-8333-333333333333'

async function loginAs(role: 'admin' | 'staff', username = `${role}-user`) {
  state.dbRole = role
  state.dbUsername = username
  state.token = await new SignJWT({ username, role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-id-1')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

function invoiceInput(extra: Record<string, unknown> = {}): UpsertInvoiceInput {
  return {
    shipmentId: SHIPMENT_ID,
    supplierId: SUPPLIER_ID,
    lines: [
      { itemName: '<script>alert(1)</script>', unit: '盒', quantity: 2, unitPrice: 100 },
      { itemName: '骰子', unit: null, quantity: 1, unitPrice: 50 },
    ],
    contractJson: {
      totalAmount: 999999,
      confirmedAt: '2000-01-01T00:00:00.000Z',
      confirmedBy: 'attacker',
      supplySide: { name: '伪造供方' },
      lines: [{ spec: '<script>alert(1)</script>', quantity: 999, lineTotal: 999999 }],
    },
    ...extra,
  } as UpsertInvoiceInput
}

/** 断言除会话查库外没有其它 query（即业务读写未发生） */
function expectOnlySessionQueries() {
  for (const call of state.query.mock.calls) {
    expect(String(call[0])).toContain('FROM erp.users')
  }
}

function headRow() {
  return {
    id: INVOICE_ID,
    shipment_id: SHIPMENT_ID,
    supplier_id: SUPPLIER_ID,
    sup_code: 'SUP001',
    sup_name: '真实供方',
    sup_tax_registration_no: null,
    buyer_name: '真实需方',
    invoice_date: '2026-12-15',
    currency: 'CNY',
    order_no: null,
    memo: null,
    totals: { amountIncTax: 250, amountIncTaxCnUpper: '贰佰伍拾元整' },
  }
}

function lineRows() {
  return [
    {
      line_no: 1,
      item_name: '<script>alert(1)</script>',
      unit: '盒',
      quantity: '2',
      unit_price: '100',
      line_subtotal: '200',
      remark: null,
    },
    {
      line_no: 2,
      item_name: '骰子',
      unit: null,
      quantity: '1',
      unit_price: '50',
      line_subtotal: '50',
      remark: null,
    },
  ]
}

beforeEach(() => {
  state.token = undefined
  state.dbRole = 'staff'
  state.dbUsername = 'staff-user'
  state.query.mockReset()
  state.txQuery.mockReset()
  // 会话校验查库：默认按 state.dbRole/dbUsername 返回当前用户行
  state.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM erp.users')) {
      return { rows: [{ id: 'user-id-1', username: state.dbUsername, role: state.dbRole }] }
    }
    return { rows: [] }
  })
  delete process.env.ALLOW_PUBLIC_REGISTER
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('registerAction（注册默认关闭）', () => {
  it('未设置 ALLOW_PUBLIC_REGISTER 时拒绝注册且不写库', async () => {
    const res = await registerAction('newuser', 'long-enough-password')
    expect(res).toEqual({ ok: false, error: 'REGISTER_DISABLED' })
    expect(state.query).not.toHaveBeenCalled()
  })

  it('ALLOW_PUBLIC_REGISTER=0 时拒绝注册', async () => {
    vi.stubEnv('ALLOW_PUBLIC_REGISTER', '0')
    const res = await registerAction('newuser', 'long-enough-password')
    expect(res).toEqual({ ok: false, error: 'REGISTER_DISABLED' })
    expect(state.query).not.toHaveBeenCalled()
  })

  it('开放注册时密码少于 10 位被拒', async () => {
    vi.stubEnv('ALLOW_PUBLIC_REGISTER', '1')
    const res = await registerAction('newuser', 'short')
    expect(res).toEqual({ ok: false, error: 'INVALID_INPUT' })
    expect(state.query).not.toHaveBeenCalled()
  })
})

describe('upsertInvoice 权限', () => {
  it('未登录被拒', async () => {
    const res = await upsertInvoice(invoiceInput())
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0].message).toBe('未登录')
    expect(state.txQuery).not.toHaveBeenCalled()
  })

  it('staff 被拒（需要管理员权限）且不写库', async () => {
    await loginAs('staff')
    const res = await upsertInvoice(invoiceInput())
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0].message).toBe('需要管理员权限')
    expect(state.txQuery).not.toHaveBeenCalled()
  })

  it('admin 可保存，且客户端伪造的合同金额/确认字段/contractHtml 不生效', async () => {
    await loginAs('admin')
    let contractParams: unknown[] | undefined
    state.txQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('EXISTS')) return { rows: [{ ok: true }] } // 供应商与发货批次有关联
      if (sql.includes('INSERT INTO erp.invoices')) return { rows: [{ id: INVOICE_ID }] }
      if (sql.includes('FROM erp.suppliers')) return { rows: [{ name: '真实供方', code: 'SUP001' }] }
      if (sql.includes('INSERT INTO erp.invoice_contracts')) {
        contractParams = params
        return { rows: [] }
      }
      return { rows: [] }
    })
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.users')) {
        return { rows: [{ id: 'user-id-1', username: state.dbUsername, role: state.dbRole }] }
      }
      if (sql.includes('FROM erp.invoices')) return { rows: [headRow()] }
      if (sql.includes('FROM erp.invoice_lines')) return { rows: lineRows() }
      if (sql.includes('FROM erp.invoice_contracts')) {
        return {
          rows: [
            {
              content_json: JSON.parse(String(contractParams?.[1])),
              content_html: String(contractParams?.[2]),
            },
          ],
        }
      }
      return { rows: [] }
    })

    const res = await upsertInvoice(
      invoiceInput({ contractHtml: '<script>alert("xss")</script>' }),
    )
    expect(res.ok).toBe(true)
    expect(contractParams).toBeDefined()

    const savedJson = JSON.parse(String(contractParams?.[1])) as Record<string, unknown>
    const savedHtml = String(contractParams?.[2])
    // 金额服务端重算：2*100 + 1*50 = 250，不是伪造的 999999
    expect(savedJson.totalAmount).toBe(250)
    const lines = savedJson.lines as Array<Record<string, unknown>>
    expect(lines[0]).toMatchObject({ quantity: 2, unitPriceIncTax: 100, lineTotal: 200 })
    // 供方以供应商表为准
    expect(savedJson.supplySide).toEqual({ name: '真实供方', code: 'SUP001' })
    // confirmedAt 为服务端时间戳（不是伪造的 2000 年），confirmedBy 为当前 admin
    expect(savedJson.confirmedAt).not.toBe('2000-01-01T00:00:00.000Z')
    expect(Date.parse(String(savedJson.confirmedAt))).toBeGreaterThan(Date.now() - 60_000)
    expect(savedJson.confirmedBy).toBe('admin-user')
    // 客户端 contractHtml 不被采用；服务端生成的 HTML 中脚本被转义
    expect(savedHtml).not.toContain('<script>')
    expect(savedHtml).not.toContain('alert("xss")')
    expect(savedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
})

describe('客户/供应商归档权限', () => {
  it('staff 归档/恢复客户被拒且不写库', async () => {
    await loginAs('staff')
    for (const fn of [archiveCustomer, restoreCustomer]) {
      const res = await fn('some-id')
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.errors[0].message).toBe('需要管理员权限')
    }
    expectOnlySessionQueries()
  })

  it('staff 归档/恢复供应商被拒且不写库', async () => {
    await loginAs('staff')
    for (const fn of [archiveSupplier, restoreSupplier]) {
      const res = await fn('some-id')
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.errors[0].message).toBe('需要管理员权限')
    }
    expectOnlySessionQueries()
  })

  it('未登录归档客户被拒', async () => {
    const res = await archiveCustomer('some-id')
    expect(res.ok).toBe(false)
    expect(state.query).not.toHaveBeenCalled()
  })
})

describe('发票导出路由权限', () => {
  const req = () =>
    new Request(`http://localhost/api/invoices/${INVOICE_ID}/export?format=docx`)
  const ctx = () => ({ params: Promise.resolve({ id: INVOICE_ID }) })

  it('未登录返回 401', async () => {
    const res = await exportInvoice(req(), ctx())
    expect(res.status).toBe(401)
  })

  it('staff 返回 403', async () => {
    await loginAs('staff')
    const res = await exportInvoice(req(), ctx())
    expect(res.status).toBe(403)
  })

  it('admin 通过权限门（发票不存在时 404，而非 401/403）', async () => {
    await loginAs('admin')
    const res = await exportInvoice(req(), ctx())
    expect(res.status).toBe(404)
  })
})

describe('读取旧合同（库里已存的注入 HTML 不被信任）', () => {
  it('getInvoiceById 重新生成 HTML 并重算金额', async () => {
    await loginAs('staff')
    state.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp.users')) {
        return { rows: [{ id: 'user-id-1', username: state.dbUsername, role: state.dbRole }] }
      }
      if (sql.includes('FROM erp.invoices')) return { rows: [headRow()] }
      if (sql.includes('FROM erp.invoice_lines')) return { rows: lineRows() }
      if (sql.includes('FROM erp.invoice_contracts')) {
        return {
          rows: [
            {
              content_json: {
                totalAmount: 1,
                supplySide: { name: '伪造供方' },
                lines: [{ spec: '<script>alert(1)</script>', lineTotal: 1 }],
              },
              content_html: '<script>alert("stored-xss")</script>',
            },
          ],
        }
      }
      return { rows: [] }
    })

    const model = await getInvoiceById(INVOICE_ID)
    expect(model).not.toBeNull()
    expect(model?.contract?.contentHtml).not.toContain('<script>')
    expect(model?.contract?.contentHtml).not.toContain('stored-xss')
    expect(model?.contract?.contentHtml).toContain('&lt;script&gt;')
    expect(model?.contract?.contentJson.totalAmount).toBe(250)
    expect(model?.contract?.contentJson.supplySide).toEqual({
      name: '真实供方',
      code: 'SUP001',
    })
  })
})
