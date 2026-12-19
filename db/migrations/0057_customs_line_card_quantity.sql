-- =============================================================================
--  0057 · 出口单证明细卡牌数量
--
--  背景：导出的出口 CONTRACT 没有卡牌数量。明细行新增快照两列：
--    cards_per_set  卡牌数量（张/套），本行游戏卡牌部件每套张数之和
--    card_total     卡牌总数量（张），套数×每套张数（本批实际发货张数优先）
--  无卡牌部件的行两列为 NULL，合同显示「—」。存量行保持 NULL，
--  重新生成草稿或在编辑页填写后保存即带入。幂等：ADD COLUMN IF NOT EXISTS，
--  约束先查后加，可重复执行。
-- =============================================================================

ALTER TABLE erp.customs_declaration_lines
  ADD COLUMN IF NOT EXISTS cards_per_set numeric(14, 4),
  ADD COLUMN IF NOT EXISTS card_total numeric(14, 4);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'customs_lines_card_quantity_nonneg'
      AND conrelid = 'erp.customs_declaration_lines'::regclass
  ) THEN
    ALTER TABLE erp.customs_declaration_lines
      ADD CONSTRAINT customs_lines_card_quantity_nonneg
      CHECK (
        (cards_per_set IS NULL OR cards_per_set > 0)
        AND (card_total IS NULL OR card_total >= 0)
      );
  END IF;
END $$;
