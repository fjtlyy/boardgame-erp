-- =============================================================================
--  0033 · 出口退税跟踪（代理出口模式，一批次出口单证一条跟踪记录）
--
--  模型：
--    tax_rebate_settings  单行设置：全局默认退税率、待申报逾期阈值（黄/红天数）
--    tax_rebate_rates     按 HS 编码维护的退税率（生成记录时按最长前缀匹配带入）
--    tax_rebate_records   退税跟踪记录：一份出口单证（customs_declarations）一条
--    tax_rebate_invoice_links 关联进项专票（按分配税额关联，防同一税额重复抵扣）
--    tax_rebate_audit     创建/修改/删除/恢复审计
--
--  口径（界面与导出同步标注）：
--    应退税额为「估算」= min(关联专票可抵扣税额合计,
--                          出口金额折人民币 × 退税率)，以税务机关核定为准。
--    退税到账独立列示，不自动计入订单利润/应收，避免与含税成本重复计。
--  金额一律整数分；退税率 numeric(6,4)（小数，如 0.1300 = 13%，精度 0.01%）；
--  汇率快照 numeric(14,6) 沿用 exchange_rates 精度。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE，种子 ON CONFLICT。
-- =============================================================================

-- ─── 设置（单行）──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.tax_rebate_settings (
  id                  integer PRIMARY KEY CHECK (id = 1),
  -- 全局默认退税率（HS 维护表无匹配时带入；管理员须按实际商品税率维护）
  default_rebate_rate numeric(6, 4) NOT NULL DEFAULT 0.1300
                      CHECK (default_rebate_rate >= 0 AND default_rebate_rate <= 1),
  -- 待申报逾期提醒：出口后超过 warn_days 天标黄、超过 overdue_days 天标红
  warn_days           integer NOT NULL DEFAULT 30 CHECK (warn_days BETWEEN 1 AND 365),
  overdue_days        integer NOT NULL DEFAULT 90 CHECK (overdue_days BETWEEN 2 AND 730),
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tax_rebate_settings_threshold_check CHECK (warn_days < overdue_days)
);

INSERT INTO erp.tax_rebate_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_tax_rebate_settings_updated_at ON erp.tax_rebate_settings;
CREATE TRIGGER trg_tax_rebate_settings_updated_at
  BEFORE UPDATE ON erp.tax_rebate_settings
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 按 HS 编码维护的退税率 ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.tax_rebate_rates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hs_code     text NOT NULL CHECK (hs_code ~ '^[0-9]{4,13}$'),
  product_name text,
  rebate_rate numeric(6, 4) NOT NULL CHECK (rebate_rate >= 0 AND rebate_rate <= 1),
  note        text,
  created_by  uuid,
  updated_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hs_code)
);

