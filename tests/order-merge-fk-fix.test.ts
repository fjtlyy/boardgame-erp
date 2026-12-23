import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { dbConstraintMessage } from '@/lib/db-error-messages'

// 合成数据；DB 层复现/回归在隔离 PGlite 跑全迁移链验证（见补丁报告），
// 这里锁迁移定义与合并路径接线，防后续改动悄悄退回立即校验/英文报错。
const migration = readFileSync(
  join(process.cwd(), 'db/migrations/0074_merge_composite_fk_deferrable.sql'),
  'utf8',
)
const mergeServer = readFileSync(
  join(process.cwd(), 'src/server/order-merge.ts'),
  'utf8',
)

const COMPOSITE_FKS = [
  'fk_sci_sub_contract_order',
  'fk_shi_shipment_order',
  'fk_cd_shipment_order',
  'fk_ii_shipment_order',
  'fk_trr_declaration_order',
  'fk_trr_declaration_shipment',
  'fk_trr_shipment_order',
  'fk_of_source_file_order',
  'fk_oc_line_order',
]

describe('迁移 0074 复合 FK 可延迟校验', () => {
  it('9 个复合 FK 全部纳入重建清单', () => {
    for (const name of COMPOSITE_FKS) {
      expect(migration).toContain(name)
    }
  })

  it('重建为 DEFERRABLE INITIALLY DEFERRED 且保留 ON DELETE 动作', () => {
    expect(migration).toContain('DEFERRABLE INITIALLY DEFERRED NOT VALID')
    expect(migration).toContain('ON DELETE CASCADE')
    expect(migration).toContain('ON DELETE SET NULL (shipment_id)')
    expect(migration).toContain('ON DELETE SET NULL (source_file_id)')
    // 不选 ON UPDATE CASCADE：级联会触发分配上限触发器误报（见迁移头注释）
    expect(migration).not.toContain('ON UPDATE CASCADE\',')
  })

  it('幂等：已可延迟跳过重建，NOT VALID + 尝试 VALIDATE 不中断部署', () => {
    expect(migration).toContain('condeferrable')
    expect(migration).toContain('condeferred')
    expect(migration).toContain('VALIDATE CONSTRAINT')
    expect(migration).toContain('RAISE NOTICE')
  })
})

describe('合并路径同类指针迁移补齐最终态', () => {
  it('文稿来源指针跟随已迁移文稿改指保留单', () => {
    expect(mergeServer).toContain('SET source_order_id = $1')
    expect(mergeServer).toContain('source_file_id IN (SELECT id FROM erp.order_files WHERE order_id = $1)')
  })

  it('进项发票挂后单批次时解除批次链接并计数留痕', () => {
    expect(mergeServer).toContain('incomingInvoiceShipmentLinksCleared')
    expect(mergeServer).toContain('THEN NULL ELSE shipment_id END')
  })
})

describe('合并失败报错中文映射', () => {
  it('fk_sci_sub_contract_order 映射为中文原因', () => {
    const err = Object.assign(
      new Error(
        'update or delete on table "sub_contracts" violates foreign key constraint "fk_sci_sub_contract_order" on table "sub_contract_items"',
      ),
      { code: '23503', constraint: 'fk_sci_sub_contract_order' },
    )
    expect(dbConstraintMessage(err)).toBe('子合同配件与订单归属不一致，请刷新后重新拆单')
  })

  it('executeOrderMerge catch 走 dbConstraintMessage 而非英文原文', () => {
    expect(mergeServer).toContain('const constraintMessage = dbConstraintMessage(e)')
    expect(mergeServer).toContain('合并失败，两单未做任何改动：${constraintMessage}')
  })
})
