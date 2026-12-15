-- =============================================================================
--  0024 · 重算 orders.total_quantity 存量行
--
--  背景：total_quantity 是 generated column，依赖 erp.bom_total_quantity()。
--  该函数在 0009 / 0011 / 0012 三次 CREATE OR REPLACE 改了口径，但 PostgreSQL
--  不会因此重算存量行的 generated 值——迁移前建的订单可能仍是旧口径，
--  影响发货状态推进等按 total_quantity 判断的逻辑。
--
--  做法：只更新"存量值与当前函数口径不一致"的行，SET components = components
--  触发 generated column 按当前函数重算。幂等：重复执行时不一致行数为 0。
--  注意：被更新行的 updated_at 会被 trg_orders_updated_at 刷成迁移执行时间。
--
--  部署后核对（应返回 0 行）：
--    SELECT id, code, total_quantity, erp.bom_total_quantity(components) AS expected
--    FROM erp.orders
--    WHERE total_quantity IS DISTINCT FROM erp.bom_total_quantity(components);
-- =============================================================================

UPDATE erp.orders
SET components = components
WHERE total_quantity IS DISTINCT FROM erp.bom_total_quantity(components);
