-- =============================================================================
--  0053 · 订单行 + 部件投影实体化（DB 审计第 7 批）
--
--  背景：多游戏订单靠 orders.components JSONB items[] 的
--  productGroup/productName/productSets 标签分组，订单里没有 product_id，
--  按游戏统计/历史引用只能按名字字符串互引，套数还有 MAX/第一个/MIN
--  三种读法。0046 已补商品身份（erp.products），本迁移补订单侧实体：
--    · erp.order_lines：一行 = 一个商品组（散件自成一行），带 product_id
--      （按 客户 + 归一化名/别名 匹配商品库，匹配不上留空不猜）、
--      product_name 快照、统一口径 sets、line_amount（仅整单一行时
--      等于订单总金额，多行不分摊猜价）；
--    · erp.order_components：部件投影行，component_id 对应 JSON item id，
--      kind_code/单套用量/总件数/values 快照/计划供应商。
--  JSONB 仍是写入事实源与下单快照；投影可由
--  erp.rebuild_order_projection(order_id) 随时重建对账，回滚只需停读
--  投影（删触发器/表不影响订单数据）。同步双保险：orders 触发器同事务
--  重建 + 保存路径在商品库学习后显式再同步（新商品先学习后匹配）。
--  套数统一口径与 src/lib/order-projection.ts 一致：组内正数
--  productSets 取最大值，不一致标 sets_conflict（新数据保存时已被组内
--  一致性校验拦截，冲突只来自历史存量，数据质量脚本出清单）。
-- =============================================================================

-- ─── 1. 投影表 ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.order_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  product_id      uuid REFERENCES erp.products (id) ON DELETE SET NULL,
  product_name    text,
  normalized_name text,
  product_group   text NOT NULL,
  sets            integer NOT NULL DEFAULT 1 CHECK (sets > 0),
  sets_conflict   boolean NOT NULL DEFAULT false,
  line_amount     numeric(14, 2),
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_lines_order_group UNIQUE (order_id, product_group)
);

CREATE TABLE IF NOT EXISTS erp.order_components (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_line_id    uuid NOT NULL REFERENCES erp.order_lines (id) ON DELETE CASCADE,
  order_id         uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  component_id     text NOT NULL,
  type             text NOT NULL DEFAULT 'custom',
  kind_code        text NOT NULL DEFAULT 'custom',
  alias            text,
  per_set_quantity numeric(14, 3) NOT NULL DEFAULT 0 CHECK (per_set_quantity >= 0),
  quantity         numeric(14, 3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  values           jsonb NOT NULL DEFAULT '{}'::jsonb
                   CHECK (jsonb_typeof(values) = 'object'),
  supplier_id      uuid REFERENCES erp.suppliers (id) ON DELETE SET NULL,
  sort_order       integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
-- component_id 不加唯一：历史存量可能有重复 id（新保存路径已拒绝），
-- 投影照实保留、数据质量脚本报告，不让回填/保存被存量脏数据卡死。

CREATE INDEX IF NOT EXISTS idx_order_lines_product
  ON erp.order_lines (product_id) WHERE product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_lines_normalized_name
  ON erp.order_lines (normalized_name) WHERE normalized_name IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_components_order_component
  ON erp.order_components (order_id, component_id);
CREATE INDEX IF NOT EXISTS idx_order_components_line
  ON erp.order_components (order_line_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_order_components_kind
  ON erp.order_components (kind_code);
CREATE INDEX IF NOT EXISTS idx_order_components_supplier
  ON erp.order_components (supplier_id) WHERE supplier_id IS NOT NULL;

-- ─── 2. 重建函数（幂等：删该单投影后按 JSONB 重建） ──────────────────────────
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
      (array_agg(pname ORDER BY ord)
         FILTER (WHERE grp IS NOT NULL AND pname IS NOT NULL))[1] AS product_name,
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
      -- 商品库直配（同客户归一化名；已合并商品指向合并目标）
      (SELECT COALESCE(p.merged_into_id, p.id)
       FROM erp.products p
       WHERE p.customer_id = v_customer_id
         AND g.product_name IS NOT NULL
         AND p.normalized_name = erp.normalize_product_name(g.product_name)
       LIMIT 1) AS direct_id,
      -- 别名配（改名/合并写的旧名→新名；客户维度优先于通用别名）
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

-- ─── 3. 同步触发器（同事务；保存路径学习后还会显式再同步一次） ──────────────
CREATE OR REPLACE FUNCTION erp.orders_projection_sync()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.rebuild_order_projection(NEW.id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_projection_sync ON erp.orders;
CREATE TRIGGER trg_orders_projection_sync
  AFTER INSERT OR UPDATE OF components, customer_id, total_amount
  ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.orders_projection_sync();

-- 商品合并后历史订单行改指合并目标（改名不动 product_id，天然认领）
CREATE OR REPLACE FUNCTION erp.products_projection_merge_sync()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.merged_into_id IS NOT NULL
     AND NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id THEN
    UPDATE erp.order_lines
    SET product_id = NEW.merged_into_id, updated_at = now()
    WHERE product_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_projection_merge_sync ON erp.products;
CREATE TRIGGER trg_products_projection_merge_sync
  AFTER UPDATE OF merged_into_id ON erp.products
  FOR EACH ROW EXECUTE FUNCTION erp.products_projection_merge_sync();

-- ─── 4. 历史回填（幂等：重跑即全量重建投影，不动订单 JSONB） ────────────────
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT id FROM erp.orders LOOP
    PERFORM erp.rebuild_order_projection(r.id);
  END LOOP;
END;
$$;
