-- =============================================================================
--  0007 · Fix v_order_summary：发货批次计数被 shipment_items 膨胀
-- =============================================================================

CREATE OR REPLACE VIEW erp.v_order_summary AS
SELECT
  o.id,
  o.code,
  o.title,
  o.status,
  o.customer_id,
  c.code  AS customer_code,
  c.name  AS customer_name,
  o.total_quantity,
  o.item_count,
  o.currency,
  o.total_amount,
  o.expected_ship_date,
  COALESCE(sc.cnt, 0)             AS sub_contract_count,
  COALESCE(sc.delivered, 0)       AS sub_contracts_delivered,
  COALESCE(sh.cnt, 0)             AS shipment_count,
  COALESCE(si.shipped_qty, 0)     AS total_shipped_quantity,
  o.created_at,
  o.updated_at
FROM erp.orders o
LEFT JOIN erp.customers c ON c.id = o.customer_id
LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS cnt,
         COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered
  FROM erp.sub_contracts WHERE order_id = o.id
) sc ON TRUE
LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS cnt
  FROM erp.shipments WHERE order_id = o.id
) sh ON TRUE
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(quantity), 0)::int AS shipped_qty
  FROM erp.shipment_items WHERE order_id = o.id
) si ON TRUE;
