# 通用实体审计（entity_audit，迁移 0049）

DB 审计第 3 批。此前只有 `ai_action_logs` 覆盖 AI 确认卡路径，手工 UI
写操作无 before/after。本批统一记录业务实体变更，回答"谁改的、原来是什么"。

## 表设计

`erp.entity_audit`：

| 列 | 说明 |
|---|---|
| `entity_type` / `entity_id` / `entity_label` | 实体定位；label 为当时的人类可读名，实体硬删后仍可读，故 `entity_id` 不设 FK。单例设置（退税设置 id=1 整数）`entity_id` 为 NULL，靠 type+label 定位 |
| `action` | create / update / delete / restore / status / confirm / archive / assign / rename / rollback / convert（CHECK） |
| `actor_id` | 操作人，FK users ON DELETE SET NULL（删用户不丢审计） |
| `source` | manual 人工 / ai AI 确认卡 / import 文件导入 / system 系统自动（CHECK） |
| `order_id` / `customer_id` | 检索键：按订单查全链变更、按客户查。不设 FK（发货等硬删后仍要能按订单检索） |
| `before` / `after` | 只存变更字段的 jsonb diff；新建 before 为 NULL，删除 after 为 NULL |
| `changed_fields` | 变更字段名清单 |
| `ai_action_log_id` | source=ai 时按幂等键关联 `ai_action_logs`，FK ON DELETE SET NULL |
| `created_at` | 记录时间 |

索引：`(entity_type, entity_id, created_at DESC)`、`(order_id, created_at DESC)`、
`(actor_id, created_at DESC)`、`(created_at DESC)`。

与 `ai_action_logs` 分工：那边记 AI 原话、确认卡载荷、执行回执与幂等占坑；
这边记每个实体的字段级 diff。一次 AI 操作可能产生多条实体审计
（如发货 + 订单状态自动推进），都关联同一条 ai_action_log。

敏感与体积纪律（`src/lib/entity-audit.ts`）：

- 密码/哈希/密钥/文件字节类字段值剔除，只留字段名；
- 税号、银行账号、电话掩码保留尾 4 位；
- 大 JSON（如订单 components BOM）序列化超 8000 字符存摘要
  （截断标记 + 字节数 + 哈希 + 条目数），套数/商品名另存
  `componentsSummary` 保证可见，不把整份 BOM 复制进审计表。

写入纪律（`src/server/entity-audit.ts`）：与业务写同事务插入，
审计失败抛错回滚业务写，绝不静默吞；仅审计表未迁移时降级跳过并打
warn 日志（先 `to_regclass` 预检，避免事务内撞 42P01 毒化整个事务）。
无字段变化的 update 不写噪音行。

## 覆盖清单

| 实体 | 覆盖动作 |
|---|---|
| 订单 | 新建（含报价转单、复制订单走新建路径）、草稿全量修改（金额/币种/交期/BOM/套数摘要）、安全字段修改（标题/交期/备注/PO）、状态推进、发货自动推进/重算的状态变化 |
| 子合同 | 新建、草稿修改（供应商/金额/交期/分配明细 before/after） |
| 发货批次 | 新建、修改（物流/数量明细）、删除（管理员） |
| 收付款 | 新建、编辑（金额/核销明细）、软删除、恢复；客户/供应商账期修改记在客户/供应商实体 |
| 进项发票 | 录入（含导入/AI 提取 pending）、编辑、软删除、恢复、确认 |
| 退税 | 生成、编辑（含状态流转、专票分配）、软删除、恢复、退税设置、HS 退税率新增/修改/删除 |
| 客户 / 供应商 | 新建、修改（供应商税号掩码）、归档、恢复 |
| 商品库 | 停用/恢复（管理员）；订单保存 upsert 仅在新建商品或部件集/名称内容变化时记一条 `system` 来源（usage 累计不记，避免每次建单刷屏） |
| 字典 | 管理员新增/改名/停用/恢复（自学习 touch 不记，避免噪音） |
| 订单文件 | 软删除、恢复、版本回滚、重命名/改类别、指派部件（上传本身不记，文件版本链已有 order_file_audit） |
| 报价 | 保存、状态变更、转订单（报价 convert + 新订单 create 各一条） |

未覆盖（后续批次候选）：出口单证编辑、订纸工单、刀线项目、卡牌刀模、
汇率维护、手动成本、提醒/文件必填设置、用户账号变更。

来源区分：AI 确认卡执行段（`executeMobileAction`）包
`withAuditContext({source:'ai', aiIdempotencyKey})`；文件导入确认段包
`source:'import'`；商品库自动 upsert 显式 `source:'system'`；其余默认
`manual`。外层上下文来源优先，内层默认不覆盖。

## 权限

审计含金额等敏感 diff，**仅管理员可查**：

- 页面 `/audit`（侧栏「审计记录」仅 admin 可见）：按实体/来源/关键词
  （订单号/实体/操作人）筛选分页，显示时间/操作人/来源/实体/动作/
  变更字段及 before→after 摘要；非 admin 只看到无权提示。
- 服务端 `listEntityAudit` / `listOrderAuditHistory` 强制
  `getAdminUser` 校验，非 admin 抛错（不返回空冒充无数据）。
- AI 查询「这个订单最近谁改了什么」仅管理员，staff 问会被明确拒绝。

## 保留与清理

建议保留 **730 天**，不自动删除、不挂定时任务。清理脚本默认 dry-run
只统计：

```bash
pnpm exec tsx scripts/cleanup-entity-audit.ts                 # 只统计
pnpm exec tsx scripts/cleanup-entity-audit.ts --apply --days 730  # 真删（先备份）
```

`--apply` 必须显式给 `--days`，且下限 90 天防误删。

## 部署顺序

1. 备份（部署脚本已有迁移前备份）。
2. 拉代码后跑迁移（含 0049）再重启服务——顺序反了也不会拖垮业务
   （审计降级跳过并打 warn），但窗口期变更没有审计行。
3. 验收：管理员打开侧栏「审计记录」，改一单草稿订单金额/交期，
   页面应出现一条人工来源的订单修改，before→after 可见；
   AI 改一次订单交期应出现 AI 来源行；staff 登录看不到侧栏入口、
   直达 `/audit` 只见无权提示、问 AI 谁改了什么被拒绝。
