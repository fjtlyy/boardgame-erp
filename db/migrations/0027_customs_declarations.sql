-- =============================================================================
--  0027 · 分批发货报关单草稿 + 箱规档案 + 报关默认设置
--
--  背景：每个发货批次（shipments）可生成一份出口报关单草稿，自动汇总
--  本批商品数量、按订单金额比例分摊的金额、箱数、毛重/净重、体积。
--  现有模型没有重量/体积/箱规字段，故新增：
--    erp.packing_profiles      箱规档案（客户+商品维度，录入一次后续批次带入）
--    erp.customs_settings      报关默认设置（单行：境内发货人、贸易方式等）
--    erp.customs_declarations  报关单头（一批次一份草稿，可编辑修正）
--    erp.customs_declaration_lines 报关单明细（含本批箱规快照与计算结果）
--  金额整数分存储；重量 kg numeric(12,3)，体积 CBM numeric(12,4)，
--  箱尺寸 cm numeric(10,2)。幂等：IF NOT EXISTS，触发器先 DROP 再 CREATE。
-- =============================================================================

-- ─── 箱规档案：客户 + 商品（product_key 为商品名/散件名归一化键）──────────
CREATE TABLE IF NOT EXISTS erp.packing_profiles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid REFERENCES erp.customers (id) ON DELETE CASCADE, -- NULL=通用
  product_key       text NOT NULL,
  item_name         text,
  hs_code           text,
  unit              text NOT NULL DEFAULT '套',
  sets_per_carton   integer CHECK (sets_per_carton IS NULL OR sets_per_carton > 0),
  carton_gross_kg   numeric(12, 3) CHECK (carton_gross_kg IS NULL OR carton_gross_kg >= 0),
  carton_net_kg     numeric(12, 3) CHECK (carton_net_kg IS NULL OR carton_net_kg >= 0),
  carton_length_cm  numeric(10, 2) CHECK (carton_length_cm IS NULL OR carton_length_cm > 0),
  carton_width_cm   numeric(10, 2) CHECK (carton_width_cm IS NULL OR carton_width_cm > 0),
  carton_height_cm  numeric(10, 2) CHECK (carton_height_cm IS NULL OR carton_height_cm > 0),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_packing_profiles_customer_product
  ON erp.packing_profiles (customer_id, product_key) WHERE customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_packing_profiles_generic_product
  ON erp.packing_profiles (product_key) WHERE customer_id IS NULL;

DROP TRIGGER IF EXISTS trg_packing_profiles_updated_at ON erp.packing_profiles;
CREATE TRIGGER trg_packing_profiles_updated_at
  BEFORE UPDATE ON erp.packing_profiles
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 报关默认设置（单行 id=1，管理员维护，生成草稿时带入）──────────────────
CREATE TABLE IF NOT EXISTS erp.customs_settings (
  id                  integer PRIMARY KEY CHECK (id = 1),
  domestic_shipper    text,  -- 境内发货人
  domestic_shipper_code text, -- 境内发货人统一社会信用代码/海关编码
  trade_mode          text,  -- 贸易方式，如 一般贸易
  exemption_nature    text,  -- 征免性质，如 一般征税
  incoterm            text,  -- 成交方式，如 FOB/CIF
  transport_mode      text,  -- 运输方式，如 水路运输/航空运输
  origin_country      text,  -- 原产国（地区）默认值
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_customs_settings_updated_at ON erp.customs_settings;
CREATE TRIGGER trg_customs_settings_updated_at
  BEFORE UPDATE ON erp.customs_settings
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 报关单头：一批次一份草稿 ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.customs_declarations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id         uuid NOT NULL UNIQUE REFERENCES erp.shipments (id) ON DELETE CASCADE,
  order_id            uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),

  domestic_shipper    text,
  domestic_shipper_code text,
  overseas_consignee  text,  -- 境外收货人
  consignee_address   text,
  transport_mode      text,
  trade_mode          text,
  exemption_nature    text,
  incoterm            text,  -- 成交方式
  destination_country text,  -- 运抵国（地区）
  destination_port    text,  -- 指运港
  currency            text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  marks               text,  -- 标记唛码
  attached_documents  text,  -- 随附单证
  remark              text,

  -- 合计（保存时由明细重算写入，与明细勾稽）
  total_amount_cents  bigint,
  total_cartons       integer,
  total_gross_kg      numeric(12, 3),
  total_net_kg        numeric(12, 3),
  total_volume_cbm    numeric(12, 4),
  amount_basis        text,  -- 金额口径说明（自动分摊/手动覆盖）

  created_by          uuid,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customs_declarations_order
  ON erp.customs_declarations (order_id);

