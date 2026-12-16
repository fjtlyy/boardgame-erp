-- =============================================================================
--  0037 · 发票图片 AI 提取附件
--
--  背景：进项发票支持 JPG/PNG/WebP 图片经视觉模型提取，原图作为附件
--  与电子发票 PDF 同存 source_pdf（bytea），需记录附件 MIME 以便预览
--  按图片/PDF 正确返回；source_kind 增加 image_ai 区分来源。
--  附件哈希索引支撑「同一图片重复上传」查重（发票号码之外第二道）。
--
--  与 0034（邮箱抓取，未推送时本批可先推）的关系：source_kind /
--  parse_warnings 两列在此 IF NOT EXISTS 兜底创建，0034 后跑时其
--  ADD COLUMN IF NOT EXISTS 自动跳过、约束已含 mail 不受影响；
--  0034 先跑时本迁移只扩约束取值。迁移运行器按文件名记录，缺号无碍。
--  幂等：可重复执行。
-- =============================================================================

ALTER TABLE erp.incoming_invoices
  ADD COLUMN IF NOT EXISTS source_mime_type text,
  ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS parse_warnings text;

-- 存量附件均为电子发票 PDF，回填 MIME
UPDATE erp.incoming_invoices
SET source_mime_type = 'application/pdf'
WHERE source_pdf IS NOT NULL AND source_mime_type IS NULL;

-- source_kind 取值扩到 image_ai（先删旧约束再加，幂等）
ALTER TABLE erp.incoming_invoices
  DROP CONSTRAINT IF EXISTS incoming_invoices_source_kind_check;
ALTER TABLE erp.incoming_invoices
  ADD CONSTRAINT incoming_invoices_source_kind_check
  CHECK (source_kind IN ('manual', 'mail', 'image_ai'));

CREATE INDEX IF NOT EXISTS idx_incoming_invoices_source_sha256
  ON erp.incoming_invoices (source_pdf_sha256)
  WHERE source_pdf_sha256 IS NOT NULL;

COMMENT ON COLUMN erp.incoming_invoices.source_mime_type IS
  '原附件 MIME：application/pdf 或 image/jpeg|png|webp（图片 AI 提取）';
COMMENT ON COLUMN erp.incoming_invoices.source_kind IS
  '来源：manual 手动上传 / mail 邮箱抓取 / image_ai 图片 AI 提取';
