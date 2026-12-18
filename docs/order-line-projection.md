# 订单行 + 部件投影（DB 审计第 7 批，迁移 0053）

## 为什么

多游戏订单过去靠 `orders.components` JSONB 里每个配件的
`productName` / `productGroup` / `productSets` 标签分组，订单里没有
`product_id`：按游戏统计、AI 历史引用、整商品外发都只能按名字字符串
互引，改名就认不出，套数还有 MAX/第一个/MIN 三种读法。0046 已补
商品身份（`erp.products`），本批补订单侧实体投影。

## 结构

- `erp.order_lines`：一行 = 一个商品组（无分组散件自成一行）。
  `product_id` 按「客户 + 归一化商品名」匹配商品库，别名（改名/合并
  写的旧名→新名，客户维度优先）也能匹配，已合并商品指向合并目标；
  匹配不上留空不猜，数据质量脚本出清单。`product_name` 是下单快照，
  商品改名不回写。`sets` 统一口径：组内正数 `productSets` 取最大值，
  不一致标 `sets_conflict`（新数据保存时已被组内一致性校验拦截，
  冲突只来自历史存量）。`line_amount` 仅整单只有一行时等于订单
  总金额，多行订单不分摊猜价，留空并在统计里报金额覆盖行数。
- `erp.order_components`：部件投影行，`component_id` 对应 JSON item
  id，带 `kind_code`、单套用量 `per_set_quantity`、总件数
  `quantity = per_set_quantity × sets`、`values` 快照、计划供应商。
  历史重复 `component_id` 照实保留并报告，不加唯一约束卡回填。

JSONB 仍是写入事实源与下单快照，投影是可重建的派生数据。

## 同步与回填

- 迁移 0053 建表后全量回填所有历史订单（幂等，重跑即重建）。
- 订单 INSERT / UPDATE（components、customer_id、total_amount）触发器
  同事务重建该单投影；建单/编辑/报价转单/AI 建单保存路径在商品库
  学习后再显式同步一次（新商品先学习、后匹配 `product_id`）。
- 商品合并后触发器把历史订单行改指合并目标；商品改名不动
  `product_id`，天然认领。
- 手工重建/对账：

```sql
-- 单张订单
SELECT erp.rebuild_order_projection('<order-uuid>');
-- 全量
SELECT erp.rebuild_order_projection(id) FROM erp.orders;
```

- 对账核对：`pnpm exec tsx scripts/check-product-data-quality.ts`
  第 7 节报未匹配 `product_id` 清单、套数冲突组、投影与 JSON
  部件数差异、重复 `component_id`。

## 读取切换

- 订单详情 `productLines`：优先投影，缺失/未迁移降级 JSON 现算
  （`source` 字段标明）。
- AI 历史引用（商品名路径）：优先按投影 `product_id`/归一化名定向
  查单，投影未迁移回退 JSON 扫描。
- 整商品外发（页面拆单 + AI 拆单）：分组仍按 `productGroup`
  （同一商品在订单里两组不合并），身份带投影 `productId`。
- 按游戏统计 `listOrderLineStats`：按 `product_id` 聚合订单数/套数/
  有依据行金额，改名不分裂；投影未迁移回退 JSON 同口径汇总。

## 回滚

投影是派生数据：停读投影（回退上一版代码）即可，订单 JSONB 与
商品库不受影响。彻底回滚可删触发器与两张投影表、重建函数，
不需要恢复备份。部署顺序仍是备份 → 迁移 0053 → 新代码；代码先行
时同步/读取自动降级，不阻断建单。
