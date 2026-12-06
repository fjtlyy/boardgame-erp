import { config as loadEnv } from 'dotenv'
import { Client } from 'pg'

loadEnv({ path: '.env.local' })
loadEnv()

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is missing in .env.local')

  const client = new Client({ connectionString: url })
  await client.connect()

  const v = await client.query('select version() as v, current_database() as db, current_user as u')
  console.log('[ok] connected')
  console.log('     ', v.rows[0])

  const ext = await client.query(`
    select extname from pg_extension where extname in ('pgcrypto','uuid-ossp','citext')
  `)
  console.log('[ext]', ext.rows.map((r) => r.extname).join(', ') || '(none of: pgcrypto/uuid-ossp/citext)')

  await client.end()
}

main().catch((e) => {
  console.error('[fail]', e.message)
  process.exit(1)
})
