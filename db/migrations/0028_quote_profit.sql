-- =============================================================================
--  0028 · 报价成本与利润测算
--
--  新增：汇率表（可维护，折算人民币用）、报价记录、订单手动成本项。
--  金额一律整数分；汇率 numeric(14,6)（1 单位外币 = rate_to_cny 元人民币）。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.exchange_rates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  currency    text NOT NULL CHECK (length(currency) = 3),
  rate_to_cny numeric(14, 6) NOT NULL CHECK (rate_to_cny > 0),
  rate_date   date NOT NULL DEFAULT current_date,
  note        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (currency, rate_date)
);

DROP TRIGGER IF EXISTS trg_exchange_rates_updated_at ON erp.exchange_rates;
CREATE TRIGGER trg_exchange_rates_updated_at
  BEFORE UPDATE ON erp.exchange_rates
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE TABLE IF NOT EXISTS erp.quotes (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                    citext UNIQUE NOT NULL,
  customer_id             uuid REFERENCES erp.customers (id) ON DELETE SET NULL,
  customer_name           text,
  game_name               text NOT NULL,
  sets                    integer NOT NULL CHECK (sets > 0),
  currency                text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  -- 估算成本口径：人民币分（历史子合同含税成本折算/汇总）
  estimated_unit_cost_cents bigint,
  estimated_total_cost_cents bigint,
  quote_unit_price_cents  bigint,
  quote_total_cents       bigint,
  target_margin           numeric(6, 4) CHECK (target_margin IS NULL OR (target_margin >= 0 AND target_margin < 1)),
  valid_until             date,
  status                  text NOT NULL DEFAULT 'draft'
                            CHECK (status IN ('draft', 'sent', 'accepted', 'converted', 'expired')),
  components              jsonb NOT NULL DEFAULT '[]'::jsonb,
  reference               jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes                   text,
  converted_order_id      uuid REFERENCES erp.orders (id) ON DELETE SET NULL,
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quotes_created_at ON erp.quotes (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_customer ON erp.quotes (customer_id);
CREATE INDEX IF NOT EXISTS idx_quotes_status ON erp.quotes (status);

DROP TRIGGER IF EXISTS trg_quotes_updated_at ON erp.quotes;
CREATE TRIGGER trg_quotes_updated_at
  BEFORE UPDATE ON erp.quotes
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE SEQUENCE IF NOT EXISTS erp.quotes_code_seq;

CREATE OR REPLACE FUNCTION erp.quotes_default_code()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    NEW.code := format('QT-%s-%s', to_char(now(), 'YYYY'),
      lpad(nextval('erp.quotes_code_seq')::text, 4, '0'));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_quotes_default_code ON erp.quotes;
CREATE TRIGGER trg_quotes_default_code
  BEFORE INSERT ON erp.quotes
  FOR EACH ROW EXECUTE FUNCTION erp.quotes_default_code();

CREATE TABLE IF NOT EXISTS erp.order_manual_costs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  category     text NOT NULL DEFAULT '其他',
  label        text NOT NULL,
  amount_cents bigint NOT NULL,
  currency     text NOT NULL DEFAULT 'CNY' CHECK (length(currency) = 3),
  note         text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_manual_costs_order
  ON erp.order_manual_costs (order_id);

DROP TRIGGER IF EXISTS trg_order_manual_costs_updated_at ON erp.order_manual_costs;
CREATE TRIGGER trg_order_manual_costs_updated_at
  BEFORE UPDATE ON erp.order_manual_costs
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();
