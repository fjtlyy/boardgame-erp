-- =============================================================================
--  Seed · 演示数据（幂等：用 ON CONFLICT 处理）
-- =============================================================================

INSERT INTO erp.customers (code, name, contact_person, country, billing_address)
VALUES
  ('CUS-001', 'Asmodee North America', 'John Carter', 'US',
    '{"line1":"1995 W County Rd B2","city":"Roseville","state":"MN","zip":"55113","country":"US"}'::jsonb),
  ('CUS-002', 'Hobby Japan', 'Kenji Sato', 'JP',
    '{"line1":"3-25-7 Yotsuya","city":"Shinjuku-ku","state":"Tokyo","zip":"160-0004","country":"JP"}'::jsonb),
  ('CUS-003', '艾兰岛桌游工作室', '陈先生', 'CN',
    '{"line1":"长宁区凯旋路 1888 号","city":"上海","province":"上海","zip":"200052","country":"CN"}'::jsonb)
ON CONFLICT (code) DO NOTHING;

INSERT INTO erp.suppliers (code, name, category, country, capabilities, rating)
VALUES
  ('SUP-PRT-01', '深圳金鼎印刷',  'printing', 'CN', ARRAY['卡牌印刷','烫金','UV','圆角'], 5),
  ('SUP-PRT-02', '东莞华彩印务',  'printing', 'CN', ARRAY['彩盒','天地盖','磁吸盒'], 4),
  ('SUP-TIN-01', '中山金属制品',  'metal',    'CN', ARRAY['铁盒','铝盒','压凹凸'], 4),
  ('SUP-PLA-01', '东莞博远塑胶',  'plastic',  'CN', ARRAY['吸塑内衬','PVC','PET'],   4),
  ('SUP-WOD-01', '义乌木艺工厂',  'wood',     'CN', ARRAY['木盒','木质棋子','激光雕刻'], 4),
  ('SUP-ASM-01', '深圳总装代工',  'assembly', 'CN', ARRAY['组装','热缩','打包'],     5)
ON CONFLICT (code) DO NOTHING;

-- 字典初始值（少量种子；其余靠用户自学习）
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