DROP TRIGGER IF EXISTS trg_tax_rebate_rates_updated_at ON erp.tax_rebate_rates;
CREATE TRIGGER trg_tax_rebate_rates_updated_at
  BEFORE UPDATE ON erp.tax_rebate_rates
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 退税跟踪记录 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.tax_rebate_records (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customs_declaration_id uuid NOT NULL REFERENCES erp.customs_declarations (id) ON DELETE RESTRICT,
  shipment_id           uuid NOT NULL REFERENCES erp.shipments (id) ON DELETE RESTRICT,
  order_id              uuid NOT NULL REFERENCES erp.orders (id) ON DELETE RESTRICT,

  customs_no            text,  -- 报关单号（海关编号，可后填）
  export_date           date,  -- 出口日期（生成时带单证日期/发货日，可改）
  contract_no           text,
  hs_code               text,
  export_amount_cents   bigint CHECK (export_amount_cents IS NULL OR export_amount_cents >= 0),
  currency              text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  -- 汇率快照：1 单位出口币种 = rate_to_cny 元；CNY 固定 1，缺汇率为空不强行折算
  rate_to_cny           numeric(14, 6) CHECK (rate_to_cny IS NULL OR rate_to_cny > 0),
  export_cny_cents      bigint CHECK (export_cny_cents IS NULL OR export_cny_cents >= 0),
  rebate_rate           numeric(6, 4) CHECK (rebate_rate IS NULL OR (rebate_rate >= 0 AND rebate_rate <= 1)),
  rebate_rate_source    text,  -- 税率来源标注（HS 维护表/全局默认/手动填写）
  -- 服务端保存时重算：关联专票分配税额合计 / 应退估算（口径见文件头）
  deductible_tax_cents  bigint NOT NULL DEFAULT 0,
  estimated_rebate_cents bigint CHECK (estimated_rebate_cents IS NULL OR estimated_rebate_cents >= 0),

  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'declared', 'reviewed', 'received', 'exception')),
  declared_on           date,
  reviewed_on           date,
  received_on           date,
  received_amount_cents bigint CHECK (received_amount_cents IS NULL OR received_amount_cents > 0),
  agent_fee_cents       bigint NOT NULL DEFAULT 0 CHECK (agent_fee_cents >= 0), -- 代理服务费（人民币分）
  note                  text,
  -- 预留接口：退税到账一键生成收款记录时挂 erp.payments.id（本批不自动生成，
  -- 收款记录的往来单位约束只允许挂客户，退税款来自代理/税务机关，硬挂客户会污染应收）
  payment_id            uuid REFERENCES erp.payments (id) ON DELETE SET NULL,

  created_by            uuid,
  updated_by            uuid,
  deleted_at            timestamptz,
  deleted_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  -- 状态与日期/金额勾稽（服务端校验为主，DB 约束兜底防绕过）
  CONSTRAINT tax_rebate_status_fields_check CHECK (
    (status = 'pending'   AND declared_on IS NULL AND reviewed_on IS NULL
       AND received_on IS NULL AND received_amount_cents IS NULL)
    OR (status = 'declared' AND declared_on IS NOT NULL AND reviewed_on IS NULL
       AND received_on IS NULL AND received_amount_cents IS NULL)
    OR (status = 'reviewed' AND declared_on IS NOT NULL AND reviewed_on IS NOT NULL
       AND received_on IS NULL AND received_amount_cents IS NULL)
    OR (status = 'received' AND declared_on IS NOT NULL AND reviewed_on IS NOT NULL
       AND received_on IS NOT NULL AND received_amount_cents IS NOT NULL)
    OR (status = 'exception' AND note IS NOT NULL AND btrim(note) <> ''
       AND (received_on IS NULL) = (received_amount_cents IS NULL))
  ),
  CONSTRAINT tax_rebate_date_order_check CHECK (
    (export_date IS NULL OR declared_on IS NULL OR declared_on >= export_date)
    AND (declared_on IS NULL OR reviewed_on IS NULL OR reviewed_on >= declared_on)
    AND (reviewed_on IS NULL OR received_on IS NULL OR received_on >= reviewed_on)
    AND (declared_on IS NULL OR received_on IS NULL OR received_on >= declared_on)
  )
);

-- 一份出口单证至多一条未删除的退税记录
CREATE UNIQUE INDEX IF NOT EXISTS uq_tax_rebate_records_declaration
  ON erp.tax_rebate_records (customs_declaration_id) WHERE deleted_at IS NULL;
-- 报关单号填写后不重复（软删除行不占号）
CREATE UNIQUE INDEX IF NOT EXISTS uq_tax_rebate_records_customs_no
  ON erp.tax_rebate_records (customs_no)
  WHERE deleted_at IS NULL AND customs_no IS NOT NULL AND btrim(customs_no) <> '';
CREATE INDEX IF NOT EXISTS idx_tax_rebate_records_status_export
  ON erp.tax_rebate_records (status, export_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tax_rebate_records_order
  ON erp.tax_rebate_records (order_id) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_tax_rebate_records_updated_at ON erp.tax_rebate_records;
CREATE TRIGGER trg_tax_rebate_records_updated_at
  BEFORE UPDATE ON erp.tax_rebate_records
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 关联进项专票（按分配税额）────────────────────────────────────────────────
-- 一张专票可拆分关联多个批次，但各记录分配税额绝对值合计不得超过发票税额
-- （服务端校验）；红字专票分配额为负，冲减可抵扣税额。
CREATE TABLE IF NOT EXISTS erp.tax_rebate_invoice_links (
  record_id            uuid NOT NULL REFERENCES erp.tax_rebate_records (id) ON DELETE CASCADE,
  incoming_invoice_id  uuid NOT NULL REFERENCES erp.incoming_invoices (id) ON DELETE RESTRICT,
  allocated_tax_cents  bigint NOT NULL CHECK (allocated_tax_cents <> 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, incoming_invoice_id)
);

CREATE INDEX IF NOT EXISTS idx_tax_rebate_invoice_links_invoice
  ON erp.tax_rebate_invoice_links (incoming_invoice_id);

-- ─── 审计 ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.tax_rebate_audit (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id  uuid NOT NULL REFERENCES erp.tax_rebate_records (id) ON DELETE CASCADE,
  action     text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'payment_link')),
  actor_id   uuid,
  summary    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tax_rebate_audit_record
  ON erp.tax_rebate_audit (record_id, created_at DESC);
