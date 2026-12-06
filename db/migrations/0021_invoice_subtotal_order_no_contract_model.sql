-- =============================================================================
--  0021 · Invoice: line subtotal + order no/memo + contract model scaffold
-- =============================================================================

-- ─── invoices: order_no + memo ──────────────────────────────────────────────
ALTER TABLE erp.invoices
  ADD COLUMN IF NOT EXISTS order_no text;

ALTER TABLE erp.invoices
  ADD COLUMN IF NOT EXISTS memo text;

COMMENT ON COLUMN erp.invoices.order_no IS '订单号（用户填写；展示在金额大写下方）';
COMMENT ON COLUMN erp.invoices.memo     IS '发票备注（用户填写；展示在订单号下方）';

-- ─── invoice_lines: store line_subtotal and keep tax_rate for backward compat ─
ALTER TABLE erp.invoice_lines
  ADD COLUMN IF NOT EXISTS line_subtotal numeric(14, 4);

COMMENT ON COLUMN erp.invoice_lines.line_subtotal IS
  '行小计（自动计算：quantity * unit_price；用于替代税率列显示与合计）';

CREATE INDEX IF NOT EXISTS idx_invoice_lines_subtotal
  ON erp.invoice_lines (line_subtotal);

