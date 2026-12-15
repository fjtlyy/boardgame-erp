/**
 * 自助注册开关：默认关闭。
 * 只有显式设置 ALLOW_PUBLIC_REGISTER=1 或 =true 时才允许注册，
 * 未设置 / =0 / 其它值一律关闭。middleware 与 registerAction 共用此判断，
 * 避免两处逻辑不一致。
 */
export function isPublicRegisterAllowed(
  value: string | undefined = process.env.ALLOW_PUBLIC_REGISTER,
): boolean {
  if (!value) return false
  const v = value.trim().toLowerCase()
  return v === '1' || v === 'true'
}
