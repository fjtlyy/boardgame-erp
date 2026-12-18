-- =============================================================================
--  0050 · 身份与种类收口：product_templates 退役 + 部件 kind_code + 命名词典
--
--  背景（DB 审计第 4 批）：products（0046）+ product_templates + 最近值三处
--  同写必然漂移，通用模板（customer_id 为空）还可能串客户带规格；部件种类
--  只有 box/card/custom，说明书/骰子/棋子靠 kindLabel 自由文本分裂判断。
--  本迁移：
--    1) erp.component_kind_code(type,label)：与应用层 lib/component-kind
--       同口径的受控种类映射（精确→包含，未知 custom 不猜）。
--    2) 历史部件回填 kindCode：orders.components.items[]、products.components、
--       product_templates.components（归档也补，方便核对）；kindLabel 原样保留。
--    3) 客户专属模板合并进 products（同客户同归一化名缺失才补，不覆盖）；
--       全部模板标 retired_at 归档只读，通用模板单独标注隔离原因。
--       应用层自本批起停写模板、停读通用行；回滚只需恢复旧代码，数据未删。
--    4) accessory_last_values 旧键 custom:<已知种类文案> 改键 kind:<code>
--       （说明书/规则书/manual 并键），冲突保留较新一份；未知种类键不动。
--    5) products.merged_into_id：商品合并留痕（管理员合并入口写）。
--    6) 字典 accessory.kind_label 预置受控种类显示名候选。
--  幂等：重跑不重复合并、不覆盖、不改已回填值。
-- =============================================================================

-- ─── 1. 种类映射函数（与 src/lib/component-kind.ts 对齐） ───────────────────
CREATE OR REPLACE FUNCTION erp.normalize_kind_label(p_label text)
RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
    lower(btrim(translate(
      COALESCE(p_label, ''),
      '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ　',
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz '
    ))),
    '[\s\-_·・.。/\\()（）\[\]]+', '', 'g'
  )
$$;

