-- =============================================================================
--  0077 · 验货录入（商品明细批2）：实测重量双存 + 实际照片指定样品照
--
--  背景：验货后录单套实测重量矫正预估、上传商品实际照片并指定每商品
--  哪张替换样品照片，合同直接使用（用户 2027-01-01 口径）。报关不自动
--  引用实测（维持手工，未拍板不擅自改）。
--  模型：
--    · erp.order_product_inspections：订单商品级验货记录（一商品一行，
--      可改），存本批实测/当时预估/偏差（生成列）/规格指纹+快照/
--      录入人/时间；每次保存另写 history 表，可查历史。
--    · erp.order_product_inspection_history：只追加的保存历史。
--    · erp.order_product_photo_designations：本订单该商品指定样品照
--      （file_id 指向 order_files 的 sample_photo 行）。不用 order_lines：
--      那是投影表，重建会删行重插，指定会被抹掉。
--    · erp.products 增列：实测来源（订单/时间/录入人/规格指纹，写穿
--      actual_unit_weight_g 时同步）+ 商品库样品照指针
--      （sample_photo_file_id + 来源订单/指定人/时间，跨订单生效）。
--      旧照片不删不覆盖；取消指定清指针，回退自动选图。
--  审计复用 entity_audit 'order_product'（0076 已加）。
--  幂等：IF NOT EXISTS / ADD COLUMN IF NOT EXISTS，可重跑。
--  部署顺序：迁移先于代码；代码对未迁移降级提示，不拖垮订单页。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.order_product_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  product_group text NOT NULL CHECK (btrim(product_group) <> ''),
  product_id uuid REFERENCES erp.products(id) ON DELETE SET NULL,
  product_name text,
  actual_unit_weight_g numeric(10, 1) NOT NULL
    CHECK (actual_unit_weight_g >= 0.1 AND actual_unit_weight_g <= 100000),
  estimated_unit_weight_g numeric(10, 1)
    CHECK (estimated_unit_weight_g IS NULL OR estimated_unit_weight_g > 0),
  deviation_pct numeric(8, 1) GENERATED ALWAYS AS (
    CASE WHEN estimated_unit_weight_g IS NOT NULL AND estimated_unit_weight_g > 0
      THEN round((actual_unit_weight_g - estimated_unit_weight_g)
                 / estimated_unit_weight_g * 100, 1)
    END
  ) STORED,
  spec_fingerprint text NOT NULL,
  spec_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(spec_snapshot) = 'array'),
  note text,
  inspected_by uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  inspected_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_product_inspections_order_group
    UNIQUE (order_id, product_group)
);

CREATE INDEX IF NOT EXISTS idx_order_product_inspections_order
  ON erp.order_product_inspections (order_id);
CREATE INDEX IF NOT EXISTS idx_order_product_inspections_product
  ON erp.order_product_inspections (product_id) WHERE product_id IS NOT NULL;

COMMENT ON TABLE erp.order_product_inspections IS
  '订单商品级验货记录：本批单套实测重量/当时预估/偏差/规格指纹；保存时写穿商品库 actual_unit_weight_g';

CREATE TABLE IF NOT EXISTS erp.order_product_inspection_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_id uuid REFERENCES erp.order_product_inspections(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  product_group text NOT NULL,
  product_name text,
  actual_unit_weight_g numeric(10, 1) NOT NULL
    CHECK (actual_unit_weight_g >= 0.1 AND actual_unit_weight_g <= 100000),
  estimated_unit_weight_g numeric(10, 1)
    CHECK (estimated_unit_weight_g IS NULL OR estimated_unit_weight_g > 0),
  deviation_pct numeric(8, 1),
  note text,
  recorded_by uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_product_inspection_history_order_group
  ON erp.order_product_inspection_history (order_id, product_group, created_at DESC);

COMMENT ON TABLE erp.order_product_inspection_history IS
  '验货实测保存历史（只追加）：改实测不丢旧值，可查谁何时改成多少';

CREATE TABLE IF NOT EXISTS erp.order_product_photo_designations (
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  product_group text NOT NULL CHECK (btrim(product_group) <> ''),
  product_id uuid REFERENCES erp.products(id) ON DELETE SET NULL,
  product_name text,
  file_id uuid REFERENCES erp.order_files(id) ON DELETE SET NULL,
  designated_by uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  designated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, product_group)
);

CREATE INDEX IF NOT EXISTS idx_order_product_photo_designations_file
  ON erp.order_product_photo_designations (file_id) WHERE file_id IS NOT NULL;

COMMENT ON TABLE erp.order_product_photo_designations IS
  '本订单该商品指定样品照（order_files sample_photo 行）；合同选图最优先，取消指定删行回退自动选图';

ALTER TABLE erp.products
  ADD COLUMN IF NOT EXISTS actual_weight_source_order_id uuid
    REFERENCES erp.orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS actual_weight_measured_at timestamptz,
  ADD COLUMN IF NOT EXISTS actual_weight_by uuid
    REFERENCES erp.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS actual_weight_spec_fingerprint text,
  ADD COLUMN IF NOT EXISTS sample_photo_file_id uuid
    REFERENCES erp.order_files(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sample_photo_source_order_id uuid
    REFERENCES erp.orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sample_photo_set_by uuid
    REFERENCES erp.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sample_photo_set_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_products_sample_photo_file
  ON erp.products (sample_photo_file_id) WHERE sample_photo_file_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_actual_weight_source_order
  ON erp.products (actual_weight_source_order_id)
  WHERE actual_weight_source_order_id IS NOT NULL;

COMMENT ON COLUMN erp.products.actual_weight_source_order_id IS
  '实测单套重来源订单（验货录入写穿）；后续订单/装箱标来源，规格指纹变了标可能过期';
COMMENT ON COLUMN erp.products.sample_photo_file_id IS
  '商品库指定样品照（order_files sample_photo 行，跨订单）；合同选图次于本订单指定、优先于自动选图';
