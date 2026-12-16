-- =============================================================================
--  0032 · 订单文件管理（刀模 / 图稿 / 打样照片 / 客户确认 / 合同）
--
--  模型：
--    order_files 一行 = 一个文件版本。version_group_id 标识版本链，
--    同订单同类别同名（同商品/配件范围）新上传自动递增 version 并成为当前版，
--    旧版保留可下载、可回滚（is_current 切换），永不覆盖丢失。
--    返单带出用引用行：content 为空、source_file_id 指向来源文件，
--    不复制字节；新订单内是独立版本组，上传新版后与来源订单互不影响。
--    内容存 bytea（与进项发票原 PDF 同先例）。单文件上限 50MB 由服务端校验；
--    图稿量大后数据库备份会膨胀，届时迁对象存储只需把 content 换成对象键，
--    版本/引用/审计模型不变。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS，触发器先 DROP 再 CREATE，种子 ON CONFLICT。
-- =============================================================================

-- ─── 必备文件类别设置（单行）────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.order_file_settings (
  id                  integer PRIMARY KEY CHECK (id = 1),
  -- 已确认订单缺这些类别的当前版文件时，在订单页与首页看板提醒
  required_categories text[] NOT NULL DEFAULT ARRAY['artwork', 'die'],
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

INSERT INTO erp.order_file_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_order_file_settings_updated_at ON erp.order_file_settings;
CREATE TRIGGER trg_order_file_settings_updated_at
  BEFORE UPDATE ON erp.order_file_settings
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 订单文件（版本行）──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.order_files (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  version_group_id uuid NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  is_current       boolean NOT NULL DEFAULT true,
  category         text NOT NULL CHECK (category IN
                     ('die', 'artwork', 'sample_photo', 'customer_confirm', 'contract', 'other')),
  -- 可选关联：商品名 / BOM 配件 id（components JSONB 内的 id，无外键）与展示标签
  product_name     text,
  component_id     text,
  component_label  text,
  file_name        text NOT NULL,
  mime_type        text NOT NULL,
  size_bytes       bigint NOT NULL CHECK (size_bytes >= 0),
  sha256           text NOT NULL,
  -- 实体行存字节；引用行 content 为空、source_file_id 指向来源版本行
  content          bytea,
  source_order_id  uuid REFERENCES erp.orders (id) ON DELETE SET NULL,
  source_file_id   uuid REFERENCES erp.order_files (id) ON DELETE RESTRICT,
  note             text,
  uploaded_by      uuid,
  deleted_at       timestamptz,
  deleted_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_files_content_or_reference_check CHECK (
    (content IS NOT NULL AND source_file_id IS NULL)
    OR (content IS NULL AND source_file_id IS NOT NULL)
  ),
  CONSTRAINT order_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$')
);

-- 同一版本链内版本号唯一（软删除行不占号，恢复时服务端复核冲突）
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_files_group_version
  ON erp.order_files (version_group_id, version) WHERE deleted_at IS NULL;
-- 每个版本链至多一个当前版
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_files_group_current
  ON erp.order_files (version_group_id) WHERE is_current AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_order_files_order
  ON erp.order_files (order_id, category, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_order_current
  ON erp.order_files (order_id, category) WHERE is_current AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_sha256
  ON erp.order_files (sha256) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_source
  ON erp.order_files (source_file_id) WHERE source_file_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_name
  ON erp.order_files (lower(file_name)) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_order_files_updated_at ON erp.order_files;
CREATE TRIGGER trg_order_files_updated_at
  BEFORE UPDATE ON erp.order_files
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 文件审计 ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.order_file_audit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_file_id uuid NOT NULL REFERENCES erp.order_files (id) ON DELETE CASCADE,
  order_id      uuid NOT NULL,
  action        text NOT NULL CHECK (action IN
                  ('upload', 'carry_reference', 'delete', 'restore', 'rollback')),
  actor_id      uuid,
  summary       text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_file_audit_file
  ON erp.order_file_audit (order_file_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_file_audit_order
  ON erp.order_file_audit (order_id, created_at DESC);
