import { SignJWT } from 'jose'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 合同附件权限与预览响应头：真实 JWT + mock cookie 走真实 getAdminUser/
 * getCurrentUser，只 mock DB 会话查询与附件/文件服务本身。
 */

const state = vi.hoisted(() => ({
  token: '' as string,
  dbRole: 'staff' as string,
  saveAttachments: vi.fn(),
  getAttachments: vi.fn(),
  downloadOrderFile: vi.fn(),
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
  query: vi.fn(async () => ({
    rows: [{ id: 'user-1', username: `${state.dbRole}-user`, role: state.dbRole }],
  })),
  withTransaction: vi.fn(),
  withAdvisoryLock: vi.fn(),
}))
vi.mock('@/server/contract-attachments', async () => {
  const { z } = await import('zod')
  return {
    saveContractAttachmentsSchema: z.object({
      items: z.array(
        z.object({ fileId: z.string().uuid(), title: z.string().max(200).default('') }),
      ),
    }),
    getContractAttachments: state.getAttachments,
    saveContractAttachments: state.saveAttachments,
  }
})
vi.mock('@/server/order-files', () => ({
  downloadOrderFile: state.downloadOrderFile,
}))

import { GET as attachmentsGet, PUT as attachmentsPut } from '@/app/api/shipments/[id]/customs/attachments/route'
import { GET as downloadGet } from '@/app/api/order-files/[id]/download/route'

process.env.SESSION_SECRET = 'test-secret-at-least-32-characters-long!!'

async function loginAs(role: 'admin' | 'staff') {
  state.dbRole = role
  state.token = await new SignJWT({ username: `${role}-user`, role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
}

const ctx = { params: Promise.resolve({ id: 'shipment-1' }) }
const putReq = () =>
  new NextRequest('http://localhost/api/shipments/shipment-1/customs/attachments', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [] }),
  })

beforeEach(() => {
  vi.clearAllMocks()
  state.token = ''
  state.getAttachments.mockResolvedValue({
    declarationExists: true,
    migrated: true,
    candidates: [],
    saved: [],
  })
  state.saveAttachments.mockResolvedValue({
    declarationExists: true,
    migrated: true,
    candidates: [],
    saved: [],
  })
})

describe('合同附件接口权限', () => {
  it('未登录 GET/PUT 均 401', async () => {
    const get = await attachmentsGet(
      new NextRequest('http://localhost/api/shipments/shipment-1/customs/attachments'),
      ctx,
    )
    expect(get.status).toBe(401)
    const put = await attachmentsPut(putReq(), ctx)
    expect(put.status).toBe(403)
    expect(state.saveAttachments).not.toHaveBeenCalled()
  })

  it('员工可查看但保存 403 且服务不被调用', async () => {
    await loginAs('staff')
    const get = await attachmentsGet(
      new NextRequest('http://localhost/api/shipments/shipment-1/customs/attachments'),
      ctx,
    )
    expect(get.status).toBe(200)
    const put = await attachmentsPut(putReq(), ctx)
    expect(put.status).toBe(403)
    expect(state.saveAttachments).not.toHaveBeenCalled()
  })

  it('管理员保存通过权限门', async () => {
    await loginAs('admin')
    const put = await attachmentsPut(putReq(), ctx)
    expect(put.status).toBe(200)
    expect(state.saveAttachments).toHaveBeenCalledTimes(1)
  })
})

describe('PDF/图片预览响应头', () => {
  it('PDF inline 预览同源放行 frame-ancestors self 与 nosniff、Range 206', async () => {
    await loginAs('staff')
    state.downloadOrderFile.mockResolvedValue({
      fileName: 'artwork.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 synthetic'),
    })
    const res = await downloadGet(
      new NextRequest('http://localhost/api/order-files/file-1/download'),
      { params: Promise.resolve({ id: 'file-1' }) },
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('inline')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('download=1 强制附件下载', async () => {
    await loginAs('staff')
    state.downloadOrderFile.mockResolvedValue({
      fileName: 'card.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50]),
    })
    const res = await downloadGet(
      new NextRequest('http://localhost/api/order-files/file-1/download?download=1'),
      { params: Promise.resolve({ id: 'file-1' }) },
    )
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })
})
