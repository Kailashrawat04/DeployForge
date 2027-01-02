import pg from 'pg'
import { readFileSync, readdirSync } from 'node:fs'
const db = new pg.Client()
await db.connect()
try {
  await db.query(
    'BEGIN; SELECT pg_advisory_xact_lock(4161); CREATE TABLE IF NOT EXISTS migrations(name text PRIMARY KEY)'
  )
  for (const role of ['worker', 'controller', 'api', 'logs', 'dispatcher', 'backup']) {
    const pw = process.env[role.toUpperCase() + '_PASSWORD']
    if (!pw || !/^[0-9a-f]{64}$/.test(pw)) throw Error('Run node scripts/setup.mjs')
    const exists = (await db.query('select 1 from pg_roles where rolname=$1', ['df_' + role])).rowCount
    await db.query((exists ? 'ALTER' : 'CREATE') + ' ROLE df_' + role + " LOGIN PASSWORD '" + pw + "'")
  }
  await db.query('GRANT pg_read_all_data TO df_backup')
  for (const file of readdirSync('db')
    .filter((x) => x.endsWith('.sql'))
    .sort()) {
    if ((await db.query('select 1 from migrations where name=$1', [file])).rowCount) continue
    await db.query(readFileSync('db/' + file, 'utf8'))
    await db.query('insert into migrations values ($1)', [file])
  }
  await db.query('COMMIT')
} finally {
  await db.end()
}
