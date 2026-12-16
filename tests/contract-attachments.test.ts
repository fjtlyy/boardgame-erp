import { describe, expect, it } from 'vitest'

import {
  CONTRACT_ATTACHMENT_MAX_BYTES,
  CONTRACT_ATTACHMENT_MAX_COUNT,
  attachmentGroupLabel,
  attachmentVersionNotice,
  defaultAttachmentTitle,
  groupCandidates,
  isAttachableImage,
  sanitizeAttachmentTitle,
  validateAttachmentSelection,
  type ContractAttachmentCandidate,
} from '@/lib/contract-attachments'

function candidate(
  patch: Partial<ContractAttachmentCandidate> = {},
): ContractAttachmentCandidate {
  return {
    fileId: 'file-1',
    fileName: 'card-front.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
    category: 'artwork',
    categoryLabel: '图稿',
    productName: '合成游戏',
    componentLabel: '卡牌',
    version: 2,
    isCurrent: true,
    ...patch,
  }
}

describe('合同附件图片判定', () => {
  it('仅常见图片可附加，PDF/SVG 拒绝', () => {
    expect(isAttachableImage('image/png')).toBe(true)
    expect(isAttachableImage('image/jpeg')).toBe(true)
    expect(isAttachableImage('application/pdf')).toBe(false)
    expect(isAttachableImage('image/svg+xml')).toBe(false)
  })
})

describe('分组与默认标题', () => {
  it('按配件分组，卡牌/盒子/说明书分开', () => {
    const groups = groupCandidates([
      candidate({ fileId: 'a', componentLabel: '卡牌' }),
      candidate({ fileId: 'b', componentLabel: '盒子', fileName: 'box.jpg', mimeType: 'image/jpeg' }),
      candidate({ fileId: 'c', componentLabel: '说明书', fileName: 'manual.png' }),
      candidate({ fileId: 'd', componentLabel: '卡牌', fileName: 'card-back.png' }),
    ])
    expect(groups.map((g) => g.label)).toEqual([
      '合成游戏 · 卡牌',
      '合成游戏 · 盒子',
      '合成游戏 · 说明书',
    ])
    expect(groups[0].items).toHaveLength(2)
  })

  it('无配件时按商品/类别分组，默认标题带序号', () => {
    expect(
      attachmentGroupLabel({ componentLabel: null, productName: null, categoryLabel: '打样照片' }),
    ).toBe('打样照片')
    expect(defaultAttachmentTitle(0, candidate())).toBe('附件1：卡牌')
    expect(defaultAttachmentTitle(1, candidate({ componentLabel: '盒子' }))).toBe('附件2：盒子')
  })

  it('标题清洗去控制字符并截断，空标题用默认', () => {
    expect(sanitizeAttachmentTitle('  附件：卡牌图\n', 'x')).toBe('附件：卡牌图')
    expect(sanitizeAttachmentTitle('   ', '附件1：卡牌')).toBe('附件1：卡牌')
    expect(sanitizeAttachmentTitle('a'.repeat(200), 'x')).toHaveLength(120)
  })
})

describe('选择校验（服务端复核口径）', () => {
  const candidates = [
    candidate({ fileId: 'a' }),
    candidate({ fileId: 'b', componentLabel: '盒子', fileName: 'box.jpg', mimeType: 'image/jpeg' }),
  ]

  it('正常选择保留顺序与标题，生成 sortOrder', () => {
    const r = validateAttachmentSelection(
      [
        { fileId: 'b', title: '附件1：盒子图' },
        { fileId: 'a', title: '' },
      ],
      candidates,
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.items).toEqual([
        { fileId: 'b', title: '附件1：盒子图', sortOrder: 0 },
        { fileId: 'a', title: '附件2：卡牌', sortOrder: 1 },
      ])
    }
  })

  it('非候选文件（他订单/已删/旧版）拒绝', () => {
    const r = validateAttachmentSelection([{ fileId: 'other-order-file', title: '' }], candidates)
    expect(r.ok).toBe(false)
  })

  it('非图片与超大图拒绝', () => {
    const pdf = candidate({ fileId: 'p', mimeType: 'application/pdf', fileName: 'x.pdf' })
    expect(validateAttachmentSelection([{ fileId: 'p', title: '' }], [pdf]).ok).toBe(false)
    const big = candidate({ fileId: 'big', sizeBytes: CONTRACT_ATTACHMENT_MAX_BYTES + 1 })
    expect(validateAttachmentSelection([{ fileId: 'big', title: '' }], [big]).ok).toBe(false)
  })

  it('重复与超数量拒绝', () => {
    expect(
      validateAttachmentSelection(
        [
          { fileId: 'a', title: '' },
          { fileId: 'a', title: '' },
        ],
        candidates,
      ).ok,
    ).toBe(false)
    const many = Array.from({ length: CONTRACT_ATTACHMENT_MAX_COUNT + 1 }, (_, i) => ({
      fileId: `f${i}`,
      title: '',
    }))
    expect(validateAttachmentSelection(many, candidates).ok).toBe(false)
  })

  it('空选择合法（清空附件）', () => {
    expect(validateAttachmentSelection([], candidates)).toEqual({ ok: true, items: [] })
  })
})

describe('版本引用提示', () => {
  it('当前版无提示，旧版/已删有提示', () => {
    expect(
      attachmentVersionNotice({ fileVersion: 2, isCurrentVersion: true, fileDeleted: false }, 2),
    ).toBeNull()
    expect(
      attachmentVersionNotice({ fileVersion: 2, isCurrentVersion: false, fileDeleted: false }, 3),
    ).toContain('v3')
    expect(
      attachmentVersionNotice({ fileVersion: 2, isCurrentVersion: false, fileDeleted: true }, null),
    ).toContain('已')
  })
})
