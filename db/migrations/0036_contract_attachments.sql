-- =============================================================================
--  0036 · 合同附件页（图片附加到 CONTRACT 末尾）
--
--  一套出口单证（customs_declarations）可保存一组附件图片选择：
--  引用订单文件（order_files）的具体版本行，保存排序与标题；
--  重新生成单证数据不清除选择，打印合同时附件页逐页跟在合同之后。
--  file_version 为保存时版本快照，文件更新新版后界面提示引用的是旧版，
--  不自动换版（合同已发出的版本应可追溯）。
--  幂等：CREATE TABLE / INDEX IF NOT EXISTS。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.customs_declaration_attachments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  declaration_id uuid NOT NULL REFERENCES erp.customs_declarations (id) ON DELETE CASCADE,
  order_file_id  uuid NOT NULL REFERENCES erp.order_files (id) ON DELETE RESTRICT,
  sort_order     integer NOT NULL CHECK (sort_order >= 0),
  title          text NOT NULL DEFAULT '',
  file_version   integer NOT NULL CHECK (file_version >= 1),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_customs_attachments_decl_file UNIQUE (declaration_id, order_file_id)
);

CREATE INDEX IF NOT EXISTS idx_customs_attachments_decl
  ON erp.customs_declaration_attachments (declaration_id, sort_order);

DROP TRIGGER IF EXISTS trg_customs_attachments_updated_at
  ON erp.customs_declaration_attachments;
CREATE TRIGGER trg_customs_attachments_updated_at
  BEFORE UPDATE ON erp.customs_declaration_attachments
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();
