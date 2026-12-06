import 'server-only'

import { Pool, types, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'

import { env } from './env'
import { logger } from './logger'

// pg 默认把 date / timestamp / timestamptz 解析为 JS Date 对象，
// 但我们要把行直接交给 RSC，Date 在 JSX 里不能直接渲染。
// → 强制返回原始字符串（ISO 格式），由业务层决定如何展示。
//   1082 = date, 1114 = timestamp without tz, 1184 = timestamptz
types.setTypeParser(1082, (v: string) => v)
types.setTypeParser(1114, (v: string) => v)
types.setTypeParser(1184, (v: string) => v)

declare global {
  var __pgPool__: Pool | undefined
}

// 惰性创建 pool：模块顶层 new Pool({ connectionString: env.DATABASE_URL })
// 会在 import 时触发 env 校验，build 阶段（"Collecting page data"）import
// 路由就会因机密缺失而炸。改成首次 query/withTransaction 才创建。
let cached: Pool | undefined
function getPool(): Pool {
  if (global.__pgPool__) return global.__pgPool__
  if (cached) return cached
  const p = new Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  p.on('error', (err) => {
    logger.error({ err }, 'pg-pool idle client error')
  })
  cached = p
  if (process.env.NODE_ENV !== 'production') {
    global.__pgPool__ = p
  }
  return p
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params as never)
}

/**
 * Run a function within a single transaction.
 * Automatically COMMITs on success, ROLLBACKs on throw.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}
