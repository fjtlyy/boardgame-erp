/**
 * SESSION_SECRET 的统一校验（middleware 与 auth 共用）。
 * 纯函数、无 server-only 依赖，middleware（edge runtime）也能 import。
 *
 * 密钥缺失或少于 32 字符时直接抛错并给出修复指引，而不是静默接受弱密钥：
 * 弱密钥意味着任何人都能离线爆破并伪造任意用户（含管理员）会话。
 * 注意：报错发生在请求时（登录 / 带 cookie 访问），服务进程本身能启动，
 * 方便运维看日志定位；修复办法是把环境变量换成 ≥32 字符的随机串后重启，
 * 代价是所有已登录会话失效、需要重新登录。
 */
export const SESSION_SECRET_MIN_LENGTH = 32

export function getSessionSecret(
  value: string | undefined = process.env.SESSION_SECRET,
): string {
  if (!value) {
    throw new Error(
      'SESSION_SECRET 未设置：请在环境变量（erp.env / .env.local）中设置至少 32 字符的随机串' +
        '（可用 `openssl rand -hex 32` 生成），然后重启服务。',
    )
  }
  if (value.length < SESSION_SECRET_MIN_LENGTH) {
    throw new Error(
      `SESSION_SECRET 太短（当前 ${value.length} 字符，至少需要 ${SESSION_SECRET_MIN_LENGTH} 字符）：` +
        '请换成 `openssl rand -hex 32` 生成的随机串后重启服务；' +
        '更换后所有已登录会话失效，用户需重新登录。',
    )
  }
  return value
}

export function sessionSecretKey(
  value: string | undefined = process.env.SESSION_SECRET,
): Uint8Array {
  return new TextEncoder().encode(getSessionSecret(value))
}
