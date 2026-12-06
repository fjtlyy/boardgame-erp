-- =============================================================================
--  0009 · 商品（Product）层抽象 + 商品模板自学习
--
--  设计要点：
--    1) 数据上仍保持扁平 components.items[]，每个 item 可携带可选元数据
--         · productGroup  : string  同一商品下的配件共享同一 group id
--         · productName   : string  商品名（如 "卡特岛"）；nullable
--       这样 sub_contract_items / shipment_items 仍按 component_id 引用，
--       DB 既有拆单 / 分批发货的 trigger 与 view 全部不需改动。
--    2) 订单 total_quantity 改为"商品套数总和"：
--         · 同一 productGroup 内所有配件 quantity 应一致（前端约束）
--         · 计算时按 group 取一次代表 quantity；没填 productGroup 的 item 按
--           "散件商品" 自成一组。
--    3) 增加 erp.product_templates 表 + erp.product_template_touch() 函数：
--       下单时自动 upsert：商品名 → 配件清单（带默认 values）+ usage_count++
--       下次输入同名商品就能拉到上次保存的全部配件与参数。
-- =============================================================================

-- ─── 1. bom_total_quantity 升级为"按商品组取套数"逻辑 ──────────────────────────
CREATE OR REPLACE FUNCTION erp.bom_total_quantity(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM(qty), 0)::int
  FROM (
    SELECT MAX((it ->> 'quantity')::int) AS qty
    FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb))
         WITH ORDINALITY AS t(it, ord)
    WHERE (it ->> 'quantity') ~ '^\d+$'
    GROUP BY COALESCE(it ->> 'productGroup', '__solo__:' || ord::text)
  ) g
$$;

-- ─── 2. 商品模板表 ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.product_templates (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        citext      NOT NULL UNIQUE,
  components  jsonb       NOT NULL DEFAULT '[]'::jsonb,
  usage_count integer     NOT NULL DEFAULT 1,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_product_templates_updated_at ON erp.product_templates;
CREATE TRIGGER trg_product_templates_updated_at
  BEFORE UPDATE ON erp.product_templates
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_product_templates_usage
  ON erp.product_templates (usage_count DESC, last_used_at DESC);

-- ─── 3. upsert 商品模板（同事务内被 createOrder 调用） ───────────────────────
--   p_components：JSONB 数组，每项形如
--     { "accessoryCode": "box", "values": {...} }
--   每次调用：name 已存在则覆盖 components 并 usage_count + 1；不存在则插入。
CREATE OR REPLACE FUNCTION erp.product_template_touch(
  p_name text,
  p_components jsonb
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RETURN NULL;
  END IF;

  INSERT INTO erp.product_templates (name, components, usage_count, last_used_at)
  VALUES (btrim(p_name), COALESCE(p_components, '[]'::jsonb), 1, now())
  ON CONFLICT (name) DO UPDATE
    SET components   = EXCLUDED.components,
        usage_count  = erp.product_templates.usage_count + 1,
        last_used_at = now()
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- ─── 4. dictionary 预置 product_name 组（让 datalist 即使无模板也能列出） ────
INSERT INTO erp.dictionary (group_key, value, label)
VALUES ('product_name', '__placeholder__', NULL)
ON CONFLICT DO NOTHING;
DELETE FROM erp.dictionary WHERE group_key = 'product_name' AND value = '__placeholder__';
