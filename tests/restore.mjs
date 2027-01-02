// Local restore drill. A fresh database is created and only that temporary database is removed.
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { loadEnvFile } from 'node:process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import assert from 'node:assert/strict'
import { pull } from '../lib/image.ts'
import { probe } from './client.mjs'
loadEnvFile('.env')
const db = process.env.PGDATABASE
assert(['forge_drill', 'forge'].includes(db))
assert(['127.0.0.1', 'localhost'].includes(process.env.PGHOST))
const target = 'df_verify_' + randomBytes(6).toString('hex')
const dir = mkdtempSync(join(tmpdir(), 'forge-restore-'))
const original = new pg.Client()
const restored = new pg.Client({ database: target })
let created = false
const start = Date.now()
try {
  await original.connect()
  const baseline = (await original.query('select id from releases order by created')).rows
  execFileSync(process.execPath, ['scripts/backup.mjs', 'once'], {
    env: { ...process.env, BACKUP_DIR: dir, PGUSER: 'df_backup', PGPASSWORD: process.env.BACKUP_PASSWORD },
  })
  const file = join(
    dir,
    readdirSync(dir).find((name) => name.endsWith('.dfb'))
  )
  const enc = readFileSync(file)
  const decoded = join(dir, 'verified.dump')
  const modified = join(dir, 'changed.dfb')
  const bad = Buffer.from(enc)
  bad[16] ^= 1
  writeFileSync(modified, bad)
  const open = (input) =>
    execFileSync(process.execPath, ['scripts/backup.mjs', 'open', input, decoded], { stdio: 'pipe' })
  assert.throws(() => open(modified))
  assert(!existsSync(decoded))
  open(file)
  const dump = readFileSync(decoded)
  execFileSync('createdb', [target])
  created = true
  execFileSync('pg_restore', ['--no-owner', '--exit-on-error', '--dbname', target], { input: dump })
  await restored.connect()
  for (const table of ['sessions', 'ide_tokens', 'login_flow', 'request_limits'])
    assert.equal((await restored.query('SELECT 1 FROM ' + table + ' LIMIT 1')).rowCount, 0)
  console.log('PASS encrypted backup, integrity rejection, no auth sessions restored')
  const ids = new Set((await restored.query('select id from releases')).rows.map((r) => r.id))
  const lost = baseline.filter((r) => !ids.has(r.id)).length
  assert.equal(lost, 0)
  const images = (await restored.query('select * from images')).rows
  assert(images.length > 0)
  for (const i of images) await pull(i)
  const active = (
    await restored.query(
      'select e.id,e.active,r.revision from environments e join releases r on e.active=r.id where not e.closed'
    )
  ).rows
  let matched = 0,
    changed = 0
  for (const e of active) {
    const live = await probe(e.id)
    if (live.id === e.active && live.revision === e.revision && live.status === 200) matched++
    else {
      const current = (await original.query('select active,closed from environments where id=$1', [e.id]))
        .rows[0]
      assert(current.closed || current.active !== e.active, 'live route drift ' + e.id)
      changed++
    }
  }
  assert(matched > 0)
  console.log(
    JSON.stringify({
      durationMs: Date.now() - start,
      baselineReleases: baseline.length,
      restoredReleases: ids.size,
      lost,
      verifiedImages: images.length,
      matched,
      changedAfterSnapshot: changed,
      encryptedBytes: enc.length,
    })
  )
} finally {
  await restored.end().catch(() => {})
  await original.end()
  if (created) execFileSync('dropdb', [target])
  rmSync(dir, { recursive: true, force: true })
}
