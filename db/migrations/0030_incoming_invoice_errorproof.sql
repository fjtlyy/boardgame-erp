-- =============================================================================
--  0030 · 进项发票防错批次
--
--  背景（2026-12-15 审查）：购方抬头不校验、专/普票不分导致可抵扣税额
--  汇总误导、服务端保存校验弱、已保存不能编辑且删除为硬删除。
--  本迁移只加列与审计表，不改 0025 既有列语义；存量发票种类默认
--  unknown（界面提示补录），不猜测存量是专票还是普票。
--  幂等：ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS。
-- =============================================================================

ALTER TABLE erp.incoming_invoices
  ADD COLUMN IF NOT EXISTS invoice_kind text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS buyer_title_abnormal boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS buyer_title_ack boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_red_letter boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS source_pdf_sha256 text,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid;

-- 种类约束单独加（ADD COLUMN 带 CHECK 在旧 PG 上重复执行会报错，故用 DO 块判重）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'incoming_invoices_kind_check'
      AND conrelid = 'erp.incoming_invoices'::regclass
  ) THEN
    ALTER TABLE erp.incoming_invoices
      ADD CONSTRAINT incoming_invoices_kind_check
      CHECK (invoice_kind IN ('special', 'ordinary', 'unknown'));
  END IF;
END $$;

ALTER TABLE erp.incoming_invoice_lines
  ADD COLUMN IF NOT EXISTS tax_exempt boolean NOT NULL DEFAULT false;

-- 修改/删除/恢复/确认审计：关键字段变更摘要，不存完整快照
CREATE TABLE IF NOT EXISTS erp.incoming_invoice_audit (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES erp.incoming_invoices (id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'confirm')),
  actor_id    uuid,
  summary     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incoming_invoice_audit_invoice
  ON erp.incoming_invoice_audit (invoice_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_kind_date
  ON erp.incoming_invoices (invoice_kind, invoice_date DESC)
  WHERE deleted_at IS NULL;
