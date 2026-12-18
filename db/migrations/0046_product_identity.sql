-- =============================================================================
--  0046 · 商品身份层：erp.products（客户维度商品实体）+ 历史订单幂等回填
--
--  背景：订单 BOM 仍是 erp.orders.components JSONB 扁平 items[]，游戏靠
--  productName/productGroup 标签分组，80s 等游戏没有实体 ID；AI 引用规格要
--  按字符串搜历史订单再拼部件，product_templates 又是模板而非商品身份。
--  本迁移渐进加一层商品身份，不动订单结构、拆单/发货/发票引用方式：
--    · erp.products：(customer_id, normalized_name) 唯一，同名跨客户隔离；
--      components 存该商品最新完整部件集（与 product_templates 同形：
--      [{accessoryCode, alias, values}]），source_order_id 记录来源订单。
--    · 归一化口径与应用层 normalizeProductName 一致：NFKC（全角转半角）、
--      去首尾空白、内部空白合并为单个空格、小写。SQL 侧用 translate 覆盖
--      全角 ASCII 与全角空格，其余字符原样保留。
--    · 回填：从现有订单按 客户 + productName 分组，每组取最近一次订单里
--      该商品的完整部件集（同订单同名多组时取部件最多的一组），
--      usage_count = 出现过的订单数。无 productName 的配件不猜、不建商品。
--    · 幂等：回填 INSERT ... ON CONFLICT DO NOTHING，重跑不重复、
--      不覆盖已存在行（包括人工维护过的行，manually_maintained 标记）。
--    · 订单保存走 erp.product_identity_touch upsert；人工维护
--      （manually_maintained=true）后订单保存只累计 usage，不覆盖部件集。
--  product_templates 保留并存（模板/最近值用途不变），本表是商品身份。
-- =============================================================================

-- ─── 1. 商品名归一化（与应用层 normalizeProductName 对齐） ────────────────────
CREATE OR REPLACE FUNCTION erp.normalize_product_name(p_name text)
RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(
    regexp_replace(
      btrim(
        translate(
          COALESCE(p_name, ''),
          '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ　－＿．／',
          '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz -_./'
        )
      ),
      '\s+', ' ', 'g'
    )
  )
$$;

-- ─── 2. 商品表 ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.products (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id         uuid NOT NULL REFERENCES erp.customers (id) ON DELETE RESTRICT,
  name                text NOT NULL CHECK (btrim(name) <> ''),
  normalized_name     text NOT NULL CHECK (normalized_name <> ''),
  components          jsonb NOT NULL DEFAULT '[]'::jsonb
                      CHECK (jsonb_typeof(components) = 'array'),
  source_order_id     uuid REFERENCES erp.orders (id) ON DELETE SET NULL,
  usage_count         integer NOT NULL DEFAULT 1 CHECK (usage_count >= 0),
  last_used_at        timestamptz NOT NULL DEFAULT now(),
  manually_maintained boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_products_customer_normalized_name UNIQUE (customer_id, normalized_name)
);

CREATE INDEX IF NOT EXISTS idx_products_customer_last_used
  ON erp.products (customer_id, last_used_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_normalized_name
  ON erp.products (normalized_name);

DROP TRIGGER IF EXISTS trg_products_updated_at ON erp.products;
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON erp.products
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 3. 订单保存 upsert（同事务调用） ─────────────────────────────────────────
-- 人工维护过的商品不被订单保存覆盖部件集，只累计 usage / last_used_at；
-- 其余情况以最新订单的完整部件集为准（与 product_templates 自学习口径一致）。
CREATE OR REPLACE FUNCTION erp.product_identity_touch(
  p_customer_id uuid,
  p_name text,
  p_components jsonb,
  p_source_order_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
  v_normalized text := erp.normalize_product_name(p_name);
BEGIN
  IF p_customer_id IS NULL OR v_normalized = '' THEN
    RETURN NULL;
  END IF;

  INSERT INTO erp.products (
    customer_id, name, normalized_name, components,
    source_order_id, usage_count, last_used_at
  )
  VALUES (
    p_customer_id, btrim(p_name), v_normalized,
    COALESCE(p_components, '[]'::jsonb), p_source_order_id, 1, now()
  )
  ON CONFLICT (customer_id, normalized_name) DO UPDATE
    SET name = CASE WHEN erp.products.manually_maintained
                    THEN erp.products.name ELSE EXCLUDED.name END,
        components = CASE WHEN erp.products.manually_maintained
                          THEN erp.products.components ELSE EXCLUDED.components END,
        source_order_id = CASE WHEN erp.products.manually_maintained
                               THEN erp.products.source_order_id
                               ELSE COALESCE(EXCLUDED.source_order_id, erp.products.source_order_id) END,
        usage_count = erp.products.usage_count + 1,
        last_used_at = now()
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- ─── 4. 历史订单回填（幂等，不覆盖已存在/人工维护行） ─────────────────────────
-- 候选 = 每个订单里每个商品组（productGroup；无组时同订单同名合并为一组）的
-- 完整部件集；每 (客户, 归一化名) 取最近订单的一组（同刻取部件最多者）。
WITH item_rows AS (
  SELECT
    o.id AS order_id,
    o.customer_id,
    o.created_at,
    btrim(item ->> 'productName') AS product_name,
    erp.normalize_product_name(item ->> 'productName') AS normalized_name,
    COALESCE(NULLIF(btrim(item ->> 'productGroup'), ''), '__name__') AS group_key,
    item
  FROM erp.orders o
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
         THEN o.components -> 'items' ELSE '[]'::jsonb END
  ) AS item
  WHERE COALESCE(btrim(item ->> 'productName'), '') <> ''
),
grouped AS (
  SELECT
    order_id,
    customer_id,
    created_at,
    MAX(product_name) AS product_name,
    normalized_name,
    COUNT(*) AS component_count,
    jsonb_agg(
      jsonb_build_object(
        'accessoryCode', COALESCE(NULLIF(btrim(item ->> 'type'), ''), 'custom'),
        'alias', NULLIF(btrim(COALESCE(item ->> 'alias', item -> 'values' ->> 'alias', '')), ''),
        'values', COALESCE(item -> 'values', '{}'::jsonb)
      )
      ORDER BY item ->> 'type', item ->> 'alias'
    ) AS components
  FROM item_rows
  GROUP BY order_id, customer_id, created_at, normalized_name, group_key
),
usage AS (
  SELECT customer_id, normalized_name, COUNT(DISTINCT order_id) AS order_count
  FROM grouped
  GROUP BY customer_id, normalized_name
),
latest AS (
  SELECT DISTINCT ON (customer_id, normalized_name)
    customer_id, normalized_name, product_name, components, order_id, created_at
  FROM grouped
  ORDER BY customer_id, normalized_name, created_at DESC, component_count DESC, order_id
)
INSERT INTO erp.products (
  customer_id, name, normalized_name, components,
  source_order_id, usage_count, last_used_at
)
SELECT
  l.customer_id,
  l.product_name,
  l.normalized_name,
  l.components,
  l.order_id,
  u.order_count,
  l.created_at
FROM latest l
JOIN usage u
  ON u.customer_id = l.customer_id AND u.normalized_name = l.normalized_name
ON CONFLICT (customer_id, normalized_name) DO NOTHING;
