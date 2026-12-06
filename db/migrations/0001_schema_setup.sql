-- =============================================================================
--  0001 · Schema setup, extensions, enum types, helper functions
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS erp;

-- citext 用于不区分大小写的 code/name 字段（订单号、客户编码…）
CREATE EXTENSION IF NOT EXISTS citext;

-- pgcrypto 老习惯（PG 15 起 gen_random_uuid 已是 core，但留着不亏）
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ─── 枚举类型 ────────────────────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE erp.order_status AS ENUM (
    'draft',              -- 草稿
    'confirmed',          -- 已确认
    'in_production',      -- 生产中
    'partially_shipped',  -- 部分发货
    'shipped',            -- 已全部发货
    'closed',             -- 关闭（已收款 / 已对账）
    'cancelled'           -- 取消
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE erp.subcontract_status AS ENUM (
    'draft',              -- 草稿（拆单内部）
    'issued',             -- 已下发供应商
    'in_production',      -- 生产中
    'qc',                 -- 质检
    'delivered',          -- 已交付
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE erp.shipment_status AS ENUM (
    'planned',            -- 已计划
    'picking',            -- 拣货中
    'in_transit',         -- 运输中
    'delivered',          -- 已签收
    'exception',          -- 异常
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE erp.supplier_category AS ENUM (
    'printing',
    'plastic',
    'wood',
    'metal',
    'paper',
    'assembly',           -- 组装/包装厂
    'logistics',          -- 物流仓
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── 通用 trigger：自动维护 updated_at ──────────────────────────────────────
CREATE OR REPLACE FUNCTION erp.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ─── 工具函数：从 components JSONB 中累加 quantity ───────────────────────────
CREATE OR REPLACE FUNCTION erp.bom_total_quantity(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM((it ->> 'quantity')::int), 0)
  FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb)) AS it
  WHERE (it ->> 'quantity') ~ '^\d+$';
$$;

CREATE OR REPLACE FUNCTION erp.bom_item_count(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_array_length(components -> 'items'), 0);
$$;

-- ─── 工具函数：从 components JSONB 提取所有配件 id（用于报表反查）────────────
CREATE OR REPLACE FUNCTION erp.bom_component_ids(components jsonb)
RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    (SELECT array_agg(it ->> 'id')
     FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb)) AS it),
    ARRAY[]::text[]
  );
$$;

-- 记录所有迁移
CREATE TABLE IF NOT EXISTS erp.schema_migrations (
  version     text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  checksum    text NOT NULL
);
