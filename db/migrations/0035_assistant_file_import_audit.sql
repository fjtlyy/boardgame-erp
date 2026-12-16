-- =============================================================================
--  0035 · AI 助手文件导入审计
--
--  控制台 AI 助手上传文件导入（发票入队 / 客户 / 供应商 / 收付款 / 订单批量导入）
--  每次确认执行写一行：导入人、文件名、文件哈希、目标、行数与成败计数。
--  预览阶段不写审计（未落库）。与 0034 邮箱抓发票相互独立，可任意先后执行。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.assistant_file_import_audit (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id       uuid,
  file_name      text NOT NULL,
  file_sha256    text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  target         text NOT NULL CHECK (target IN
                   ('invoice', 'customer', 'supplier', 'payment', 'order')),
  row_count      integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  imported_count integer NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  skipped_count  integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  failed_count   integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  summary        text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assistant_file_import_audit_created
  ON erp.assistant_file_import_audit (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_file_import_audit_sha
  ON erp.assistant_file_import_audit (file_sha256);
