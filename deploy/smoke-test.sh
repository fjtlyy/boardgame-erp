#!/usr/bin/env bash
# smoke-test.sh — 从任意 LAN 主机验证一个已部署的 ERP 实例。
#   ./deploy/smoke-test.sh [HOST[:PORT]]
# 默认 127.0.0.1:3000（即在 APP_HOST 上本机回环）。

set -euo pipefail

TARGET="${1:-127.0.0.1:3000}"
URL="http://$TARGET"

pass() { printf '  PASS  %s\n' "$*"; }
fail() { printf '  FAIL  %s\n' "$*" >&2; exit 1; }

echo "Smoke test against $URL"

# 1. /api/health
body=$(curl -fsS --max-time 5 "$URL/api/health")
echo "$body" | grep -q '"db":"up"' && pass "/api/health 200, db up" || fail "/api/health: $body"

# 2. /orders 未登录应 302 → /login
loc=$(curl -sI --max-time 5 "$URL/orders" | awk -F': ' 'tolower($1)=="location"{print $2}' | tr -d '\r')
case "$loc" in
  */login*) pass "/orders 未登录 302 -> $loc" ;;
  *)        fail "/orders 重定向不是 /login（实际：'${loc:-<empty>}'）" ;;
esac

# 3. 受保护 API 未登录应 401（不是 200，也不是 500）
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
  "$URL/api/sub-contracts/00000000-0000-0000-0000-000000000000/export?format=docx")
[[ "$code" == "401" ]] && pass "/api/sub-contracts/.../export -> 401" || fail "期望 401，实际 $code"

# 4. 安全响应头
hdrs=$(curl -sI --max-time 5 "$URL/login")
echo "$hdrs" | grep -qi '^x-frame-options: *DENY'                       && pass "X-Frame-Options: DENY"            || fail "X-Frame-Options 缺失"
echo "$hdrs" | grep -qi '^x-content-type-options: *nosniff'             && pass "X-Content-Type-Options: nosniff"  || fail "X-Content-Type-Options 缺失"
echo "$hdrs" | grep -qi '^referrer-policy:'                             && pass "Referrer-Policy"                  || fail "Referrer-Policy 缺失"
echo "$hdrs" | grep -qi '^permissions-policy:'                          && pass "Permissions-Policy"               || fail "Permissions-Policy 缺失"

echo
echo "All checks passed."
