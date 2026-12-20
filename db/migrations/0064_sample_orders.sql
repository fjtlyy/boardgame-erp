-- 0064 打样单：关联客户/订单/游戏/配件与稿件，状态流转，确认后转正式订单草稿
CREATE SEQUENCE IF NOT EXISTS erp.sample_orders_code_seq;
CREATE TABLE IF NOT EXISTS erp.sample_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  customer_id uuid REFERENCES erp.customers(id) ON DELETE RESTRICT,
  customer_name text NOT NULL,
  order_id uuid REFERENCES erp.orders(id) ON DELETE SET NULL,
  game_name text NOT NULL,
  component_name text,
  component_id text,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  sample_type text NOT NULL DEFAULT 'physical' CHECK (sample_type IN ('physical','digital','preproduction')),
  fee_cents bigint CHECK (fee_cents IS NULL OR fee_cents >= 0),
  currency text NOT NULL DEFAULT 'USD' CHECK (length(currency)=3),
  due_date date,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sampling','shipped','confirmed','void')),
  artwork_file_id uuid REFERENCES erp.order_files(id) ON DELETE SET NULL,
  sample_file_id uuid REFERENCES erp.order_files(id) ON DELETE SET NULL,
  converted_order_id uuid REFERENCES erp.orders(id) ON DELETE SET NULL,
  remark text,
  spec_text text,
  components jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sample_orders_status ON erp.sample_orders(status, due_date);
CREATE INDEX IF NOT EXISTS idx_sample_orders_order ON erp.sample_orders(order_id);
CREATE INDEX IF NOT EXISTS idx_sample_orders_customer ON erp.sample_orders(customer_id);
DROP TRIGGER IF EXISTS trg_sample_orders_updated_at ON erp.sample_orders;
CREATE TRIGGER trg_sample_orders_updated_at BEFORE UPDATE ON erp.sample_orders
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();
ALTER TABLE erp.entity_audit DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check;
ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
  CHECK (entity_type IN ('order','sub_contract','shipment','payment','incoming_invoice','tax_rebate','tax_rebate_settings','tax_rebate_rate','customer','supplier','product','dictionary','order_file','quote','paper_order','sample_order')) NOT VALID;
ALTER TABLE erp.products ADD COLUMN IF NOT EXISTS source_sample_order_id uuid REFERENCES erp.sample_orders(id) ON DELETE SET NULL;
ALTER TABLE erp.products ADD COLUMN IF NOT EXISTS source_sample_code text;
