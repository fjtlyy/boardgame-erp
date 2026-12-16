-- =============================================================================
--  0031 · 应收应付对账（收付款记录 + 核销明细 + 账期）
--
--  口径：
--    应收 = 订单总金额（非取消、非草稿；可切换为出口单证已出金额口径）
--    应付 = 子合同金额优先（无子合同时用供应商进项发票价税合计兜底），
--           进项发票只作对账参考，不与子合同重复计入应付余额。
--  一笔收/付款可拆分核销多个订单/子合同/进项发票（payment_allocations），
--  核销金额为付款币种分，服务端校验不超付款总额与单据余额。
--  金额一律整数分；汇率快照 numeric(14,6) 沿用 exchange_rates 精度。
--  幂等：ADD COLUMN / CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE。
-- =============================================================================

-- 账期（天）：应收到期日 = 预计出货日 + 客户账期；应付到期日 = 子合同交付日 + 供应商账期
ALTER TABLE erp.customers
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 30;
ALTER TABLE erp.suppliers
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 30;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'customers_payment_terms_check'
                   AND conrelid = 'erp.customers'::regclass) THEN
    ALTER TABLE erp.customers
      ADD CONSTRAINT customers_payment_terms_check
      CHECK (payment_terms_days BETWEEN 0 AND 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'suppliers_payment_terms_check'
                   AND conrelid = 'erp.suppliers'::regclass) THEN
    ALTER TABLE erp.suppliers
      ADD CONSTRAINT suppliers_payment_terms_check
      CHECK (payment_terms_days BETWEEN 0 AND 365);
  END IF;
END $$;

-- ─── 收付款记录 ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction        text NOT NULL CHECK (direction IN ('in', 'out')), -- in=收款 out=付款
  customer_id      uuid REFERENCES erp.customers (id) ON DELETE RESTRICT,
  supplier_id      uuid REFERENCES erp.suppliers (id) ON DELETE RESTRICT,
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  currency         text NOT NULL DEFAULT 'CNY' CHECK (length(currency) = 3),
  -- 汇率快照：1 单位付款币种 = rate_to_cny 元；CNY 固定 1，缺汇率时为空
  rate_to_cny      numeric(14, 6) CHECK (rate_to_cny IS NULL OR rate_to_cny > 0),
  amount_cny_cents bigint, -- 服务端按快照汇率折算，缺汇率为空不强行合并
  paid_on          date NOT NULL DEFAULT current_date,
  method           text NOT NULL DEFAULT '银行转账', -- TT/银行转账/现金/其他
  reference_no     text, -- 水单号/参考号
  note             text,
  created_by       uuid,
  updated_by       uuid,
  deleted_at       timestamptz,
  deleted_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- 收款必须挂客户、付款必须挂供应商，二选一不混挂
  CONSTRAINT payments_party_check CHECK (
    (direction = 'in'  AND customer_id IS NOT NULL AND supplier_id IS NULL) OR
    (direction = 'out' AND supplier_id IS NOT NULL AND customer_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_payments_customer
  ON erp.payments (customer_id, paid_on DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_payments_supplier
  ON erp.payments (supplier_id, paid_on DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_payments_direction_date
  ON erp.payments (direction, paid_on DESC) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_payments_updated_at ON erp.payments;
CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON erp.payments
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 核销明细：一笔款拆分核销多个单据 ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.payment_allocations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          uuid NOT NULL REFERENCES erp.payments (id) ON DELETE CASCADE,
  order_id            uuid REFERENCES erp.orders (id) ON DELETE RESTRICT,
  sub_contract_id     uuid REFERENCES erp.sub_contracts (id) ON DELETE RESTRICT,
  incoming_invoice_id uuid REFERENCES erp.incoming_invoices (id) ON DELETE RESTRICT,
  amount_cents        bigint NOT NULL CHECK (amount_cents > 0), -- 付款币种分
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- 每行恰好核销一种单据
  CONSTRAINT payment_allocations_target_check CHECK (
    (order_id IS NOT NULL)::int
    + (sub_contract_id IS NOT NULL)::int
    + (incoming_invoice_id IS NOT NULL)::int = 1
  )
);

CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
  ON erp.payment_allocations (payment_id);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_order
  ON erp.payment_allocations (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_allocations_sub
  ON erp.payment_allocations (sub_contract_id) WHERE sub_contract_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_allocations_invoice
  ON erp.payment_allocations (incoming_invoice_id) WHERE incoming_invoice_id IS NOT NULL;

-- 同一笔款对同一单据只记一行（拆分靠多行不同单据，防重复行绕过余额校验）
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_order
  ON erp.payment_allocations (payment_id, order_id) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_sub
  ON erp.payment_allocations (payment_id, sub_contract_id) WHERE sub_contract_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_invoice
  ON erp.payment_allocations (payment_id, incoming_invoice_id)
  WHERE incoming_invoice_id IS NOT NULL;

-- ─── 收付款审计 ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.payment_audit (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES erp.payments (id) ON DELETE CASCADE,
  action     text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
  actor_id   uuid,
  summary    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_audit_payment
  ON erp.payment_audit (payment_id, created_at DESC);
