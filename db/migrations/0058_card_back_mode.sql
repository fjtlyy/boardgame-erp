-- =============================================================================
--  0058 · 卡牌背面模式必选项（同一背面 / 不同背面）
--
--  卡牌部件 values 新增 cardBackMode: 'same' | 'different'（订单表单必选，
--  服务端校验）。存量回填只认明确标识：colorMode='4c-1c'（通用牌背口径）
--  或规格文字明说「通用牌背/同一背面/统一牌背」→ same；明说
--  「不同背面/每张背面不同」→ different。其余保持缺失，界面标「背面
--  待确认」，编辑订单时要求补选，绝不静默猜。幂等：已有 cardBackMode
--  的部件不覆盖，重跑无副作用。
-- =============================================================================

-- 订单 BOM：components.items[] 中 type='card' 的部件
UPDATE erp.orders o
SET components = jsonb_set(
  o.components,
  '{items}',
  (
    SELECT jsonb_agg(
      CASE
        WHEN item ->> 'type' = 'card'
         AND COALESCE(item -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
         AND (
           lower(COALESCE(item -> 'values' ->> 'colorMode', '')) = '4c-1c'
           OR COALESCE(item -> 'values' ->> 'remark', '') ~ '通用牌背|同一背面|同一个背面|统一牌背|统一背面'
           OR COALESCE(item ->> 'alias', '') ~ '通用牌背|同一背面'
         )
        THEN jsonb_set(item, '{values,cardBackMode}', '"same"'::jsonb, true)
        WHEN item ->> 'type' = 'card'
         AND COALESCE(item -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
         AND COALESCE(item -> 'values' ->> 'remark', '') ~ '不同背面|每张背面不同|双面不同图'
        THEN jsonb_set(item, '{values,cardBackMode}', '"different"'::jsonb, true)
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
      AND (
        lower(COALESCE(it -> 'values' ->> 'colorMode', '')) = '4c-1c'
        OR COALESCE(it -> 'values' ->> 'remark', '') ~ '通用牌背|同一背面|同一个背面|统一牌背|统一背面|不同背面|每张背面不同|双面不同图'
      )
  );

-- 商品库：components[] 中 accessoryCode='card' 的部件（同口径）
UPDATE erp.products pr
SET components = (
  SELECT jsonb_agg(
    CASE
      WHEN comp ->> 'accessoryCode' = 'card'
       AND COALESCE(comp -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
       AND (
         lower(COALESCE(comp -> 'values' ->> 'colorMode', '')) = '4c-1c'
         OR COALESCE(comp -> 'values' ->> 'remark', '') ~ '通用牌背|同一背面|同一个背面|统一牌背|统一背面'
       )
      THEN jsonb_set(comp, '{values,cardBackMode}', '"same"'::jsonb, true)
      WHEN comp ->> 'accessoryCode' = 'card'
       AND COALESCE(comp -> 'values' ->> 'cardBackMode', '') NOT IN ('same', 'different')
       AND COALESCE(comp -> 'values' ->> 'remark', '') ~ '不同背面|每张背面不同|双面不同图'
      THEN jsonb_set(comp, '{values,cardBackMode}', '"different"'::jsonb, true)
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
      AND (
        lower(COALESCE(c -> 'values' ->> 'colorMode', '')) = '4c-1c'
        OR COALESCE(c -> 'values' ->> 'remark', '') ~ '通用牌背|同一背面|同一个背面|统一牌背|统一背面|不同背面|每张背面不同|双面不同图'
      )
  );
