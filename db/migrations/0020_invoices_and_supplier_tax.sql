-- =============================================================================
--  0020 · Invoices (web editable) + supplier tax registration no
-- =============================================================================

-- ─── suppliers: optional tax registration no ────────────────────────────────
ALTER TABLE erp.suppliers
  ADD COLUMN IF NOT EXISTS tax_registration_no text;

COMMENT ON COLUMN erp.suppliers.tax_registration_no IS
  '税务登记号/纳税人识别号（选填；用于开票/合同展示）';

-- ─── invoice item catalog (name → default unit, self-learning) ─────────────
CREATE TABLE IF NOT EXISTS erp.invoice_item_catalog (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          citext NOT NULL UNIQUE,
  default_unit  text,
  usage_count   integer NOT NULL DEFAULT 1,
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_invoice_item_catalog_updated_at ON erp.invoice_item_catalog;
CREATE TRIGGER trg_invoice_item_catalog_updated_at
  BEFORE UPDATE ON erp.invoice_item_catalog
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_invoice_item_catalog_usage
  ON erp.invoice_item_catalog (usage_count DESC, last_used_at DESC);

CREATE INDEX IF NOT EXISTS idx_invoice_item_catalog_name
  ON erp.invoice_item_catalog (name);

-- ─── invoices (header) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   uuid NOT NULL REFERENCES erp.shipments (id) ON DELETE CASCADE,
  supplier_id   uuid NOT NULL REFERENCES erp.suppliers (id) ON DELETE RESTRICT,

  buyer_name    text NOT NULL,
  invoice_date  date NOT NULL DEFAULT current_date,
  currency      text NOT NULL DEFAULT 'CNY' CHECK (length(currency) = 3),

  -- json: { amountExTax, taxAmount, amountIncTax, amountIncTaxCnUpper }
  totals        jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT totals_is_object CHECK (jsonb_typeof(totals) = 'object')
);

-- one shipment + supplier = one invoice (web editable record)
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_shipment_supplier
  ON erp.invoices (shipment_id, supplier_id);

CREATE INDEX IF NOT EXISTS idx_invoices_shipment
  ON erp.invoices (shipment_id);

CREATE INDEX IF NOT EXISTS idx_invoices_supplier
  ON erp.invoices (supplier_id);

DROP TRIGGER IF EXISTS trg_invoices_updated_at ON erp.invoices;
CREATE TRIGGER trg_invoices_updated_at
  BEFORE UPDATE ON erp.invoices
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── invoice lines ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.invoice_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL REFERENCES erp.invoices (id) ON DELETE CASCADE,
  line_no       integer NOT NULL CHECK (line_no > 0),
  item_name     text NOT NULL,
  unit          text,
  quantity      numeric(14, 4) NOT NULL CHECK (quantity > 0),
  unit_price    numeric(14, 4) NOT NULL CHECK (unit_price >= 0),
  tax_rate      numeric(6, 4) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0),
  remark        text,
  created_at    timestamptz NOT NULL DEFAULT now(),

  UNIQUE (invoice_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice
  ON erp.invoice_lines (invoice_id);

-- ─── invoice contracts (web editable) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.invoice_contracts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL UNIQUE REFERENCES erp.invoices (id) ON DELETE CASCADE,
  content_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_html  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_json_is_object CHECK (jsonb_typeof(content_json) = 'object')
);

DROP TRIGGER IF EXISTS trg_invoice_contracts_updated_at ON erp.invoice_contracts;
CREATE TRIGGER trg_invoice_contracts_updated_at
  BEFORE UPDATE ON erp.invoice_contracts
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

