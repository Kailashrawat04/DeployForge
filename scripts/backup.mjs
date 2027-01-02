import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readdir, mkdir, readFile, writeFile, rename, rm, appendFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [mode = 'schedule', src, dst] = process.argv.slice(2)
if (!process.env.BACKUP_KEY && mode === 'open') process.loadEnvFile('.env')
if (!/^[a-f0-9]{64}$/.test(process.env.BACKUP_KEY ?? '')) throw Error('Missing BACKUP_KEY')
const key = Buffer.from(process.env.BACKUP_KEY, 'hex')
const dir = process.env.BACKUP_DIR ?? '/backups'
const magic = Buffer.from('DF01')
async function snapshot(force) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const copies = (await readdir(dir)).filter((name) => /^forge-\d{13}\.dfb$/.test(name)).sort()
  const previous = Number(copies.at(-1)?.slice(6, 19) ?? 0)
  if (!force && Date.now() - previous < 86400000) return
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(magic)
  const name = 'forge-' + Date.now() + '.dfb'
  const path = join(dir, name)
  const part = path + '.partial'
  await writeFile(part, Buffer.concat([magic, nonce]), { mode: 0o600, flag: 'wx' })
  const { PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PATH, LD_LIBRARY_PATH } = process.env
  const child = spawn(
    'pg_dump',
    [
      '-Fc',
      '--no-owner',
      '--no-password',
      '--lock-wait-timeout=10s',
      ...['sessions', 'ide_tokens', 'login_flow', 'request_limits'].map(
        (t) => '--exclude-table-data=public.' + t
      ),
    ],
    {
      env: { PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PATH, LD_LIBRARY_PATH },
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: 300000,
    }
  )
  try {
    const [[code]] = await Promise.all([
      once(child, 'close'),
      pipeline(child.stdout, cipher, createWriteStream(part, { flags: 'a' })),
    ])
    if (code !== 0) throw Error('Dump failed')
    await appendFile(part, cipher.getAuthTag())
    await rename(part, path)
    for (const old of copies.slice(0, Math.max(0, copies.length - 6))) await rm(join(dir, old))
    console.info(
      JSON.stringify({ service: 'backup', at: new Date().toISOString(), file: name, event: 'sealed' })
    )
  } finally {
    if (child.exitCode === null) child.kill()
    await rm(part, { force: true })
  }
}
if (mode === 'open') {
  const bytes = await readFile(src)
  if (!bytes.subarray(0, 4).equals(magic)) throw Error('Invalid backup header')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
  cipher.setAAD(magic)
  cipher.setAuthTag(bytes.subarray(-16))
  const dump = Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()])
  await writeFile(dst, dump, { mode: 0o600, flag: 'wx' })
} else if (mode === 'once') await snapshot(true)
else if (mode === 'schedule') {
  for (;;) {
    try {
      await snapshot(false)
    } catch {
      console.error(JSON.stringify({ service: 'backup', event: 'failed', at: new Date().toISOString() }))
    }
    await sleep(15 * 60 * 1000)
  }
} else throw Error('Use schedule, once or open')
