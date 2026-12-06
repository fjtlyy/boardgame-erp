import { NextResponse } from 'next/server'

import { query } from '@/lib/db'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

/**
 * 反向代理 / systemd 探活用的轻量端点：
 * - 200 表示进程在跑，且能拿到 DB 连接执行 SELECT 1
 * - 503 表示 DB 不可达（systemd 据此重启进程，nginx 据此摘流）
 */
export async function GET() {
  try {
    await query('SELECT 1')
    return NextResponse.json({ ok: true, db: 'up' })
  } catch (err) {
    logger.error({ err }, '/api/health db check failed')
    return NextResponse.json({ ok: false, db: 'down' }, { status: 503 })
  }
}
