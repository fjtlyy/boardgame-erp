import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  ORDER_FILE_MAX_BYTES,
  formatFileSize,
  isAiFileName,
  isContractImageCategory,
  isPdfCompatibleHead,
  isPreviewableImage,
  missingRequiredCategories,
  normalizeFileNameKey,
  orderNeedsFiles,
  parseRequiredCategories,
  pickDiffBaseline,
  planMergeIntoChain,
  planNextVersion,
  summarizeVersionChain,
  promotionAfterDelete,
  sanitizeFileName,
  validateFileSignature,
  validateOrderFileMeta,
} from '@/lib/order-files'

describe('文件类型与大小校验', () => {
  it('白名单设计文件通过，通用 MIME 放行', () => {
    expect(
      validateOrderFileMeta({ fileName: '刀模.ai', mimeType: '', sizeBytes: 1024 }).ok,
    ).toBe(true)
    expect(
      validateOrderFileMeta({
        fileName: 'artwork.psd',
        mimeType: 'application/octet-stream',
        sizeBytes: 2048,
      }).ok,
    ).toBe(true)
    expect(
      validateOrderFileMeta({ fileName: 'photo.JPG', mimeType: 'image/jpeg', sizeBytes: 10 }).ok,
    ).toBe(true)
  })

  it('非白名单、空文件、超 50MB、扩展名与 MIME 不一致拒绝', () => {
    expect(
      validateOrderFileMeta({ fileName: 'run.exe', mimeType: '', sizeBytes: 10 }).ok,
    ).toBe(false)
    expect(
      validateOrderFileMeta({ fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 0 }).ok,
    ).toBe(false)
    const big = validateOrderFileMeta({
      fileName: 'big.psd',
      mimeType: '',
      sizeBytes: ORDER_FILE_MAX_BYTES + 1,
    })
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.error).toContain('超过单文件上限')
    expect(
      validateOrderFileMeta({ fileName: 'a.pdf', mimeType: 'image/png', sizeBytes: 10 }).ok,
    ).toBe(false)
  })

  it('魔数校验防改扩展名', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7 rest')
    expect(validateFileSignature('pdf', pdf)).toBe(true)
    expect(validateFileSignature('png', pdf)).toBe(false)
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
    expect(validateFileSignature('png', png)).toBe(true)
    expect(validateFileSignature('psd', new TextEncoder().encode('8BPSxxxx'))).toBe(true)
    expect(validateFileSignature('zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true)
    expect(validateFileSignature('svg', new TextEncoder().encode('<svg xmlns="x">'))).toBe(true)
    expect(validateFileSignature('svg', new TextEncoder().encode('<html>'))).toBe(false)
  })

  it('AI 文件：PDF 兼容版可内嵌预览，非兼容版可存但不冒充 PDF', () => {
    const pdfAi = new TextEncoder().encode('%PDF-1.6 illustrator')
    const psAi = new TextEncoder().encode('%!PS-Adobe-3.0 illustrator')
    expect(isAiFileName('盒子.AI')).toBe(true)
    expect(isAiFileName('盒子.pdf')).toBe(false)
    expect(isPdfCompatibleHead(pdfAi)).toBe(true)
    expect(isPdfCompatibleHead(psAi)).toBe(false)
    expect(validateFileSignature('ai', pdfAi)).toBe(true)
    expect(validateFileSignature('ai', psAi)).toBe(true)
    expect(validateFileSignature('ai', new TextEncoder().encode('<html>'))).toBe(false)
    // .ai 不是图片，合同插图不取印刷稿类别
    expect(isPreviewableImage('application/illustrator')).toBe(false)
    expect(isContractImageCategory('artwork')).toBe(false)
  })

  it('文件名规范化与版本链键', () => {
    expect(sanitizeFileName('C:\\tmp\\刀模 v2.ai')).toBe('刀模 v2.ai')
    expect(normalizeFileNameKey('  Artwork  Final.PDF ')).toBe('artwork final.pdf')
    expect(formatFileSize(1536)).toBe('1.5 KB')
  })
})

