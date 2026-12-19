-- =============================================================================
--  0059 · 存量卡牌背面全部填充统一背面
--
--  用户确认：已有卡牌在背面必选项上线前没有同一/不同背面的选项，
--  存量全部按「同一背面」(cardBackMode='same') 填充，不再留待确认。
--  已明确选了 'different' 的保留不覆盖；非卡牌部件不填。
--  覆盖：订单 BOM、商品库、商品模板（存档）、报价、订单部件投影、
--  配件最近值。订单更新触发投影重建，投影另行直填双保险。
--  幂等：只填缺失/非法值，重跑无副作用；不改金额/套数/其他规格。
--  订纸工单：快照背面待确认的草稿/已确认/已下单只标过期提示重新
--  生成核对，不静默改数量金额；legacy 无快照不处理。
-- =============================================================================

-- 回填前计数（部署日志可见；different 为保留数）
DO $$
DECLARE
  v_orders_pending bigint;
  v_orders_different bigint;
  v_products_pending bigint;
BEGIN
  SELECT
    COUNT(*) FILTER (WHERE COALESCE(it -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')),
    COUNT(*) FILTER (WHERE it -> 'values' ->> 'cardBackMode' = 'different')
  INTO v_orders_pending, v_orders_different
  FROM erp.orders o,
       jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb)) AS it
  WHERE it ->> 'type' = 'card';

  SELECT COUNT(*)
  INTO v_products_pending
  FROM erp.products pr,
       jsonb_array_elements(COALESCE(pr.components, '[]'::jsonb)) AS c
  WHERE c ->> 'accessoryCode' = 'card'
    AND COALESCE(c -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different');

  RAISE NOTICE '0059 存量卡牌背面回填：订单待填 % 个（different 保留 % 个），商品库待填 % 个，全部填 same',
    v_orders_pending, v_orders_different, v_products_pending;
END $$;

-- 订单 BOM：components.items[] 中 type='card' 且背面缺失/非法 → same
UPDATE erp.orders o
SET components = jsonb_set(
  o.components,
  '{items}',
  (
    SELECT jsonb_agg(
      CASE
        WHEN item ->> 'type' = 'card'
         AND COALESCE(item -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
        THEN CASE
          WHEN jsonb_typeof(item -> 'values') = 'object'
          THEN jsonb_set(item, '{values,cardBackMode}', '"same"'::jsonb, true)
          ELSE jsonb_set(item, '{values}', '{"cardBackMode":"same"}'::jsonb, true)
        END
        ELSE item
      END
      ORDER BY ord
    )
    FROM jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb))
      WITH ORDINALITY AS t(item, ord)
  )
)
WHERE jsonb_typeof(o.components -> 'items') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(o.components -> 'items') AS it
    WHERE it ->> 'type' = 'card'
      AND COALESCE(it -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
  );

-- 商品库：components[] 中 accessoryCode='card' → same
UPDATE erp.products pr
SET components = (
  SELECT jsonb_agg(
    CASE
      WHEN comp ->> 'accessoryCode' = 'card'
       AND COALESCE(comp -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
      THEN CASE
        WHEN jsonb_typeof(comp -> 'values') = 'object'
        THEN jsonb_set(comp, '{values,cardBackMode}', '"same"'::jsonb, true)
        ELSE jsonb_set(comp, '{values}', '{"cardBackMode":"same"}'::jsonb, true)
      END
      ELSE comp
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(pr.components) WITH ORDINALITY AS t(comp, ord)
)
WHERE jsonb_typeof(pr.components) = 'array'
  AND jsonb_array_length(pr.components) > 0
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(pr.components) AS c
    WHERE c ->> 'accessoryCode' = 'card'
      AND COALESCE(c -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
  );

-- 商品模板（含存档行）：components[] 中 accessoryCode='card' → same
UPDATE erp.product_templates pt
SET components = (
  SELECT jsonb_agg(
    CASE
      WHEN comp ->> 'accessoryCode' = 'card'
       AND COALESCE(comp -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
      THEN CASE
        WHEN jsonb_typeof(comp -> 'values') = 'object'
        THEN jsonb_set(comp, '{values,cardBackMode}', '"same"'::jsonb, true)
        ELSE jsonb_set(comp, '{values}', '{"cardBackMode":"same"}'::jsonb, true)
      END
      ELSE comp
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(pt.components) WITH ORDINALITY AS t(comp, ord)
)
WHERE jsonb_typeof(pt.components) = 'array'
  AND jsonb_array_length(pt.components) > 0
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(pt.components) AS c
    WHERE c ->> 'accessoryCode' = 'card'
      AND COALESCE(c -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
  );

-- 报价：components[] 中 accessoryCode='card' 或 type='card' → same
UPDATE erp.quotes q
SET components = (
  SELECT jsonb_agg(
    CASE
      WHEN (comp ->> 'accessoryCode' = 'card' OR comp ->> 'type' = 'card')
       AND COALESCE(comp -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
      THEN CASE
        WHEN jsonb_typeof(comp -> 'values') = 'object'
        THEN jsonb_set(comp, '{values,cardBackMode}', '"same"'::jsonb, true)
        ELSE jsonb_set(comp, '{values}', '{"cardBackMode":"same"}'::jsonb, true)
      END
      ELSE comp
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(q.components) WITH ORDINALITY AS t(comp, ord)
)
WHERE jsonb_typeof(q.components) = 'array'
  AND jsonb_array_length(q.components) > 0
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(q.components) AS c
    WHERE (c ->> 'accessoryCode' = 'card' OR c ->> 'type' = 'card')
      AND COALESCE(c -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
  );

-- 订单部件投影：values 快照直填（订单更新已触发重建，此为双保险）
UPDATE erp.order_components oc
SET values = jsonb_set(oc.values, '{cardBackMode}', '"same"'::jsonb, true)
WHERE (oc.kind_code = 'card' OR oc.type = 'card')
  AND COALESCE(oc.values ->> 'cardBackMode', '') NOT IN ('same', 'different');

-- 配件最近值：卡牌最近填写值补 same，下次带出即统一背面
UPDATE erp.accessory_last_values alv
SET values = jsonb_set(alv.values, '{cardBackMode}', '"same"'::jsonb, true)
WHERE alv.accessory_code = 'card'
  AND jsonb_typeof(alv.values) = 'object'
  AND COALESCE(alv.values ->> 'cardBackMode', '') NOT IN ('same', 'different');

-- 订纸工单：快照背面待确认的活跃工单标过期，提示按同一背面重新生成核对
UPDATE erp.paper_orders po
SET is_stale = true,
    stale_reason = COALESCE(NULLIF(po.stale_reason, '') || '；', '')
      || '存量卡牌已统一填同一背面，请重新生成订纸工单核对'
WHERE po.status IN ('draft', 'confirmed', 'ordered')
  AND po.card_snapshot <> '{}'::jsonb
  AND COALESCE(po.card_snapshot ->> 'cardBackMode', '') NOT IN ('same', 'different')
  AND COALESCE(po.stale_reason, '') NOT LIKE '%存量卡牌已统一填同一背面%';
