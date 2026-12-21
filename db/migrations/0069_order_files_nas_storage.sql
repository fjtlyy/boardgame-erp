-- 大文件自动入 NAS：storage_kind 增加 nas，实体在 NAS 规划目录，DB 只登记相对路径+哈希
ALTER TABLE erp.order_files DROP CONSTRAINT IF EXISTS order_files_storage_kind_check;
ALTER TABLE erp.order_files ADD CONSTRAINT order_files_storage_kind_check
  CHECK (storage_kind IN ('bytea','disk','nas','external'));
ALTER TABLE erp.order_files DROP CONSTRAINT IF EXISTS order_files_content_or_reference_check;
ALTER TABLE erp.order_files ADD CONSTRAINT order_files_content_or_reference_check CHECK (
  (storage_kind='bytea' AND content IS NOT NULL AND source_file_id IS NULL)
  OR (storage_kind IN ('disk','nas') AND storage_path IS NOT NULL AND source_file_id IS NULL)
  OR (storage_kind='external' AND external_source_url IS NOT NULL)
  OR (content IS NULL AND storage_path IS NULL AND source_file_id IS NOT NULL)
);
