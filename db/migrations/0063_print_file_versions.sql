-- 0063 印刷稿版本状态/客户确认/差异摘要/磁盘存储/子订单锁定
ALTER TABLE erp.order_files
  ADD COLUMN IF NOT EXISTS version_status text NOT NULL DEFAULT 'confirmed',
  ADD COLUMN IF NOT EXISTS change_note text,
  ADD COLUMN IF NOT EXISTS confirmed_by text,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirm_evidence_file_id uuid REFERENCES erp.order_files(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS external_source_url text,
  ADD COLUMN IF NOT EXISTS external_source_sha256 text,
  ADD COLUMN IF NOT EXISTS storage_kind text NOT NULL DEFAULT 'bytea',
  ADD COLUMN IF NOT EXISTS storage_path text,
  ADD COLUMN IF NOT EXISTS diff_summary jsonb,
  ADD COLUMN IF NOT EXISTS ai_change_summary text,
  ADD COLUMN IF NOT EXISTS diff_checked_by uuid,
  ADD COLUMN IF NOT EXISTS diff_checked_at timestamptz;
DO $$ BEGIN
  ALTER TABLE erp.order_files ADD CONSTRAINT order_files_version_status_check
    CHECK (version_status IN ('draft','confirmed','void'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE erp.order_files ADD CONSTRAINT order_files_storage_kind_check
    CHECK (storage_kind IN ('bytea','disk','external'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE erp.order_files DROP CONSTRAINT IF EXISTS order_files_content_or_reference_check;
DO $$ BEGIN
  ALTER TABLE erp.order_files ADD CONSTRAINT order_files_content_or_reference_check CHECK (
    (storage_kind='bytea' AND content IS NOT NULL AND source_file_id IS NULL)
    OR (storage_kind='disk' AND storage_path IS NOT NULL AND source_file_id IS NULL)
    OR (storage_kind='external' AND external_source_url IS NOT NULL)
    OR (content IS NULL AND storage_path IS NULL AND source_file_id IS NOT NULL)
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- 审计动作扩展
ALTER TABLE erp.order_file_audit DROP CONSTRAINT IF EXISTS order_file_audit_action_check;
DO $$ BEGIN
  ALTER TABLE erp.order_file_audit ADD CONSTRAINT order_file_audit_action_check
    CHECK (action IN ('upload','carry_reference','delete','restore','rollback','rename','assign','confirm_version','void_version','diff_checked','lock_subcontract'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS erp.subcontract_artwork_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sub_contract_id uuid NOT NULL REFERENCES erp.sub_contracts(id) ON DELETE CASCADE,
  order_file_id uuid NOT NULL REFERENCES erp.order_files(id) ON DELETE RESTRICT,
  version_group_id uuid NOT NULL,
  locked_version integer NOT NULL,
  locked_sha256 text NOT NULL,
  locked_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sub_contract_id, version_group_id)
);
CREATE INDEX IF NOT EXISTS idx_sub_artwork_locks_file ON erp.subcontract_artwork_locks(order_file_id);
