# 智能体 MCP 接入文档

让 Muse、Grok 和员工各自的智能体通过标准 MCP（Model Context Protocol）操作本 ERP。
每个智能体一个专属令牌，权限三档：**只读 / 创建 / 修改**。删除、账号管理、金额财务
（应收应付、退税、报价利润、发票、收付款）**不开放给智能体**，工具目录里根本没有。

## 1. 接入地址

把下面占位符换成 ERP 的实际地址：

- MCP 地址：`http://<ERP地址>:3000/api/mcp`
  - 局域网：`http://192.168.50.50:3000/api/mcp`（示例，以实际主机 IP 为准）
  - Tailscale：`http://<主机 Tailscale 名或 IP>:3000/api/mcp`
  - 公网/HTTPS：经反向代理时用 `https://<域名>/api/mcp`，令牌走公网必须用 HTTPS
- REST 备选通道：`http://<ERP地址>:3000/api/agent`（同一令牌、同一权限、同一确认流程）

传输方式为 Streamable HTTP（JSON-RPC 2.0，无状态），不需要长连接会话。

## 2. 获取令牌

1. 管理员登录 ERP，侧边栏点「智能体接入」。
2. 填智能体名称（如 `Muse-老板`、`Grok-小王`）、选归属员工账号、勾选权限三档、
   可选过期时间，点「生成令牌」。
3. 令牌明文**只显示一次**（形如 `erp_agent_xxxxxxxx`），当场复制交给对应智能体保管；
   系统里只存哈希，丢了只能轮换重发。
4. 一个智能体一个令牌，不要共用；员工离职停用其账号，名下令牌自动失效；
   也可在本页单独停用/轮换某个令牌，立即生效。

权限建议：员工智能体默认只读 + 创建；老板自己的智能体可三档全开。

## 3. 客户端配置示例

### 3.1 Muse（Muse / Muse 桌面端 MCP 配置）

```json
{
  "mcpServers": {
    "boardgame-erp": {
      "type": "http",
      "url": "http://<ERP地址>:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer erp_agent_把令牌粘贴到这里"
      }
    }
  }
}
```

### 3.2 Grok / 通用 MCP 客户端

支持远程 MCP（Streamable HTTP）的客户端填法相同：服务器地址填
`http://<ERP地址>:3000/api/mcp`，认证方式选 Bearer Token，值填令牌。
若客户端只支持本地 stdio 型 MCP，可用桥接工具转发（例如 `mcp-remote`）：

```json
{
  "mcpServers": {
    "boardgame-erp": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote",
        "http://<ERP地址>:3000/api/mcp",
        "--header", "Authorization: Bearer erp_agent_把令牌粘贴到这里"
      ]
    }
  }
}
```

> Grok 客户端实际联调尚未完成：协议为标准 MCP over HTTP，配置按其远程 MCP
> 入口填写即可；如 Grok 端只认 OAuth，请改用下面的 REST 通道或桥接方式。

### 3.3 REST 通道（脚本/自建智能体）

```bash
# 列出该令牌可用的工具
curl http://<ERP地址>:3000/api/agent -H "Authorization: Bearer erp_agent_xxx"

# 调用只读工具查订单
curl -X POST http://<ERP地址>:3000/api/agent \
  -H "Authorization: Bearer erp_agent_xxx" \
  -H "Content-Type: application/json" \
  -d '{"tool":"erp_order_query","arguments":{"keyword":"示例客户"}}'
```

## 4. 工具清单与参数

工具由 ERP 的 AI 动作注册表生成，按令牌权限过滤：没勾的档位工具不出现、也调不动。
工具名形如 `erp_<动作>`，例如：

| 工具 | 档位 | 说明 |
|---|---|---|
| `erp_order_query` | 只读 | 查订单（keyword 关键词，limit 条数） |
| `erp_order_detail` | 只读 | 订单全貌（orderCode 订单号；含拆单/发货，不含金额） |
| `erp_customer_query` / `erp_supplier_query` | 只读 | 查客户/供应商 |
| `erp_delivery_query` | 只读 | 交期汇总（按预计出货日排序） |
| `erp_paper_order_query` / `erp_shipment_query` | 只读 | 查订纸工单/发货批次 |
| `erp_die_query` / `erp_file_query` | 只读 | 查刀模/订单文件 |
| `erp_customer_create` / `erp_supplier_create` | 创建 | 新建客户/供应商（走待确认单） |
| `erp_order_update` | 修改 | 改订单交期/标题/备注/PO（走待确认单） |
| `erp_order_advance_status` | 修改 | 推进订单状态（走待确认单） |
| `erp_confirmation_status` | 只读 | 凭确认单号查待确认单状态 |

完整清单以连接后 `tools/list` 返回为准（随注册表增减、按令牌权限过滤）。
部分只读工具（如字典、商品库）已登记但结构化直查尚未接通，调用会明确返回说明，
不会假装有数据；部分创建/修改动作同理，确认后执行会明确报「尚未接通」且不改数据。

通用参数：

- `instruction`：自然语言说明，出现在待确认清单里给人看；
- `keyword` / `orderCode` / `limit`：查询用；
- `params`：结构化参数（创建/修改用），如新建客户
  `{"code":"CUST-001","name":"示例客户","contactPerson":"张三","country":"德国"}`，
  改订单 `{"orderId":"<订单UUID>","expectedShipDate":"2026-12-31"}`；
- `idempotencyKey`：幂等键，同一令牌重复提交同一键只生成一张确认单；
- `confirmationId`：查确认单状态用。

## 5. 确认流程（创建/修改）

1. 智能体调用创建/修改工具 → 系统生成**待确认单**，返回确认单号，此时**尚未执行**。
2. 人在 ERP「智能体接入」页看清单（哪个智能体、替谁、要做什么、参数），
   点「确认执行」才真正写入；点「拒绝」则不执行。
3. 智能体用 `erp_confirmation_status` 查结果：`pending` 待确认 /
   `executed` 已执行 / `rejected` 已拒绝 / `failed` 执行失败（附原因）/ `expired` 已过期（7 天）。
4. 执行以确认人的账号身份写入，业务审计与智能体调用日志双记录。

## 6. 错误码

| 场景 | 返回 |
|---|---|
| 无令牌/令牌无效/停用/过期/归属账号停用 | HTTP 401，JSON-RPC error -32001，附中文原因 |
| 令牌没勾对应权限档 | 工具结果 `isError`，`[SCOPE_DENIED] 该令牌没有「创建」权限…` |
| 未知工具 | `[UNKNOWN_TOOL]` |
| 确认单不存在或不属于该令牌 | `[NOT_FOUND]` |
| 执行异常 | `[EXECUTION_ERROR]` 附原因 |

## 7. 安全与限流注意

- 令牌等同该员工的操作权限，保管好；泄露立即在「智能体接入」页停用或轮换。
- 局域网 HTTP 只适合内网/Tailscale；跨公网必须走 HTTPS 反向代理，不要把 3000 端口直接暴露公网。
- 建议在网关层对 `/api/mcp`、`/api/agent` 做限流（如 nginx `limit_req`），
  系统内每次调用都记操作日志，异常调用可在「操作日志」按实体「智能体接入」筛查。
- 只读结果不含金额、成本、利润字段；客户/供应商电话邮箱等联系方式默认不返回。
