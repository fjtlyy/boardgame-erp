-- =============================================================================
--  Seed · 演示数据（幂等：用 ON CONFLICT 处理）
--
--  仅假客户/假供应商；生产环境默认跳过（见 src/lib/seed-policy.ts）。
--  字典初始值已拆到 0000_dictionary.sql，所有环境都写入。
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
