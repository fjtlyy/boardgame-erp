import { describe, expect, it } from 'vitest'

import {
  AI_ACTION_REGISTRY,
  aiActionPermissionDenial,
  aiCoverage,
  findAiAction,
  isCustomsIntent,
  isDictionaryIntent,
  isFileIntent,
  isPaperOrderIntent,
  isPartyIntent,
  parseCustomsCommand,
  parseDictionaryCommand,
  parseFileCommand,
  parseMiscQueryIntent,
  parsePaperOrderCommand,
  parsePartyCommand,
  parsePartyFields,
  parseReportExportIntent,
} from '@/lib/ai-control'
import { AiActionProposalSchema } from '@/lib/ai-actions'

// 2026-12-18 是周五
const TODAY = '2026-12-18'
const UUID = '123e4567-e89b-12d3-a456-426614174000'
const UUID2 = '223e4567-e89b-12d3-a456-426614174000'

describe('第三批覆盖清单完整性', () => {
  it('四项剩余功能全部接通，无「待接通」', () => {
    const groups = aiCoverage()
    const connectedIds = groups.flatMap((g) => g.connected.map((a) => a.id))
    for (const id of [
      'customer.query',
      'customer.create',
      'customer.update',
      'customer.archive',
      'supplier.query',
      'supplier.create',
      'supplier.update',
      'supplier.archive',
      'dictionary.query',
      'dictionary.update',
      'file.query',
      'file.update',
      'file.delete',
      'customs.generate',
      'paper_order.create',
      'paper_order.update',
      'paper_order.generate',
      'paper_order.confirm',
      'paper_order.cancel',
      'report.export',
      'quote.query',
      'exchange_rate.query',
      'product_template.query',
      'dieline_project.query',
      'settings.query',
      'document.link',
    ]) {
      expect(connectedIds).toContain(id)
    }
  })

  it('未接通项全部有明确原因，id 不重复，示例齐全', () => {
    const ids = AI_ACTION_REGISTRY.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of AI_ACTION_REGISTRY) {
      expect(a.examples.length).toBeGreaterThan(0)
      if (!a.connected) {
        expect(a.pendingReason, `${a.id} 缺 pendingReason`).toBeTruthy()
        expect(a.pendingReason!.length).toBeGreaterThan(6)
      }
    }
    // 上传/校对/无路径类诚实标注，不假装能做
    for (const id of ['file.upload', 'invoice.upload_parse', 'order.delete', 'auth.account']) {
      expect(findAiAction(id)!.connected).toBe(false)
    }
  })

  it('权限分级：归档/字典/删文件/单证管理员，增改确认卡', () => {
    for (const id of ['customer.archive', 'supplier.archive', 'dictionary.update', 'file.delete', 'customs.generate', 'report.export']) {
      const action = findAiAction(id)!
      expect(action.permission).toBe('admin')
      expect(aiActionPermissionDenial(action, false)).toContain('仅管理员')
      expect(aiActionPermissionDenial(action, true)).toBeNull()
    }
    for (const id of ['customer.create', 'customer.update', 'supplier.create', 'supplier.update', 'file.update', 'paper_order.create', 'paper_order.update']) {
      const action = findAiAction(id)!
      expect(action.permission).toBe('staff')
      expect(action.confirmTier).toBe('diff_confirm')
    }
    expect(findAiAction('dictionary.update')!.confirmTier).toBe('admin_confirm')
    expect(findAiAction('customs.generate')!.confirmTier).toBe('admin_confirm')
  })
})