describe('版本规划与回滚提升', () => {
  it('新文件建组 v1，同名新内容递增', () => {
    expect(planNextVersion([], 'a'.repeat(64))).toEqual({ action: 'new_group', version: 1 })
    expect(
      planNextVersion([{ version: 1, sha256: 'a'.repeat(64), isCurrent: true }], 'b'.repeat(64)),
    ).toEqual({ action: 'new_version', version: 2 })
    expect(
      planNextVersion(
        [
          { version: 1, sha256: 'a'.repeat(64), isCurrent: false },
          { version: 3, sha256: 'b'.repeat(64), isCurrent: true },
        ],
        'c'.repeat(64),
      ),
    ).toEqual({ action: 'new_version', version: 4 })
  })

  it('与当前版内容相同不刷版本', () => {
    expect(
      planNextVersion([{ version: 2, sha256: 'a'.repeat(64), isCurrent: true }], 'a'.repeat(64)),
    ).toEqual({ action: 'duplicate', version: 2 })
    // 与旧版相同但与当前版不同 → 仍是新版本（内容回退也留痕）
    expect(
      planNextVersion(
        [
          { version: 1, sha256: 'a'.repeat(64), isCurrent: false },
          { version: 2, sha256: 'b'.repeat(64), isCurrent: true },
        ],
        'a'.repeat(64),
      ),
    ).toEqual({ action: 'new_version', version: 3 })
  })

  it('删除当前版后提升剩余最高版', () => {
    expect(
      promotionAfterDelete([
        { version: 1, sha256: '', isCurrent: false },
        { version: 2, sha256: '', isCurrent: false },
      ]),
    ).toBe(2)
    expect(promotionAfterDelete([])).toBeNull()
    expect(promotionAfterDelete([{ version: 1, sha256: '', isCurrent: true }])).toBeNull()
  })
})

describe('缺文件提醒', () => {
  it('必备类别缺失判定', () => {
    expect(missingRequiredCategories(['artwork'], ['artwork', 'die'])).toEqual([]) // 缺刀模不提示
    expect(missingRequiredCategories(['die', 'artwork', 'contract'], ['artwork', 'die'])).toEqual([])
    expect(missingRequiredCategories([], [])).toEqual(['artwork']) // 缺印刷稿提示
    expect(missingRequiredCategories(['die','contract','sample_photo','customer_confirm'], ['artwork','die','contract'])).toEqual(['artwork'])
  })

  it('草稿/终止订单不提醒，已确认起提醒', () => {
    expect(orderNeedsFiles('draft')).toBe(false)
    expect(orderNeedsFiles('cancelled')).toBe(false)
    expect(orderNeedsFiles('order_archived')).toBe(false)
    expect(orderNeedsFiles('confirmed')).toBe(true)
    expect(orderNeedsFiles('in_production')).toBe(true)
  })

  it('设置解析过滤非法值', () => {
    expect(parseRequiredCategories(['artwork', 'bogus', 'artwork'])).toEqual(['artwork'])
    expect(parseRequiredCategories(null)).toEqual(['artwork'])
    expect(parseRequiredCategories(['die','contract'])).toEqual(['artwork']) // 旧设置忽略
  })
})

describe('迁移与权限静态核查', () => {
  const root = join(__dirname, '..')
  const migration = readFileSync(join(root, 'db/migrations/0032_order_files.sql'), 'utf8')
  const server = readFileSync(join(root, 'src/server/order-files.ts'), 'utf8')

  it('迁移含版本唯一、单当前版、引用约束与审计表', () => {
    expect(migration).toContain('uq_order_files_group_version')
    expect(migration).toContain('uq_order_files_group_current')
    expect(migration).toContain('order_files_content_or_reference_check')
    expect(migration).toContain('erp.order_file_audit')
    expect(migration).toContain('erp.order_file_settings')
    expect(migration).toContain('ON CONFLICT (id) DO NOTHING')
  })

  it('上传登录可用，删除/恢复/回滚/设置仅管理员', () => {
    const upload = readFileSync(join(root, 'src/app/api/orders/[id]/files/route.ts'), 'utf8')
    expect(upload).toContain('getCurrentUser')
    expect(upload).not.toContain('getAdminUser')
    const mutate = readFileSync(join(root, 'src/app/api/order-files/[id]/route.ts'), 'utf8')
    expect(mutate).toContain('getAdminUser')
    const settings = readFileSync(join(root, 'src/app/api/order-files/settings/route.ts'), 'utf8')
    expect(settings).toContain('getAdminUser')
    const download = readFileSync(
      join(root, 'src/app/api/order-files/[id]/download/route.ts'),
      'utf8',
    )
    expect(download).toContain('getCurrentUser')
    expect(download).toContain("'Content-Security-Policy': 'sandbox'")
    expect(download).toContain('nosniff')
  })

  it('返单引用不复制字节且独立版本组', () => {
    expect(server).toContain('attachCarryReferencesInTx')
    expect(server).toContain('NULL,$14,$15,$16,$17')
    expect(server).toContain('randomUUID()')
    const orders = readFileSync(join(root, 'src/server/orders.ts'), 'utf8')
    expect(orders).toContain('carryFileIds')
    // 建单核心抽到 order-create-core.ts（第 5 批与报价转单共用）
    const core = readFileSync(join(root, 'src/server/order-create-core.ts'), 'utf8')
    expect(core).toContain('attachCarryReferencesInTx(client')
  })

  it('搜索转义 ILIKE 通配符', () => {
    expect(server).toContain('containsLikePattern')
    expect(server).toContain("ESCAPE '\\\\'")
  })

  it('Next.js Middleware 请求体上限已放宽以容纳 50MB 订单文件上传', () => {
    const nextConfig = readFileSync(join(root, 'next.config.ts'), 'utf8')
    expect(nextConfig).toContain('proxyClientMaxBodySize')
  })
})

