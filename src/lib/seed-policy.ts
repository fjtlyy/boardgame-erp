/**
 * 演示 seed（db/seeds/0001_demo.sql：假客户/假供应商）开关。
 *
 * 安全默认：只有显式 SEED_DEMO=1/true 才写入演示数据，与 NODE_ENV 无关。
 * NODE_ENV 未设置不再视为"非生产"——手工在生产机上跑 db:seed 时
 * 环境变量经常没设，旧默认会把演示数据写进正式库。
 * SEED_DEMO=0/false 或未设置：一律不写演示数据。
 * 本地开发想要演示数据：SEED_DEMO=1 pnpm db:seed。
 * 字典初始值（0000_dictionary.sql）与管理员种子（0002_admin_user.sql）
 * 不受此开关影响；管理员种子 ON CONFLICT DO NOTHING，重跑不重置密码。
 */
export function isDemoSeedAllowed(
  seedDemo: string | undefined = process.env.SEED_DEMO,
  // 保留参数兼容旧调用；新策略不再看 NODE_ENV
  _nodeEnv?: string | undefined,
): boolean {
  void _nodeEnv
  const v = seedDemo?.trim().toLowerCase()
  return v === '1' || v === 'true'
}

/** seed 文件是否属于演示数据（按文件名约定：含 demo） */
export function isDemoSeedFile(fileName: string): boolean {
  return /demo/i.test(fileName)
}

/**
 * 生产环境 seed 显式确认：NODE_ENV=production 时手工 db:seed
 * 必须 SEED_CONFIRM=1，防误连生产库误跑。部署脚本首次安装会带上。
 */
export function isSeedConfirmed(
  seedConfirm: string | undefined = process.env.SEED_CONFIRM,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (nodeEnv !== 'production') return true
  const v = seedConfirm?.trim().toLowerCase()
  return v === '1' || v === 'true'
}
