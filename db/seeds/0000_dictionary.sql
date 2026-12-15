-- =============================================================================
--  Seed · 字典初始值（幂等：用 ON CONFLICT 处理）
--
--  纸型/工艺等通用默认值，所有环境（含生产）都写入，不受 SEED_DEMO 开关影响。
--  编号 0000 保证在演示数据（0001_demo.sql）之前执行。
--  已跑过旧版 0001_demo.sql 的库重跑无副作用（ON CONFLICT DO NOTHING）。
-- =============================================================================

INSERT INTO erp.dictionary (group_key, value, usage_count)
VALUES
  ('card.paperType',      '300g黑芯纸',  10),
  ('card.paperType',      '350g白卡',     5),
  ('card.paperType',      '270g 蓝芯',    3),
  ('card.finish',         '光膜',          8),
  ('card.finish',         '哑膜',          7),
  ('card.finish',         'UV局部',        4),
  ('card.finish',         '烫金',          2),
  ('box.outerPaper',      '157g铜版',      6),
  ('box.outerPaper',      '128g哑粉',      4),
  ('box.innerCardboard',  '1200g灰板',     8),
  ('box.innerCardboard',  '1500g灰板',     5),
  ('box.finish',          '哑膜+局部UV',   3)
ON CONFLICT (group_key, value) DO NOTHING;
