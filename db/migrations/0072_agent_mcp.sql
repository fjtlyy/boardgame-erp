-- =============================================================================
--  0072 · 智能体 MCP 接入入口
--  - agent_tokens：每个智能体（Muse / Grok / 员工智能体）专属令牌，
--    只存 SHA-256 哈希，明文只在生成时显示一次；权限三档 read/create/modify，
--    绑定归属员工账号，员工停用或令牌停用/过期即失效。
--  - agent_confirmations：智能体创建/修改先生成待确认单，人在 ERP 点确认才执行；
--    智能体凭确认单号查状态。幂等键防重复提交。
--  - entity_audit 增 'agent_token' 实体：令牌生成/停用/轮换与每次智能体调用入操作日志。
--  幂等：IF NOT EXISTS / CHECK 重建，可重跑。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.agent_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  owner_user_id uuid NOT NULL REFERENCES erp.users(id),
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  scopes text[] NOT NULL DEFAULT ARRAY['read']::text[],
  expires_at timestamptz,
  disabled_at timestamptz,
  last_used_at timestamptz,
  created_by uuid REFERENCES erp.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_tokens_scopes_check
    CHECK (scopes <@ ARRAY['read','create','modify']::text[] AND array_length(scopes, 1) >= 1)
);

CREATE INDEX IF NOT EXISTS idx_agent_tokens_owner ON erp.agent_tokens (owner_user_id);

CREATE TABLE IF NOT EXISTS erp.agent_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id uuid NOT NULL REFERENCES erp.agent_tokens(id),
  owner_user_id uuid NOT NULL REFERENCES erp.users(id),
  action_id text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('create','modify')),
  summary text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','executed','failed','expired')),
  result jsonb,
  idempotency_key text,
  decided_by uuid REFERENCES erp.users(id),
  decided_at timestamptz,
  executed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_confirmations_idem
  ON erp.agent_confirmations (token_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_confirmations_status
  ON erp.agent_confirmations (status, created_at DESC);

ALTER TABLE erp.entity_audit DROP CONSTRAINT IF EXISTS entity_audit_entity_type_check;
ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
  CHECK (entity_type IN ('order','sub_contract','shipment','payment','incoming_invoice','tax_rebate','tax_rebate_settings','tax_rebate_rate','customer','supplier','product','dictionary','order_file','quote','paper_order','sample_order','user','agent_token')) NOT VALID;
