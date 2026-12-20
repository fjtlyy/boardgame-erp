-- 0066 打样单全数据变更链条：原始版→每次调整→客户确认版→转正式订单，全程可追溯
CREATE TABLE IF NOT EXISTS erp.sample_order_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sample_order_id uuid NOT NULL REFERENCES erp.sample_orders(id) ON DELETE RESTRICT,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  kind text NOT NULL CHECK (kind IN ('created','updated','status','customer_confirmed','converted','file_changed')),
  reason text,
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id uuid,
  actor_name text,
  source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sample_order_id, revision_no)
);
CREATE INDEX IF NOT EXISTS idx_sample_revisions_sample ON erp.sample_order_revisions(sample_order_id, revision_no);
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS original_snapshot jsonb;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS confirmed_snapshot jsonb;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS confirmed_revision integer;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS confirmed_by uuid;
ALTER TABLE erp.sample_orders ADD COLUMN IF NOT EXISTS current_revision integer NOT NULL DEFAULT 1;
ALTER TABLE erp.products ADD COLUMN IF NOT EXISTS source_sample_revision integer;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS source_sample_order_id uuid REFERENCES erp.sample_orders(id) ON DELETE SET NULL;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS source_sample_code text;
ALTER TABLE erp.orders ADD COLUMN IF NOT EXISTS source_sample_revision integer;
-- 存量打样单补原始版（以当前数据为原始快照，标注存量补录，不冒充真实历史）
UPDATE erp.sample_orders SET original_snapshot = to_jsonb(sample_orders) - 'original_snapshot' - 'confirmed_snapshot'
  WHERE original_snapshot IS NULL;
INSERT INTO erp.sample_order_revisions(sample_order_id, revision_no, kind, reason, changes, snapshot, actor_id, source)
  SELECT id, 1, 'created', '存量补录：以迁移时数据为原始版', '[]'::jsonb,
         to_jsonb(sample_orders) - 'original_snapshot' - 'confirmed_snapshot', created_by, 'system'
  FROM erp.sample_orders
  ON CONFLICT (sample_order_id, revision_no) DO NOTHING;
