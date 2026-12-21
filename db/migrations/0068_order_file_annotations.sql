-- 0068 · 印刷稿版本批注：手动框选/点选与自动差异同一清单
-- 批注绑定文件版本+页码+相对坐标(0-1)，来源 manual/ai，状态 open/resolved；
-- 客户确认生产版时该版批注 archived_at 留档；下一版按 version_group 对照未解决项。
CREATE TABLE IF NOT EXISTS erp.order_file_annotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_file_id uuid NOT NULL REFERENCES erp.order_files(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  version_group_id uuid NOT NULL,
  version integer NOT NULL,
  page integer NOT NULL DEFAULT 1 CHECK (page >= 1),
  rect_x double precision, rect_y double precision,
  rect_w double precision, rect_h double precision,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ai')),
  diff_kind text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_by uuid REFERENCES erp.users(id),
  resolved_by uuid REFERENCES erp.users(id),
  resolved_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_file_annotations_group_idx
  ON erp.order_file_annotations (version_group_id, status, created_at);
CREATE INDEX IF NOT EXISTS order_file_annotations_file_idx
  ON erp.order_file_annotations (order_file_id, created_at);
ALTER TABLE erp.order_file_audit DROP CONSTRAINT IF EXISTS order_file_audit_action_check;
ALTER TABLE erp.order_file_audit ADD CONSTRAINT order_file_audit_action_check
  CHECK (action IN (
    'upload', 'carry_reference', 'delete', 'restore', 'rollback',
    'rename', 'assign', 'confirm_version', 'void_version',
    'diff_checked', 'lock_subcontract', 'link_shared', 'unlink_shared',
    'annotate', 'resolve_annotation', 'reopen_annotation'
  ));
