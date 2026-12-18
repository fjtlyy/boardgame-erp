/**
 * 迁移计划校验（纯函数，scripts/migrate.ts 与测试共用）。
 *
 * 护栏：
 * - 已应用但文件缺失（被删/改名）：报错，不静默当作没发生过。
 *   例外：held 批次的迁移若曾在某库应用、当前代码没有该文件，
 *   需显式 MIGRATE_ALLOW_MISSING=1 才放行。
 * - checksum 不一致：报错（迁移不可变）。
 * - 乱序插入（pending 版本小于已应用最大版本）：报错，
 *   需显式 MIGRATE_ALLOW_OUT_OF_ORDER=1 才补跑，避免静默改变历史顺序。
 */

export interface MigrationFile {
  version: string
  checksum: string
}

export interface MigrationPlan {
  pending: string[]
  errors: string[]
  warnings: string[]
}

export function planMigrations(
  files: MigrationFile[],
  applied: Map<string, string>,
  opts: { allowMissing?: boolean; allowOutOfOrder?: boolean } = {},
): MigrationPlan {
  const errors: string[] = []
  const warnings: string[] = []
  const pending: string[] = []
  const fileVersions = new Set(files.map((f) => f.version))

  const missing = [...applied.keys()].filter((v) => !fileVersions.has(v)).sort()
  if (missing.length) {
    const msg =
      `已应用迁移的文件缺失：${missing.join(', ')}。` +
      '迁移文件被删除或改名会让新库与现库结构分叉；请恢复文件，' +
      '或确认无误后设 MIGRATE_ALLOW_MISSING=1 放行'
    if (opts.allowMissing) warnings.push(msg)
    else errors.push(msg)
  }

  const appliedVersions = [...applied.keys()].sort()
  const maxApplied = appliedVersions[appliedVersions.length - 1]

  for (const f of files) {
    const prev = applied.get(f.version)
    if (prev === undefined) {
      if (maxApplied && f.version < maxApplied) {
        const msg =
          `迁移 ${f.version} 是乱序插入（已应用到 ${maxApplied}）。` +
          '补跑会改变迁移历史顺序；确认该迁移可安全后补后设 MIGRATE_ALLOW_OUT_OF_ORDER=1'
        if (opts.allowOutOfOrder) {
          warnings.push(msg)
          pending.push(f.version)
        } else {
          errors.push(msg)
        }
      } else {
        pending.push(f.version)
      }
    } else if (prev !== f.checksum) {
      errors.push(
        `Migration ${f.version} checksum mismatch (db=${prev}, file=${f.checksum}). ` +
          'Migrations are immutable once applied; create a new file instead.',
      )
    }
  }

  return { pending, errors, warnings }
}

/** 从 DATABASE_URL 提取可打印的目标标识（host:port/dbname，绝不含密码） */
export function describeDbTarget(url: string): string {
  try {
    const u = new URL(url)
    const db = u.pathname.replace(/^\//, '') || '(默认库)'
    return `${u.hostname}:${u.port || '5432'}/${db}`
  } catch {
    return '(无法解析的 DATABASE_URL)'
  }
}
