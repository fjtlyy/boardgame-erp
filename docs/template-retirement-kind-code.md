# 商品身份收口：模板退役与部件 kind_code（DB 审计第 4 批，迁移 0050）

## 模板退役策略

- `erp.products` 是唯一商品身份与部件集来源。订单保存只写商品库与配件最近值，
  不再写 `product_templates`，消除三写漂移。
- 迁移 0050 把客户专属模板合并进商品库（同客户同归一化名缺失才补，不覆盖
  已有身份与人工维护），随后全部模板标 `retired_at` 归档只读：
  通用模板（`customer_id` 为空）标 `generic-archived` 隔离，任何读取不再
  回退通用行，消除串客户带规格；客户模板标 `superseded-by-products`。
- 兼容入口 `listProductTemplates` / `getProductTemplate` / `/api/product-templates`
  改读商品库，返回形状不变；无客户上下文时详情返回空（同名可能属于不同客户，
  不猜一家）。游戏名自动加载、语音热词、AI 模板查询同样改走商品库/历史订单。
- 数据不删。回滚 = 恢复旧代码读取模板（归档行仍在）；已合并进商品库的行
  与订单保存新写的商品身份保留，不影响业务。

## 部件 kind_code

- 受控清单与映射唯一事实源：`src/lib/component-kind.ts`（SQL 侧
  `erp.component_kind_code` 同口径）。种类：box 盒子、card 卡牌、manual 说明书、
  board 棋盘、pawn 棋子、token 标记、dice 骰子、miniature 模型、insert 内托、
  tile 板块、sticker 贴纸、bag 袋子、coin 钱币、standee 立牌、screen 屏风、
  scorepad 计分纸、custom 自定义。
- 解析顺序：已落库 kindCode → type=box/card → kindLabel/alias 精确映射 →
  包含映射（长别名优先）→ 未知保留 `custom` 并在数据质量报告列清单，不猜。
- `kindLabel` 保留用户原写法作显示名；机器判断（AI 建单补齐、历史引用、
  文件归属、部件排序、最近值键）走 kind_code。最近值键：card/box 原键，
  已知种类 `kind:<code>`（说明书/规则书/manual 并键），未知保留
  `custom:<kindLabel>`；读取兼容旧键，已选客户不再回退通用最近值。
- 迁移回填订单/商品库/归档模板部件的 `kindCode`，不改 `updated_at`。
- 新增种类：先在 `component-kind.ts` 加代码与别名并同步 SQL 映射函数，
  再在字典 `accessory.kind_label` 维护显示候选；不要在业务代码写字符串判断。

## 命名词典：改名与合并

- 疑似重复（如「80 S」与「80s」）只由 `scripts/check-product-data-quality.ts`
  列候选，绝不自动合并。
- 管理员入口（服务端，暂无页面按钮）：`renameCustomerProduct` 改名
  （撞同客户已有身份拒绝，提示走合并）、`mergeCustomerProducts` 合并
  （同客户，目标保留部件集，源停用记 `merged_into_id`）。
  两者同事务写客户维度别名（旧名→新名）与 `entity_audit`，
  历史订单商品名快照不动，AI 按旧名经别名仍可找到。

## 数据质量报告

`pnpm exec tsx scripts/check-product-data-quality.ts` 只读统计：
无 productName 配件、同名跨客户、疑似重复、未知部件种类清单、
模板归档与商品库不一致（未退役/未合并计数）。
