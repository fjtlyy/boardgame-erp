# 结构一致性（DB 审计第 5 批，迁移 0051）

## 复合 FK：冗余 order_id 不再能串单

子表同时存父 id 与 `order_id` 时，复合 FK 保证父行确实属于该订单：

- `sub_contract_items(sub_contract_id, order_id) → sub_contracts`
- `shipment_items(shipment_id, order_id) → shipments`
- `customs_declarations(shipment_id, order_id) → shipments`
- `incoming_invoices(shipment_id, order_id) → shipments`（删批次只置空 shipment_id）
- `tax_rebate_records` 三组：对报关单（订单/批次）、对发货批次（订单）
- `order_files(source_file_id, source_order_id) → order_files`（删源文件只置空引用）

核销往来单位（收款客户/付款供应商）与报关附件归属用触发器校验，
因为目标表无冗余 order_id 可做复合 FK。

## 存量脏数据策略：NOT VALID

复合 FK 与新增 CHECK 全部以 `NOT VALID` 落地后尝试 `VALIDATE`：

- 存量干净 → 约束完全验证；
- 存量有违规行 → 迁移不中断，日志 NOTICE 点名约束，约束保持
  NOT VALID：**新写入与被更新的行立即受约束**，只有存量违规行本身
  暂时豁免。注意 PostgreSQL 行为：违规行在清理前，任何 UPDATE
  （哪怕改无关字段）都会复核 CHECK 并被拦——先清理再编辑。
- 清理后重跑迁移 0051 即可补验证（幂等）。

部署后跑数据质量脚本看清单：

```bash
pnpm exec tsx scripts/check-product-data-quality.ts
```

结构一致性各计数应为 0，未验证约束应为 0 个。

## 触发器补盲区

- 超分配/超发货累计**排除已取消**子合同/发货批次；写入时锁订单行
  串行化同订单并发；已取消父单禁止再写明细。
- 取消的父单恢复时复核全部明细累计，超量拒绝恢复。
- 订单 BOM 改小/删配件时复核：总量低于已分配/已发货、或删除已有
  分配/发货的配件，一律拦截并给中文原因。
- 订单终态（归档/关闭/取消）DB 层不可变更，防直写绕过状态机；
  正常流转仍由应用层跳转表与发货自动推进负责。
- 核销往来单位、报关附件归属触发器兜底。

## 报价转单走正常建单

`convertQuoteToOrder` 改走建单核心 `insertOrderInTx`
（`src/server/order-create-core.ts`，与手工建单共用）：组件 schema、
组内一致性、kindCode 盖章、计划供应商校验、商品库学习、审计同口径。
报价未录配件时合成「待补规格」占位配件（草稿订单里补），占位不进
商品库/字典学习。已过期报价拒绝转单。

## 汇率快照

`payments` / `tax_rebate_records` / `quotes` 增加
`exchange_rate_date` + `exchange_rate_source`
（`maintained` 汇率表 / `manual` 手动填写 / `cny` 人民币固定 1；
quotes 另加 `rate_to_cny`）。

- 收付款按**收付日期**、退税按**出口日期**取 `rate_date <= 业务日期`
  的最近汇率，补录历史单据不再冻结今天的汇率；业务日期前无汇率时
  留空折算，不静默拿未来汇率。
- 编辑时汇率/币种/业务日期未变，保留旧快照日期与来源；改动标
  `manual`。
- 存量 CNY 行回填确定性快照；非 CNY 历史行来源不可知，留 NULL
  表示历史未知，不按值反查伪造。

## 错误提示

已知约束/触发器错误映射为中文业务提示
（`src/lib/db-error-messages.ts`），未知 DB 错误仍脱敏为
「操作失败 + requestId」，不泄漏表名与堆栈。