CREATE OR REPLACE FUNCTION erp.component_kind_code(p_type text, p_label text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_type text := lower(btrim(COALESCE(p_type, '')));
  v_label text := erp.normalize_kind_label(p_label);
  v_code text;
BEGIN
  IF v_type IN ('box', 'card') THEN
    RETURN v_type;
  END IF;
  IF v_type IN ('manual','board','pawn','token','dice','miniature','insert',
                'tile','sticker','bag','coin','standee','screen','scorepad') THEN
    RETURN v_type;
  END IF;
  -- 精确映射
  v_code := CASE v_label
    WHEN '盒子' THEN 'box' WHEN '外盒' THEN 'box' WHEN '彩盒' THEN 'box'
    WHEN '天地盖' THEN 'box' WHEN '盒' THEN 'box' WHEN 'box' THEN 'box'
    WHEN 'boxes' THEN 'box' WHEN 'carton' THEN 'box'
    WHEN '卡牌' THEN 'card' WHEN '卡片' THEN 'card' WHEN '牌组' THEN 'card'
    WHEN '卡组' THEN 'card' WHEN '基础卡牌' THEN 'card' WHEN 'card' THEN 'card'
    WHEN 'cards' THEN 'card' WHEN 'playingcards' THEN 'card'
    WHEN '说明书' THEN 'manual' WHEN '规则书' THEN 'manual' WHEN '规则册' THEN 'manual'
    WHEN '说明册' THEN 'manual' WHEN '手册' THEN 'manual' WHEN '说明单' THEN 'manual'
    WHEN 'manual' THEN 'manual' WHEN 'rulebook' THEN 'manual'
    WHEN 'instructions' THEN 'manual' WHEN 'instruction' THEN 'manual'
    WHEN 'booklet' THEN 'manual'
    WHEN '棋盘' THEN 'board' WHEN '版图' THEN 'board' WHEN '游戏板' THEN 'board'
    WHEN 'board' THEN 'board' WHEN 'gameboard' THEN 'board' WHEN 'mainboard' THEN 'board'
    WHEN '棋子' THEN 'pawn' WHEN '棋' THEN 'pawn' WHEN 'pawn' THEN 'pawn'
    WHEN 'pawns' THEN 'pawn' WHEN 'meeple' THEN 'pawn' WHEN 'meeples' THEN 'pawn'
    WHEN '标记' THEN 'token' WHEN '指示物' THEN 'token' WHEN '筹码' THEN 'token'
    WHEN 'token' THEN 'token' WHEN 'tokens' THEN 'token'
    WHEN 'marker' THEN 'token' WHEN 'markers' THEN 'token'
    WHEN '骰子' THEN 'dice' WHEN '色子' THEN 'dice' WHEN 'dice' THEN 'dice'
    WHEN 'die' THEN 'dice'
    WHEN '模型' THEN 'miniature' WHEN '微缩模型' THEN 'miniature' WHEN '微缩' THEN 'miniature'
    WHEN 'miniature' THEN 'miniature' WHEN 'miniatures' THEN 'miniature'
    WHEN 'mini' THEN 'miniature' WHEN 'figure' THEN 'miniature' WHEN 'figures' THEN 'miniature'
    WHEN '内托' THEN 'insert' WHEN '内衬' THEN 'insert' WHEN '内盒' THEN 'insert'
    WHEN 'insert' THEN 'insert' WHEN 'tray' THEN 'insert'
    WHEN '板块' THEN 'tile' WHEN '拼块' THEN 'tile' WHEN 'tile' THEN 'tile'
    WHEN 'tiles' THEN 'tile'
    WHEN '贴纸' THEN 'sticker' WHEN 'sticker' THEN 'sticker' WHEN 'stickers' THEN 'sticker'
    WHEN '袋子' THEN 'bag' WHEN '自封袋' THEN 'bag' WHEN '收纳袋' THEN 'bag'
    WHEN '布袋' THEN 'bag' WHEN 'bag' THEN 'bag' WHEN 'bags' THEN 'bag'
    WHEN 'pouch' THEN 'bag'
    WHEN '钱币' THEN 'coin' WHEN '硬币' THEN 'coin' WHEN '金币' THEN 'coin'
    WHEN 'coin' THEN 'coin' WHEN 'coins' THEN 'coin'
    WHEN '立牌' THEN 'standee' WHEN 'standee' THEN 'standee' WHEN 'standees' THEN 'standee'
    WHEN '屏风' THEN 'screen' WHEN '挡板' THEN 'screen' WHEN 'screen' THEN 'screen'
    WHEN 'playerscreen' THEN 'screen'
    WHEN '计分纸' THEN 'scorepad' WHEN '记分纸' THEN 'scorepad'
    WHEN '计分本' THEN 'scorepad' WHEN '记分本' THEN 'scorepad'
    WHEN 'scorepad' THEN 'scorepad' WHEN 'scoresheet' THEN 'scorepad'
    ELSE NULL
  END;
  IF v_code IS NOT NULL THEN
    RETURN v_code;
  END IF;
  -- 包含映射（长别名优先，与应用层一致的常用子集）
  IF v_label LIKE '%说明书%' OR v_label LIKE '%规则书%' OR v_label LIKE '%manual%' THEN
    RETURN 'manual';
  ELSIF v_label LIKE '%微缩%' OR v_label LIKE '%miniature%' THEN
    RETURN 'miniature';
  ELSIF v_label LIKE '%卡牌%' OR v_label LIKE '%卡片%' OR v_label LIKE '%牌组%' THEN
    RETURN 'card';
  ELSIF v_label LIKE '%棋盘%' OR v_label LIKE '%版图%' THEN
    RETURN 'board';
  ELSIF v_label LIKE '%骰子%' OR v_label LIKE '%dice%' THEN
    RETURN 'dice';
  ELSIF v_label LIKE '%棋子%' OR v_label LIKE '%meeple%' THEN
    RETURN 'pawn';
  ELSIF v_label LIKE '%内托%' OR v_label LIKE '%内衬%' OR v_label LIKE '%内盒%' THEN
    RETURN 'insert';
  ELSIF v_label LIKE '%盒子%' OR v_label LIKE '%外盒%' OR v_label LIKE '%彩盒%' THEN
    RETURN 'box';
  ELSIF v_label LIKE '%贴纸%' OR v_label LIKE '%sticker%' THEN
    RETURN 'sticker';
  ELSIF v_label LIKE '%板块%' OR v_label LIKE '%tile%' THEN
    RETURN 'tile';
  ELSIF v_label LIKE '%立牌%' OR v_label LIKE '%standee%' THEN
    RETURN 'standee';
  ELSIF v_label LIKE '%屏风%' OR v_label LIKE '%挡板%' THEN
    RETURN 'screen';
  ELSIF v_label LIKE '%计分%' OR v_label LIKE '%记分%' OR v_label LIKE '%score%' THEN
    RETURN 'scorepad';
  ELSIF v_label LIKE '%钱币%' OR v_label LIKE '%硬币%' OR v_label LIKE '%coin%' THEN
    RETURN 'coin';
  ELSIF v_label LIKE '%袋子%' OR v_label LIKE '%自封袋%' OR v_label LIKE '%bag%' THEN
    RETURN 'bag';
  ELSIF v_label LIKE '%标记%' OR v_label LIKE '%筹码%' OR v_label LIKE '%token%' THEN
    RETURN 'token';
  ELSIF v_label LIKE '%模型%' THEN
    RETURN 'miniature';
  END IF;
  RETURN 'custom';
END;
$$;

-- ─── 2. products 合并留痕列 ─────────────────────────────────────────────────
ALTER TABLE erp.products
  ADD COLUMN IF NOT EXISTS merged_into_id uuid REFERENCES erp.products (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_merged_into
  ON erp.products (merged_into_id) WHERE merged_into_id IS NOT NULL;

-- ─── 3. product_templates 退役标记 + 客户模板合并进 products ───────────────
ALTER TABLE erp.product_templates
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retirement_reason text;

-- 客户专属模板：同客户同归一化名在商品库缺失才补（不覆盖已有身份/人工维护）
INSERT INTO erp.products (
  customer_id, name, normalized_name, components, source_order_id,
  usage_count, last_used_at, manually_maintained
)
SELECT
  t.customer_id,
  btrim(t.name),
  erp.normalize_product_name(t.name),
  CASE WHEN jsonb_typeof(t.components) = 'array' THEN t.components ELSE '[]'::jsonb END,
  t.source_order_id,
  GREATEST(t.usage_count, 1),
  t.last_used_at,
  false
FROM erp.product_templates t
WHERE t.customer_id IS NOT NULL
  AND btrim(t.name) <> ''
  AND erp.normalize_product_name(t.name) <> ''
ON CONFLICT (customer_id, normalized_name) DO NOTHING;

-- 全部模板归档只读：通用行单独标注（串客户风险隔离），客户行标注已合并/被商品库取代
UPDATE erp.product_templates
SET retired_at = now(),
    retirement_reason = CASE
      WHEN customer_id IS NULL THEN 'generic-archived: 通用模板退役隔离，不再跨客户引用'
      ELSE 'superseded-by-products: 商品身份以 erp.products 为准'
    END
WHERE retired_at IS NULL;

-- ─── 4. 历史部件 kindCode 回填（不 bump updated_at） ────────────────────────
ALTER TABLE erp.orders DISABLE TRIGGER trg_orders_updated_at;
UPDATE erp.orders o
SET components = jsonb_set(
  o.components,
  '{items}',
  COALESCE((
    SELECT jsonb_agg(
      item || jsonb_build_object(
        'kindCode',
        erp.component_kind_code(
          item ->> 'type',
          COALESCE(item -> 'values' ->> 'kindLabel', item ->> 'alias', item -> 'values' ->> 'alias')
        )
      )
      ORDER BY ord
    )
    FROM jsonb_array_elements(o.components -> 'items') WITH ORDINALITY AS t(item, ord)
  ), '[]'::jsonb)
)
WHERE jsonb_typeof(o.components -> 'items') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(o.components -> 'items') AS item
    WHERE COALESCE(item ->> 'kindCode', '') <> erp.component_kind_code(
      item ->> 'type',
      COALESCE(item -> 'values' ->> 'kindLabel', item ->> 'alias', item -> 'values' ->> 'alias')
    )
  );
ALTER TABLE erp.orders ENABLE TRIGGER trg_orders_updated_at;

ALTER TABLE erp.products DISABLE TRIGGER trg_products_updated_at;
UPDATE erp.products p
SET components = COALESCE((
  SELECT jsonb_agg(
    elem || jsonb_build_object(
      'kindCode',
      erp.component_kind_code(
        elem ->> 'accessoryCode',
        COALESCE(elem -> 'values' ->> 'kindLabel', elem ->> 'alias', elem -> 'values' ->> 'alias')
      )
    )
    ORDER BY ord
  )
  FROM jsonb_array_elements(p.components) WITH ORDINALITY AS t(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(p.components) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p.components) AS elem
    WHERE COALESCE(elem ->> 'kindCode', '') <> erp.component_kind_code(
      elem ->> 'accessoryCode',
      COALESCE(elem -> 'values' ->> 'kindLabel', elem ->> 'alias', elem -> 'values' ->> 'alias')
    )
  );
ALTER TABLE erp.products ENABLE TRIGGER trg_products_updated_at;

-- 归档模板同样补码，方便日后核对（只读归档，不再被业务读取）
UPDATE erp.product_templates t
SET components = COALESCE((
  SELECT jsonb_agg(
    elem || jsonb_build_object(
      'kindCode',
      erp.component_kind_code(
        elem ->> 'accessoryCode',
        COALESCE(elem -> 'values' ->> 'kindLabel', elem ->> 'alias', elem -> 'values' ->> 'alias')
      )
    )
    ORDER BY ord
  )
  FROM jsonb_array_elements(t.components) WITH ORDINALITY AS e(elem, ord)
), '[]'::jsonb)
WHERE jsonb_typeof(t.components) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(t.components) AS elem
    WHERE COALESCE(elem ->> 'kindCode', '') <> erp.component_kind_code(
      elem ->> 'accessoryCode',
      COALESCE(elem -> 'values' ->> 'kindLabel', elem ->> 'alias', elem -> 'values' ->> 'alias')
    )
  );

-- ─── 5. accessory_last_values 旧键改 kind:<code> ───────────────────────────
DO $$
DECLARE
  r record;
  v_code text;
  v_new_key text;
BEGIN
  FOR r IN
    SELECT accessory_code, customer_id, values, usage_count, last_used_at
    FROM erp.accessory_last_values
    WHERE accessory_code LIKE 'custom:%'
  LOOP
    v_code := erp.component_kind_code('custom', substring(r.accessory_code FROM 8));
    IF v_code = 'custom' THEN
      CONTINUE; -- 未知种类不猜，保留原键待人工归类
    END IF;
    v_new_key := 'kind:' || v_code;
    IF r.customer_id IS NULL THEN
      INSERT INTO erp.accessory_last_values (accessory_code, customer_id, values, usage_count, last_used_at)
      VALUES (v_new_key, NULL, r.values, r.usage_count, r.last_used_at)
      ON CONFLICT (accessory_code) WHERE customer_id IS NULL DO UPDATE
        SET values = CASE WHEN EXCLUDED.last_used_at > erp.accessory_last_values.last_used_at
                          THEN EXCLUDED.values ELSE erp.accessory_last_values.values END,
            usage_count = erp.accessory_last_values.usage_count + EXCLUDED.usage_count,
            last_used_at = GREATEST(erp.accessory_last_values.last_used_at, EXCLUDED.last_used_at);
    ELSE
      INSERT INTO erp.accessory_last_values (accessory_code, customer_id, values, usage_count, last_used_at)
      VALUES (v_new_key, r.customer_id, r.values, r.usage_count, r.last_used_at)
      ON CONFLICT (customer_id, accessory_code) WHERE customer_id IS NOT NULL DO UPDATE
        SET values = CASE WHEN EXCLUDED.last_used_at > erp.accessory_last_values.last_used_at
                          THEN EXCLUDED.values ELSE erp.accessory_last_values.values END,
            usage_count = erp.accessory_last_values.usage_count + EXCLUDED.usage_count,
            last_used_at = GREATEST(erp.accessory_last_values.last_used_at, EXCLUDED.last_used_at);
    END IF;
    DELETE FROM erp.accessory_last_values
    WHERE accessory_code = r.accessory_code
      AND customer_id IS NOT DISTINCT FROM r.customer_id;
  END LOOP;
END;
$$;

-- ─── 6. 字典预置受控种类显示名（命名词典候选，不覆盖已有） ─────────────────
INSERT INTO erp.dictionary (group_key, value)
VALUES
  ('accessory.kind_label', '盒子'),
  ('accessory.kind_label', '卡牌'),
  ('accessory.kind_label', '说明书'),
  ('accessory.kind_label', '棋盘'),
  ('accessory.kind_label', '棋子'),
  ('accessory.kind_label', '标记'),
  ('accessory.kind_label', '骰子'),
  ('accessory.kind_label', '模型'),
  ('accessory.kind_label', '内托'),
  ('accessory.kind_label', '板块'),
  ('accessory.kind_label', '贴纸'),
  ('accessory.kind_label', '袋子'),
  ('accessory.kind_label', '钱币'),
  ('accessory.kind_label', '立牌'),
  ('accessory.kind_label', '屏风'),
  ('accessory.kind_label', '计分纸')
ON CONFLICT (group_key, value) DO NOTHING;