DROP TRIGGER IF EXISTS trg_customs_declarations_updated_at ON erp.customs_declarations;
CREATE TRIGGER trg_customs_declarations_updated_at
  BEFORE UPDATE ON erp.customs_declarations
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 报关单明细 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.customs_declaration_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  declaration_id      uuid NOT NULL REFERENCES erp.customs_declarations (id) ON DELETE CASCADE,
  line_no             integer NOT NULL CHECK (line_no > 0),
  product_key         text,
  item_name           text NOT NULL,
  spec                text,  -- 规格型号
  hs_code             text,  -- 商品编码
  quantity            numeric(14, 4) NOT NULL CHECK (quantity > 0),
  unit                text NOT NULL DEFAULT '套',
  unit_price          numeric(14, 4), -- 币种单位，4 位小数
  total_amount_cents  bigint,         -- 总价（分）
  origin_country      text,
  exemption           text,           -- 征免

  -- 本批箱规快照（来自箱规档案或手动填写，可覆盖）
  sets_per_carton     integer CHECK (sets_per_carton IS NULL OR sets_per_carton > 0),
  carton_count        integer CHECK (carton_count IS NULL OR carton_count >= 0),
  tail_quantity       integer CHECK (tail_quantity IS NULL OR tail_quantity >= 0),
  carton_gross_kg     numeric(12, 3),
  carton_net_kg       numeric(12, 3),
  carton_length_cm    numeric(10, 2),
  carton_width_cm     numeric(10, 2),
  carton_height_cm    numeric(10, 2),
  total_gross_kg      numeric(12, 3),
  total_net_kg        numeric(12, 3),
  total_volume_cbm    numeric(12, 4),

  source              text,  -- 数据来源标注（自动计算/箱规档案/手动填写等）
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),

  UNIQUE (declaration_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_customs_declaration_lines_decl
  ON erp.customs_declaration_lines (declaration_id);

-- ─── 六单证扩展（报关单/INVOICE/CONTRACT/代理报关委托书/PACKING LIST/代理出口委托书）
-- 同一发货批次一套数据生成六份单证。以下 ALTER 兼容已跑过旧版 0027 的库；
-- 全新库走上面的 CREATE 后再补列，结果一致，重复执行幂等。

-- 箱规档案补：英文品名、品牌、法定数量单位、申报要素
ALTER TABLE erp.packing_profiles
  ADD COLUMN IF NOT EXISTS english_name text,
  ADD COLUMN IF NOT EXISTS brand text,
  ADD COLUMN IF NOT EXISTS legal_unit text,
  ADD COLUMN IF NOT EXISTS declaration_elements text;

-- 出口单证设置：卖方/出口代理人自有业务信息（可维护，生成时带入单头快照）
ALTER TABLE erp.customs_settings
  ADD COLUMN IF NOT EXISTS seller_name text,
  ADD COLUMN IF NOT EXISTS seller_address text,
  ADD COLUMN IF NOT EXISTS seller_uscc text,
  ADD COLUMN IF NOT EXISTS seller_customs_code text,
  ADD COLUMN IF NOT EXISTS seller_phone text,
  ADD COLUMN IF NOT EXISTS agent_name text,
  ADD COLUMN IF NOT EXISTS agent_name_en text,
  ADD COLUMN IF NOT EXISTS agent_address text,
  ADD COLUMN IF NOT EXISTS agent_address_en text,
  ADD COLUMN IF NOT EXISTS agent_uscc text,
  ADD COLUMN IF NOT EXISTS agent_customs_code text,
  ADD COLUMN IF NOT EXISTS agent_phone text,
  ADD COLUMN IF NOT EXISTS customs_contact_name text,
  ADD COLUMN IF NOT EXISTS customs_contact_phone text,
  ADD COLUMN IF NOT EXISTS payment_terms text,
  ADD COLUMN IF NOT EXISTS transport_method text,
  ADD COLUMN IF NOT EXISTS packaging_type text,
  ADD COLUMN IF NOT EXISTS other_packaging text,
  ADD COLUMN IF NOT EXISTS brand text,
  ADD COLUMN IF NOT EXISTS declaration_elements_template text,
  ADD COLUMN IF NOT EXISTS domestic_source_place text,
  ADD COLUMN IF NOT EXISTS marks_remark text;

-- 单头补：六单证共用字段（编号/日期/卖方代理快照/费用/口岸等）
ALTER TABLE erp.customs_declarations
  ADD COLUMN IF NOT EXISTS contract_no text,
  ADD COLUMN IF NOT EXISTS invoice_no text,
  ADD COLUMN IF NOT EXISTS packing_no text,
  ADD COLUMN IF NOT EXISTS document_date date,
  ADD COLUMN IF NOT EXISTS contract_date date,
  ADD COLUMN IF NOT EXISTS arrival_date date,
  ADD COLUMN IF NOT EXISTS seller_name text,
  ADD COLUMN IF NOT EXISTS seller_address text,
  ADD COLUMN IF NOT EXISTS seller_uscc text,
  ADD COLUMN IF NOT EXISTS seller_customs_code text,
  ADD COLUMN IF NOT EXISTS seller_phone text,
  ADD COLUMN IF NOT EXISTS agent_name text,
  ADD COLUMN IF NOT EXISTS agent_name_en text,
  ADD COLUMN IF NOT EXISTS agent_address text,
  ADD COLUMN IF NOT EXISTS agent_address_en text,
  ADD COLUMN IF NOT EXISTS agent_uscc text,
  ADD COLUMN IF NOT EXISTS agent_customs_code text,
  ADD COLUMN IF NOT EXISTS agent_phone text,
  ADD COLUMN IF NOT EXISTS buyer_phone text,
  ADD COLUMN IF NOT EXISTS trade_country text,
  ADD COLUMN IF NOT EXISTS exit_customs text,
  ADD COLUMN IF NOT EXISTS departure_port text,
  ADD COLUMN IF NOT EXISTS transport_tool text,
  ADD COLUMN IF NOT EXISTS bill_no text,
  ADD COLUMN IF NOT EXISTS license_no text,
  ADD COLUMN IF NOT EXISTS freight_cents bigint,
  ADD COLUMN IF NOT EXISTS insurance_cents bigint,
  ADD COLUMN IF NOT EXISTS misc_cents bigint,
  ADD COLUMN IF NOT EXISTS packaging_type text,
  ADD COLUMN IF NOT EXISTS other_packaging text,
  ADD COLUMN IF NOT EXISTS payment_terms text,
  ADD COLUMN IF NOT EXISTS transport_method text,
  ADD COLUMN IF NOT EXISTS customs_contact_name text,
  ADD COLUMN IF NOT EXISTS customs_contact_phone text,
  ADD COLUMN IF NOT EXISTS special_relationship boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS price_impact boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS royalty_payment boolean NOT NULL DEFAULT false;

-- 明细补：英文品名、品牌、申报要素、法定数量（双单位）、最终目的国、境内货源地
ALTER TABLE erp.customs_declaration_lines
  ADD COLUMN IF NOT EXISTS english_name text,
  ADD COLUMN IF NOT EXISTS brand text,
  ADD COLUMN IF NOT EXISTS declaration_elements text,
  ADD COLUMN IF NOT EXISTS legal_quantity numeric(14, 4),
  ADD COLUMN IF NOT EXISTS legal_unit text,
  ADD COLUMN IF NOT EXISTS final_destination text,
  ADD COLUMN IF NOT EXISTS domestic_source_place text;

-- 默认设置种子：卖方/代理方自有业务信息与常用默认值（管理员可在界面维护覆盖；
-- 客户数据不在此列，始终来自订单/客户主数据）。已存在设置行则不覆盖。
INSERT INTO erp.customs_settings (
  id, domestic_shipper, domestic_shipper_code, trade_mode, exemption_nature,
  incoterm, transport_mode, origin_country,
  seller_name, seller_address, seller_uscc, seller_customs_code,
  agent_name, agent_name_en, agent_address, agent_address_en,
  agent_uscc, agent_customs_code, agent_phone,
  payment_terms, transport_method, packaging_type, brand,
  declaration_elements_template, domestic_source_place, marks_remark
) VALUES (
  1,
  '宁波一达通外贸服务有限公司', '91330204MA2829GU0K', '一般贸易', '一般征税',
  'CIF', NULL, '中国',
  '宁波皓驰进出口贸易有限公司',
  '浙江省宁波市北仑区戚家山街道环球经贸大厦1幢413室-2',
  '91330206MADC9AAG25', '33029600VK',
  '宁波一达通外贸服务有限公司',
  'Ningbo OneTouch Foreign Trade Service Co., Ltd.',
  '浙江省宁波市鄞州区东胜街道曙光北路12弄29号1幢（2-1）',
  'BUILDING 1, NO. 29, LANE 12, SHUGUANG NORTH ROAD, DONGSHENG STREET, YINZHOU DISTRICT, NINGBO CITY, ZHEJIANG PROVINCE (2-1)',
  '91330204MA2829GU0K', '33029679WE', '0574-87737823',
  'TT', 'Best Way', '纸制或纤维板制盒/箱', '无品牌',
  '品牌类型：{brand}|出口享惠情况：出口货物在最终目的国（地区）不享受优惠关税|种类：{kind}|品牌:{brand}',
  '宁波其他（33029）', '退税 无纸化报关'
)
ON CONFLICT (id) DO NOTHING;
