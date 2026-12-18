-- =============================================================================
--  0054 · 业务下单日期（order_date）+ 投影复合外键与散件商品名保留
--
--  1) erp.orders.order_date：业务实际下单日期（上海时区），历史行按 created_at
--     上海日期回填，新建默认当天，补索引供按日期区间统计客户下单量。
--  2) erp.order_components 补复合外键 fk_oc_line_order，与 0051 结构一致性对齐。
--  3) erp.rebuild_order_projection 修复无 productGroup 但有 productName 的历史配件
--     丢商品名的问题（FILTER (WHERE pname IS NOT NULL)），与 0046 口径一致。
--  幂等：全部 IF NOT EXISTS / CREATE OR REPLACE / 存在性检查，可重跑。
-- =============================================================================

-- ─── 1. 业务下单日期 ──────────────────────────────────────────────────────────
ALTER TABLE erp.orders
  ADD COLUMN IF NOT EXISTS order_date date;

UPDATE erp.orders
   SET order_date = (created_at AT TIME ZONE 'Asia/Shanghai')::date
 WHERE order_date IS NULL;

ALTER TABLE erp.orders
  ALTER COLUMN order_date SET DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date);

CREATE INDEX IF NOT EXISTS idx_orders_order_date
  ON erp.orders (order_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_customer_order_date
  ON erp.orders (customer_id, order_date DESC, id DESC);

-- ─── 2. order_components 复合外键（对齐 0051 NOT VALID + 尝试 VALIDATE） ─────
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_lines_id_order
  ON erp.order_lines (id, order_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_oc_line_order'
      AND conrelid = 'erp.order_components'::regclass
  ) THEN
    ALTER TABLE erp.order_components
      ADD CONSTRAINT fk_oc_line_order
      FOREIGN KEY (order_line_id, order_id)
      REFERENCES erp.order_lines (id, order_id)
      ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE erp.order_components VALIDATE CONSTRAINT fk_oc_line_order;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE '约束 fk_oc_line_order 存在存量不一致行，保持 NOT VALID；清理后重跑 0054 补验证。详情：%', SQLERRM;
  END;
END $$;

-- ─── 3. 修复投影重建函数：保留无 productGroup 但有 productName 的历史配件 ────
CREATE OR REPLACE FUNCTION erp.rebuild_order_projection(p_order_id uuid)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_customer_id uuid;
  v_total_amount numeric(14, 2);
  v_line_count integer;
BEGIN
  SELECT customer_id, total_amount INTO v_customer_id, v_total_amount
  FROM erp.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  DELETE FROM erp.order_lines WHERE order_id = p_order_id;

  WITH items AS (
    SELECT
      t.item,
      t.ord,
      COALESCE(NULLIF(btrim(t.item ->> 'id'), ''), '__item_' || (t.ord - 1)::text) AS component_id,
      NULLIF(btrim(t.item ->> 'productGroup'), '') AS grp,
      NULLIF(btrim(t.item ->> 'productName'), '') AS pname
    FROM erp.orders o
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
           THEN o.components -> 'items' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS t(item, ord)
    WHERE o.id = p_order_id
  ),
  grouped AS (
    SELECT
      COALESCE(grp, '__solo__:' || component_id) AS group_key,
      MIN(ord) AS first_ord,
      (array_agg(pname ORDER BY ord) FILTER (WHERE pname IS NOT NULL))[1] AS product_name,
      COALESCE(MAX(
        CASE WHEN (item ->> 'productSets') ~ '^[0-9]+(\.[0-9]+)?$'
              AND (item ->> 'productSets')::numeric > 0
             THEN floor((item ->> 'productSets')::numeric)::integer END
      ), 1) AS sets,
      COUNT(DISTINCT
        CASE WHEN (item ->> 'productSets') ~ '^[0-9]+(\.[0-9]+)?$'
              AND (item ->> 'productSets')::numeric > 0
             THEN floor((item ->> 'productSets')::numeric)::integer END
      ) > 1 AS sets_conflict
    FROM items
    GROUP BY 1
  ),
  matched AS (
    SELECT
      g.*,
      NULLIF(erp.normalize_product_name(g.product_name), '') AS normalized_name,
      (SELECT COALESCE(p.merged_into_id, p.id)
       FROM erp.products p
       WHERE p.customer_id = v_customer_id
         AND g.product_name IS NOT NULL
         AND p.normalized_name = erp.normalize_product_name(g.product_name)
       LIMIT 1) AS direct_id,
      (SELECT COALESCE(p.merged_into_id, p.id)
       FROM erp.aliases a
       JOIN erp.products p
         ON p.customer_id = v_customer_id
        AND p.normalized_name = erp.normalize_product_name(a.target)
       WHERE a.kind = 'product'
         AND g.product_name IS NOT NULL
         AND (a.customer_id = v_customer_id OR a.customer_id IS NULL)
         AND erp.normalize_product_name(a.alias::text)
             = erp.normalize_product_name(g.product_name)
       ORDER BY (a.customer_id IS NOT NULL) DESC
       LIMIT 1) AS alias_id
    FROM grouped g
  ),
  inserted AS (
    INSERT INTO erp.order_lines (
      order_id, product_id, product_name, normalized_name,
      product_group, sets, sets_conflict, line_amount, sort_order
    )
    SELECT
      p_order_id,
      COALESCE(direct_id, alias_id),
      product_name,
      normalized_name,
      group_key,
      sets,
      sets_conflict,
      CASE WHEN COUNT(*) OVER () = 1 THEN v_total_amount END,
      (row_number() OVER (ORDER BY first_ord) - 1)::integer
    FROM matched
    RETURNING id, product_group, sets
  )
  INSERT INTO erp.order_components (
    order_line_id, order_id, component_id, type, kind_code, alias,
    per_set_quantity, quantity, values, supplier_id, sort_order
  )
  SELECT
    l.id,
    p_order_id,
    i.component_id,
    COALESCE(NULLIF(btrim(i.item ->> 'type'), ''), 'custom'),
    CASE
      WHEN lower(btrim(COALESCE(i.item ->> 'kindCode', ''))) IN (
        'box', 'card', 'manual', 'board', 'pawn', 'token', 'dice',
        'miniature', 'insert', 'tile', 'sticker', 'bag', 'coin',
        'standee', 'screen', 'scorepad', 'custom'
      ) THEN lower(btrim(i.item ->> 'kindCode'))
      ELSE erp.component_kind_code(
        i.item ->> 'type',
        COALESCE(i.item -> 'values' ->> 'kindLabel',
                 i.item ->> 'alias',
                 i.item -> 'values' ->> 'alias')
      )
    END,
    COALESCE(NULLIF(btrim(i.item ->> 'alias'), ''),
             NULLIF(btrim(i.item -> 'values' ->> 'alias'), '')),
    per_set.qty,
    per_set.qty * l.sets,
    CASE WHEN jsonb_typeof(i.item -> 'values') = 'object'
         THEN i.item -> 'values' ELSE '{}'::jsonb END,
    CASE
      WHEN (i.item ->> 'supplierId') ~
             '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       AND EXISTS (SELECT 1 FROM erp.suppliers s
                   WHERE s.id = (i.item ->> 'supplierId')::uuid)
      THEN (i.item ->> 'supplierId')::uuid
    END,
    (row_number() OVER (PARTITION BY l.id ORDER BY i.ord) - 1)::integer
  FROM items i
  JOIN inserted l
    ON l.product_group = COALESCE(i.grp, '__solo__:' || i.component_id)
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN (i.item ->> 'quantity') ~ '^[0-9]+(\.[0-9]+)?$'
        THEN (i.item ->> 'quantity')::numeric
      WHEN (i.item -> 'values' ->> 'quantity') ~ '^[0-9]+(\.[0-9]+)?$'
        THEN (i.item -> 'values' ->> 'quantity')::numeric
      ELSE 0
    END AS qty
  ) per_set;

  SELECT COUNT(*) INTO v_line_count
  FROM erp.order_lines WHERE order_id = p_order_id;
  RETURN v_line_count;
END;
$$;

-- 仅对受影响（order_lines 缺 product_name 但 JSONB 有 productName）的订单幂等重建
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT o.id
    FROM erp.orders o
    JOIN erp.order_lines l ON l.order_id = o.id
    WHERE l.product_name IS NULL
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(o.components -> 'items') = 'array'
               THEN o.components -> 'items' ELSE '[]'::jsonb END
        ) AS it
        WHERE COALESCE(btrim(it ->> 'productName'), '') <> ''
      )
  LOOP
    PERFORM erp.rebuild_order_projection(r.id);
  END LOOP;
END $$;