describe('客户/供应商解析', () => {
  it('新建客户：名称/编码/联系人/电话/邮箱', () => {
    const cmd = parsePartyCommand('新建客户示例贸易，编码 CUST-001，联系人张三，电话 13800000000，邮箱 a@example.com')!
    expect(cmd.kind).toBe('customer')
    expect(cmd.mode).toBe('create')
    expect(cmd.fields.name).toBe('示例贸易')
    expect(cmd.fields.code).toBe('CUST-001')
    expect(cmd.fields.contactPerson).toBe('张三')
    expect(cmd.fields.phone).toBe('13800000000')
    expect(cmd.fields.email).toBe('a@example.com')
  })

  it('新建供应商：类别与税号', () => {
    const cmd = parsePartyCommand('新建供应商示例纸品厂，编码 SUP-001，类别纸品，税号 91310000EXAMPLE1')!
    expect(cmd.kind).toBe('supplier')
    expect(cmd.mode).toBe('create')
    expect(cmd.fields.category).toBe('paper')
    expect(cmd.fields.taxRegistrationNo).toBe('91310000EXAMPLE1')
  })

  it('修改/归档/恢复/账期', () => {
    expect(parsePartyCommand('把示例客户联系人改成李四')!.mode).toBe('update')
    expect(parsePartyCommand('把示例客户联系人改成李四')!.fields.contactPerson).toBe('李四')
    expect(parsePartyCommand('归档示例客户')!.mode).toBe('archive')
    expect(parsePartyCommand('恢复示例供应商')!.mode).toBe('restore')
    expect(parsePartyCommand('恢复示例供应商')!.kind).toBe('supplier')
    expect(parsePartyFields('示例客户账期改成 45 天').termsDays).toBe(45)
    expect(parsePartyFields('付款条款 30天').termsDays).toBe(30)
    expect(parsePartyCommand('新建客户示例贸易，仍要新建')!.forceCreate).toBe(true)
    expect(parsePartyFields('把示例贸易改名为示例国际').name).toBe('示例国际')
  })

  it('订单/财务语境不截胡', () => {
    expect(isPartyIntent('查一下示例客户的订单')).toBe(false)
    expect(isPartyIntent('示例客户的应收有多少')).toBe(false)
    expect(isPartyIntent('给示例客户做 5000 套卡牌')).toBe(false)
    expect(isPartyIntent('查一下示例客户的详情')).toBe(true)
    expect(isPartyIntent('客户一共有多少个')).toBe(true)
  })
})

describe('字典解析', () => {
  it('查/新增/停用/恢复/改名与组识别', () => {
    expect(parseDictionaryCommand('字典里有哪些卡牌纸型')).toMatchObject({
      mode: 'query',
      groupKey: 'card.paperType',
    })
    expect(parseDictionaryCommand('新增卡牌纸型 350g黑芯纸')).toMatchObject({
      mode: 'create',
      groupKey: 'card.paperType',
      value: '350g黑芯纸',
    })
    expect(parseDictionaryCommand('停用字典里的「哑膜」')).toMatchObject({
      mode: 'disable',
      value: '哑膜',
    })
    expect(parseDictionaryCommand('恢复字典里的哑膜，卡牌工艺')).toMatchObject({
      mode: 'restore',
      groupKey: 'card.finish',
    })
    const rename = parseDictionaryCommand('把字典里的「光膜」改成「亮膜」，卡牌工艺')
    expect(rename.mode).toBe('rename')
    expect(rename.value).toBe('光膜')
    expect(rename.newValue).toBe('亮膜')
    expect(isDictionaryIntent('新增一个纸型')).toBe(true)
    expect(isDictionaryIntent('新建客户示例贸易')).toBe(false)
  })
})

