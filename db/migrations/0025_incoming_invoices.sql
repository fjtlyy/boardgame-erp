-- =============================================================================
--  0025 · 进项发票台账（供应商发票 + 费用发票）
--
--  背景：电子发票 PDF 自动录入。两种进项发票统一入台账、类型区分：
--    supplier = 供应商发票（可关联供应商 / 订单 / 发货批次）
--    expense  = 费用发票（日常开支，如办公用品、运费、差旅）
--  与现有 erp.invoices（发货批次的开票记录）相互独立，不改其结构。
--
--  金额一律整数分存储，避免浮点误差；明细允许负数金额/税额，
--  以便原样保留发票上的折扣行（现有 invoice_lines 的 quantity>0 /
--  unit_price>=0 约束存不下折扣行，故明细表单独建）。
--  原 PDF 以 bytea 存库（项目暂无对象存储惯例，发票文件小、量不大）。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.incoming_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  invoice_number  text NOT NULL,
  invoice_type    text NOT NULL CHECK (invoice_type IN ('supplier', 'expense')),
  status          text NOT NULL DEFAULT 'confirmed'
                    CHECK (status IN ('pending', 'confirmed')),

  seller_name     text NOT NULL,
  seller_tax_no   text,
  buyer_name      text,
  buyer_tax_no    text,
  invoice_date    date NOT NULL,

  amount_cents    bigint NOT NULL,  -- 不含税金额（分）
  tax_cents       bigint NOT NULL,  -- 税额（分）
  total_cents     bigint NOT NULL,  -- 价税合计（分）

  expense_category text,            -- 费用类别（expense 时用，如 办公用品/运费/差旅）
  supplier_id     uuid REFERENCES erp.suppliers (id) ON DELETE SET NULL,
  order_id        uuid REFERENCES erp.orders (id) ON DELETE SET NULL,
  shipment_id     uuid REFERENCES erp.shipments (id) ON DELETE SET NULL,

  remark          text,             -- 备注（如发票备注中的订单号）
  source_file_name text,
  source_pdf      bytea,            -- 原电子发票 PDF
  source_pdf_size integer,

  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- 发票号码唯一：防重复录入（数电发票号码全国唯一）
CREATE UNIQUE INDEX IF NOT EXISTS uq_incoming_invoices_number
  ON erp.incoming_invoices (invoice_number);

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_date
  ON erp.incoming_invoices (invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_type_date
  ON erp.incoming_invoices (invoice_type, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_seller_tax_no
  ON erp.incoming_invoices (seller_tax_no);

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_supplier
  ON erp.incoming_invoices (supplier_id);

DROP TRIGGER IF EXISTS trg_incoming_invoices_updated_at ON erp.incoming_invoices;
CREATE TRIGGER trg_incoming_invoices_updated_at
  BEFORE UPDATE ON erp.incoming_invoices
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE TABLE IF NOT EXISTS erp.incoming_invoice_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL REFERENCES erp.incoming_invoices (id) ON DELETE CASCADE,
  line_no         integer NOT NULL CHECK (line_no > 0),

  item_name       text NOT NULL,
  spec            text,             -- 规格型号
  unit            text,
  quantity        numeric(14, 4),   -- 折扣行可空
  unit_price      numeric(14, 4),   -- 元，折扣行可空
  tax_rate        numeric(6, 4) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0), -- 小数，如 0.13
  amount_cents    bigint NOT NULL,  -- 不含税金额（分），折扣行为负
  tax_cents       bigint NOT NULL,  -- 税额（分），折扣行为负

  created_at      timestamptz NOT NULL DEFAULT now(),

  UNIQUE (invoice_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_incoming_invoice_lines_invoice
  ON erp.incoming_invoice_lines (invoice_id);
