/**
 * 演示 seed（db/seeds/0001_demo.sql：假客户/假供应商）开关。
 *
 * - SEED_DEMO=1/true：显式允许（包括生产，慎用）
 * - SEED_DEMO=0/false：显式禁止
 * - 未设置：仅非生产环境允许；NODE_ENV=production 时默认跳过，
 *   避免部署脚本首次 db:seed 把演示数据写进正式库。
 * 字典初始值（0000_dictionary.sql）与管理员种子（0002_admin_user.sql）
 * 不受此开关影响，所有环境始终可跑。
 */
export function isDemoSeedAllowed(
  seedDemo: string | undefined = process.env.SEED_DEMO,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  const v = seedDemo?.trim().toLowerCase()
  if (v === '1' || v === 'true') return true
  if (v === '0' || v === 'false') return false
  return nodeEnv !== 'production'
}

/** seed 文件是否属于演示数据（按文件名约定：含 demo） */
export function isDemoSeedFile(fileName: string): boolean {
  return /demo/i.test(fileName)
}