describe('文件与出口单证解析', () => {
  it('查文件/缺失/上传引导/重命名/改类别/删除/回滚', () => {
    expect(parseFileCommand('这个订单还缺什么文件').mode).toBe('missing')
    expect(parseFileCommand('查游戏 A 盒子的图稿')).toMatchObject({
      mode: 'query',
      category: 'artwork',
      componentType: 'box',
    })
    expect(parseFileCommand('上传图稿').mode).toBe('upload_guide')
    const rename = parseFileCommand('把文件 box.pdf 改名为 box-v2.pdf')
    expect(rename.mode).toBe('rename')
    expect(rename.fileHint).toBe('box.pdf')
    expect(rename.newFileName).toBe('box-v2.pdf')
    expect(parseFileCommand('把 box.pdf 改到合同类别')).toMatchObject({
      mode: 'recategorize',
      category: 'contract',
    })
    expect(parseFileCommand('删除文件 old.pdf').mode).toBe('delete')
    expect(parseFileCommand('把 box.pdf 回滚到 v2')).toMatchObject({ mode: 'rollback', version: 2 })
    expect(parseFileCommand('把 box.pdf 指派到盒子').mode).toBe('assign')
    // 刀线生成不被文件意图截胡
    expect(isFileIntent('生成一个 63×88 的刀线文件')).toBe(false)
    expect(isFileIntent('生成这个订单的出口单证')).toBe(false)
  })

  it('出口单证：生成/导出/批次/重新生成', () => {
    expect(isCustomsIntent('生成这个订单第一批的出口单证')).toBe(true)
    expect(parseCustomsCommand('生成这个订单第一批的出口单证', TODAY)).toMatchObject({
      mode: 'generate',
      batchNo: 1,
      regenerate: false,
    })
    expect(parseCustomsCommand('导出出口单证', TODAY).mode).toBe('export')
    expect(parseCustomsCommand('重新生成第二批出口单证', TODAY)).toMatchObject({
      mode: 'generate',
      batchNo: 2,
      regenerate: true,
    })
  })
})

describe('订纸工单解析与字典消歧输入', () => {
  it('新建：版名/纸名/克重/客户/交期/数量', () => {
    const cmd = parsePaperOrderCommand(
      '新建订纸工单，版名示例版，纸名双胶纸 300g，客户示例贸易，交期下周五，数量 5000 张',
      TODAY,
    )
    expect(cmd.mode).toBe('create')
    expect(cmd.plateName).toBe('示例版')
    expect(cmd.paperName).toBe('双胶纸')
    expect(cmd.paperWeightGsm).toBe(300)
    expect(cmd.customerHint).toBe('示例贸易')
    expect(cmd.deliveryDate).toBe('2026-12-25')
    expect(cmd.paperTotal).toBe(5000)
  })

  it('修改/查询/取消与编号定位', () => {
    expect(parsePaperOrderCommand('把订纸工单 20261218-1 交期改到明天', TODAY)).toMatchObject({
      mode: 'update',
      codeHint: '20261218-1',
      deliveryDate: '2026-12-19',
    })
    expect(parsePaperOrderCommand('查一下订纸进度', TODAY).mode).toBe('query')
    expect(parsePaperOrderCommand('取消订纸工单', TODAY).mode).toBe('cancel')
    expect(isPaperOrderIntent('查一下订纸工单')).toBe(true)
    expect(isPaperOrderIntent('查一下订单')).toBe(false)
  })
})

describe('报表导出与查询类解析', () => {
  it('导出种类与杂项查询', () => {
    expect(parseReportExportIntent('导出应收应付报表')).toBe('ar_ap')
    expect(parseReportExportIntent('导出退税报表')).toBe('tax_rebate')
    expect(parseReportExportIntent('下载利润报表')).toBe('profit')
    expect(parseReportExportIntent('导出示例贸易的对账单')).toBe('statement')
    expect(parseReportExportIntent('查一下应收')).toBeNull()
    expect(parseMiscQueryIntent('现在汇率多少')).toBe('exchange_rate')
    expect(parseMiscQueryIntent('有哪些产品模板')).toBe('product_template')
    expect(parseMiscQueryIntent('有哪些刀线项目')).toBe('dieline_project')
    expect(parseMiscQueryIntent('现在的提醒设置是什么')).toBe('settings')
    expect(parseMiscQueryIntent('查一下最近的报价')).toBe('quote_list')
    expect(parseMiscQueryIntent('打开这个订单的拆单合同')).toBe('subcontract_document')
  })
})