describe('版本更新入口：递增 / 并入 / 对比基线', () => {
  it('说明书 v1 确认版 + v2 草稿：下一版 v3，持续递增到 v5', () => {
    const chain = [
      { version: 1, isCurrent: true, versionStatus: 'confirmed' },
      { version: 2, isCurrent: false, versionStatus: 'draft' },
    ]
    expect(summarizeVersionChain(chain)).toEqual({
      maxVersion: 2, nextVersion: 3, currentVersion: 1, latestDraftVersion: 2, versionCount: 2,
    })
    // v2 确认后传 v3、v4，按钮永远显示最高版+1
    expect(summarizeVersionChain([
      { version: 1, isCurrent: false, versionStatus: 'confirmed' },
      { version: 2, isCurrent: false, versionStatus: 'confirmed' },
      { version: 3, isCurrent: true, versionStatus: 'confirmed' },
      { version: 4, isCurrent: false, versionStatus: 'draft' },
    ]).nextVersion).toBe(5)
    expect(summarizeVersionChain([]).nextVersion).toBe(1)
  })

  it('误传独立文件并入：源 v1 接到目标 v1 后变 v2，源多版依次重编号', () => {
    expect(planMergeIntoChain([1], [1])).toEqual([{ fromVersion: 1, toVersion: 2 }])
    expect(planMergeIntoChain([1, 2, 3], [1, 2])).toEqual([
      { fromVersion: 1, toVersion: 4 },
      { fromVersion: 2, toVersion: 5 },
    ])
  })

  it('自动对比基线优先当前确认版，无确认版用最高版草稿', () => {
    const rows = [
      { version: 1, isCurrent: true, versionStatus: 'confirmed' },
      { version: 2, isCurrent: false, versionStatus: 'draft' },
    ]
    expect(pickDiffBaseline(rows)?.version).toBe(1)
    expect(pickDiffBaseline(rows.map((r) => ({ ...r, isCurrent: false })))?.version).toBe(2)
    expect(pickDiffBaseline([])).toBeNull()
  })

  it('入口接线：卡片新版本按钮、上传前选择、并入、对比标注、分片带目标', () => {
    const root = join(__dirname, '..')
    const panel = readFileSync(join(root, 'src/app/(dashboard)/orders/[id]/OrderFilesPanel.tsx'), 'utf8')
    expect(panel).toContain('上传新版本（更新到 v{sum.nextVersion}）')
    expect(panel).toContain('这是已有文件的下一版，还是新文件？')
    expect(panel).toContain('并入为某文件的下一版')
    expect(panel).toContain('对比 v${previousVersion}→v${file.version} / 查看批注')
    expect(panel).toContain('独立文件（未与其它文件成链，误传可并入）')
    expect(panel).toContain('targetFileId:target.targetFileId??null')
    const server = readFileSync(join(root, 'src/server/order-files.ts'), 'utf8')
    expect(server).toContain('mergeFileIntoVersionChain')
    expect(server).toContain('对比 v${baseline.version}→v${plan.version}')
    expect(server).toContain('order_file_annotations SET version_group_id')
    const mutate = readFileSync(join(root, 'src/app/api/order-files/[id]/route.ts'), 'utf8')
    expect(mutate).toContain('merge_into_version')
    expect(mutate).toContain('getAdminUser')
    const chunk = readFileSync(join(root, 'src/app/api/orders/[id]/files/chunk/route.ts'), 'utf8')
    expect(chunk).toContain('targetFileId:s.meta.targetFileId')
  })
})
