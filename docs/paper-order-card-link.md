# 订纸工单关联订单卡牌（迁移 0055）

## 现状盘点（改前）

- 订纸工单只有版名/纸名/尺寸/数量文本，无订单、产品、供应商、状态、金额，
  与订单卡牌靠版名猜认领；进度只能按交期判断。
- 成本计算器已有真实拼版候选与纸张/印刷/上油/分切公式，但吨价等参数
  只存在页面默认值（6100 元/吨等），没有主数据表维护。
- 订单卡牌在投影里有 product_id、套数、每套张数与规格 values。

## 新结构

`erp.paper_orders` 增：order_id/order_line_id/product_id/component_id
（BOM item 稳定 id）、supplier_id、source
（history/cost_calc/manual/legacy）、status
（draft/confirmed/ordered/cancelled/legacy）、generation_basis、
card_snapshot、candidate_options、selected_candidate_id、
spec_fingerprint、is_stale、套数/张数/纸张数量数值列、
estimated_cost_cents/paper_cost_cents（管理员可见，staff 脱敏）。
同一订单同一卡牌部件至多一张未取消工单（部分唯一索引）。

## 生成规则

- 订单创建/编辑保存同事务：每个卡牌部件（kind_code=card）一张草稿，
  多游戏逐张不合并；确认才生效，绝不静默下单。
- 历史优先：同客户 + product_id（或版名匹配）且尺寸/克重不冲突的历史
  工单带入纸张/拼版/版数/供应商，带入纸规/拼版/供应商参数后按当前套数重跑放数与成本（固定上机费、调机纸不比例缩放），标注来源；
  最多 3 条历史候选可切换。规格冲突不硬套，降级成本计算。
- 无历史：复用成本计算拼版 schemes 生成至多 5 条候选，按总成本排序；
  参数为计算器现行默认值，快照标注待确认，不冒充实价。缺尺寸/张数/
  套数时草稿待手工输入并写明缺项。
- 手工输入：工单页表单保存来源记 manual；草稿可切换候选方案。
- 订单改量/规格：未手工改的草稿自动同步；手工草稿/已确认/已下单只标
  is_stale 过期提示，不静默覆盖；过期工单确认会被拒绝。
- 历史订单：不批量乱生成。订单详情点「生成订纸工单」补生成；
  管理员可批量补生成未取消/未归档订单缺失工单（上限 200 单，
  服务端 backfillPaperOrdersForOpenOrders）。
- 存量旧工单 status/source=legacy；仅同客户版名与商品名精确归一相等
  才回填 product_id，订单关联不猜，未关联清单见数据质量脚本第 8 节。

## 状态流转

draft → confirmed → ordered；draft/confirmed 可 cancelled；
confirmed 可退回 draft。确认/下单仅管理员（涉及成本）；
已下单不可修改。全部写入 entity_audit（paper_order 实体）。

## 回滚

停用自动生成只需回滚代码（订单保存不再调用生成）；0055 新增列与索引
保留不影响旧读写，存量工单 status=legacy 与旧行为一致。

## 卡牌成本确定性修复（与本批同推）

- 印刷费保留既有分段口径：<3000 印按上机费 450 元，3000–10000 印按
  450 + (N - 3000) × 0.08 元，>=10000 印按 N × 0.09 元；通用牌背
  背面印数按各版实际正面印数之和（orderSheets）计费，避免 1出N 与
  大货拆版虚增背面印数；未勾选通用牌背时大货拆版按独立正背面算调机纸。
- 候选池取消调优纸规硬过滤与版数最少硬优先：多版均分、1出N、
  大货拆版、旋转 90° 全部枚举，统一算完整总成本排序，默认最低
  总成本；调优纸规只作同价偏好标注。支配剪枝仅在印次结构相同时
  保留最小纸面积与调优纸规，不丢最低成本。
- 1出N 利用率按实际成品面积/实际印张面积；750/1100 门幅与
  787×1092、889×1194 平张纸因超过机器门幅且无大纸裁切模型，
  从可用纸规移除并在配置中标注原因。
- 纸规统一门幅 reelWidthMm × 裁切长 cutLengthMm + 丝向字段；
  订纸数量拆成品 goodSheets、生产放数 productionWasteSheets、
  调机 debugSheets、总量 totalSheets，并存公斤、令数、整令订购量、
  拼版行列、实卡/白牌。旧 print_sheets=成品，waste_sheets=
  生产放数+调机。
- 输入服务端校验尺寸/张数/套数/费率/出血；finish/colorMode/shape
  不支持口径明确警告。历史数量文本按张/令/公斤解析，解析不了不缩放。
- 未做：纸价/机台/工序费率主数据与四层报价引擎（下一批）。