describe('统计问法防误判', () => {
  it('比较/计数订单问法不被第三批意图截胡', () => {
    const text = '卡牌超过20张的订单有多少'
    expect(isPartyIntent(text)).toBe(false)
    expect(isDictionaryIntent(text)).toBe(false)
    expect(isFileIntent(text)).toBe(false)
    expect(isPaperOrderIntent(text)).toBe(false)
    expect(isCustomsIntent(text)).toBe(false)
    expect(parseReportExportIntent(text)).toBeNull()
    expect(parseMiscQueryIntent(text)).toBeNull()
  })
})

describe('第三批确认卡 schema', () => {
  const base = { title: 't', summary: 's', diff: [{ label: 'a', after: 'b' }], missing: [] }

  it('客户/供应商增改归档', () => {
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'create_party',
        adminOnly: false,
        payload: {
          partyKind: 'supplier',
          partyId: null,
          partyName: '示例纸品厂',
          fields: { code: 'SUP-001', name: '示例纸品厂', category: 'paper', taxRegistrationNo: '91310000EXAMPLE1' },
          originalText: '新建供应商示例纸品厂',
          expectedBefore: null,
        },
      }).success,
    ).toBe(true)
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'archive_party',
        adminOnly: true,
        payload: {
          partyKind: 'customer',
          partyId: UUID,
          partyName: '示例贸易',
          active: false,
          warnings: ['⚠ 还有 2 单未完结订单'],
          originalText: '归档示例贸易',
          expectedBefore: { active: true },
        },
      }).success,
    ).toBe(true)
    // 归档卡不允许 staff 等级
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'archive_party',
        adminOnly: false,
        payload: null,
      }).success,
    ).toBe(false)
  })

  it('字典/文件/单证/订纸', () => {
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'update_dictionary',
        adminOnly: true,
        payload: {
          mode: 'disable',
          groupKey: 'card.finish',
          groupLabel: '卡牌工艺',
          value: '哑膜',
          newValue: null,
          originalText: '停用字典里的哑膜',
          expectedBefore: { exists: true, active: true, usageCount: 12 },
        },
      }).success,
    ).toBe(true)
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'delete_order_file',
        adminOnly: true,
        payload: {
          mode: 'delete',
          orderId: UUID,
          orderCode: 'BG-2026-001',
          fileId: UUID2,
          fileName: 'old.pdf',
          version: 1,
          originalText: '删除文件 old.pdf',
          expectedBefore: { deleted: false, isCurrent: true, version: 1 },
        },
      }).success,
    ).toBe(true)
    // 删文件卡不允许 staff 等级
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'delete_order_file',
        adminOnly: false,
        payload: null,
      }).success,
    ).toBe(false)
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'generate_customs',
        adminOnly: true,
        payload: {
          orderId: UUID,
          orderCode: 'BG-2026-001',
          shipmentId: UUID2,
          shipmentCode: 'SH-001',
          batchNo: 1,
          regenerate: false,
          originalText: '生成出口单证',
          expectedBefore: { exists: false },
        },
      }).success,
    ).toBe(true)
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'create_paper_order',
        adminOnly: false,
        payload: {
          plateName: '示例版',
          paperName: '双胶纸',
          paperWeightGsm: 300,
          customerId: UUID,
          customerName: '示例贸易',
          deliveryDate: '2026-12-25',
          paperTotal: 5000,
          printQuantity: null,
          sheetSize: null,
          surfaceTreatment: null,
          colorCount: null,
          frontPlates: null,
          backPlates: null,
          originalText: '新建订纸工单',
        },
      }).success,
    ).toBe(true)
    expect(
      AiActionProposalSchema.safeParse({
        ...base,
        type: 'update_order_file',
        adminOnly: false,
        payload: {
          mode: 'rename',
          orderId: UUID,
          orderCode: 'BG-2026-001',
          fileId: UUID2,
          fileName: 'box.pdf',
          newFileName: 'box-v2.pdf',
          category: null,
          componentId: null,
          componentLabel: null,
          originalText: '把文件 box.pdf 改名为 box-v2.pdf',
          expectedBefore: {
            fileName: 'box.pdf',
            category: 'artwork',
            componentId: null,
            version: 1,
            isCurrent: true,
          },
        },
      }).success,
    ).toBe(true)
  })
})
