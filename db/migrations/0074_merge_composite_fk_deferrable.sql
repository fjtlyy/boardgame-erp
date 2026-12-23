-- =============================================================================
--  0074 · 订单合并修复：复合一致性 FK 改为可延迟校验
--
--  背景（2026-12-23 实测）：合并两单时先把子订单 order_id 改到保留单，
--  明细行还指着后单，立即违反 0051 的复合 FK fk_sci_sub_contract_order
--  （无 ON UPDATE CASCADE、不可延迟），整批回滚、合并无法完成。反过来
--  先改明细同样违反——父子两表 order_id 必须同事务内一起换，中间态
--  必然不一致，只有提交时校验最终态才成立。
--
--  修法：0051/0054 的 9 个复合 FK 全部重建为
--  DEFERRABLE INITIALLY DEFERRED，ON DELETE 动作与原定义完全一致。
--  不选 ON UPDATE CASCADE：级联更新会触发 sub_contract_items 的分配
--  上限触发器，此时明细 component_id 还是后单旧 id、保留单 BOM 里
--  查不到（同游戏套数相加时部件 id 已映射），会误报「配件不在 BOM」
--  挡下合并；且文稿来源指针、进项发票批次链接等同类迁移靠级联也
--  覆盖不全。延迟校验只放宽事务内中间态，提交时最终态仍严格受约束，
--  存量数据与既有语义不变。
--
--  幂等：已是可延迟的约束跳过重建；重建以 NOT VALID 落地 + 尝试
--  VALIDATE，存量不一致只 NOTICE 不中断部署（与 0051 策略一致），
--  清理存量后重跑本迁移即可补验证。
-- =============================================================================

DO $$
DECLARE
  c record;
  v_deferrable boolean;
  v_deferred boolean;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('sub_contract_items', 'fk_sci_sub_contract_order',
       'FOREIGN KEY (sub_contract_id, order_id) REFERENCES erp.sub_contracts (id, order_id) ON DELETE CASCADE'),
      ('shipment_items', 'fk_shi_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE CASCADE'),
      ('customs_declarations', 'fk_cd_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE CASCADE'),
      ('incoming_invoices', 'fk_ii_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE SET NULL (shipment_id)'),
      ('tax_rebate_records', 'fk_trr_declaration_order',
       'FOREIGN KEY (customs_declaration_id, order_id) REFERENCES erp.customs_declarations (id, order_id)'),
      ('tax_rebate_records', 'fk_trr_declaration_shipment',
       'FOREIGN KEY (customs_declaration_id, shipment_id) REFERENCES erp.customs_declarations (id, shipment_id)'),
      ('tax_rebate_records', 'fk_trr_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id)'),
      ('order_files', 'fk_of_source_file_order',
       'FOREIGN KEY (source_file_id, source_order_id) REFERENCES erp.order_files (id, order_id) ON DELETE SET NULL (source_file_id)'),
      ('order_components', 'fk_oc_line_order',
       'FOREIGN KEY (order_line_id, order_id) REFERENCES erp.order_lines (id, order_id) ON DELETE CASCADE')
    ) AS t(tbl, conname, def)
  LOOP
    SELECT condeferrable, condeferred
      INTO v_deferrable, v_deferred
      FROM pg_constraint
     WHERE conname = c.conname AND conrelid = ('erp.' || c.tbl)::regclass;
    IF NOT FOUND THEN
      EXECUTE format(
        'ALTER TABLE erp.%I ADD CONSTRAINT %I %s DEFERRABLE INITIALLY DEFERRED NOT VALID',
        c.tbl, c.conname, c.def);
    ELSIF NOT (v_deferrable AND v_deferred) THEN
      EXECUTE format('ALTER TABLE erp.%I DROP CONSTRAINT %I', c.tbl, c.conname);
      EXECUTE format(
        'ALTER TABLE erp.%I ADD CONSTRAINT %I %s DEFERRABLE INITIALLY DEFERRED NOT VALID',
        c.tbl, c.conname, c.def);
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE erp.%I VALIDATE CONSTRAINT %I', c.tbl, c.conname);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE '约束 % 存在存量不一致行，保持 NOT VALID（新写入已受约束）；清理后重跑 0074 补验证。详情：%',
        c.conname, SQLERRM;
    END;
  END LOOP;
END $$;
