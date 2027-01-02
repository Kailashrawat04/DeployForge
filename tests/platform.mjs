// This drill requires a disposable native stack with a clean database.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { once } from 'node:events'
import pg from 'pg'
import sharp from 'sharp'
import { login, probe, base, sleep } from './client.mjs'
import { service, ready, shutdown } from '../scripts/supervisor.mjs'
import { encode } from '../lib/password.ts'
import { recordHealth } from '../services/controller/recovery.ts'
assert.equal(process.env.PGDATABASE, 'forge')
assert.equal(process.env.PGHOST, '127.0.0.1')
assert.equal(process.env.DF_TEST_STACK, '1')
const db = new pg.Client()
const env = 'orbit-api-production'
const traces = []
const collector = http.createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  traces.push(Buffer.concat(parts))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end('{}')
})
collector.listen(0, '127.0.0.1')
await once(collector, 'listening')
try {
  await db.connect()
  const { api, raw, until, deploy } = await login()
  const guest = await login('guest')
  const url = '/deployments?env=' + env + '&limit=2'
  const first = await api(url)
  assert.equal(first.rows.length, 2)
  assert(first.next)
  const next = await api(url + '&before=' + first.next)
  assert(next.rows.every((r) => r.generation < +first.next))
  assert(next.rows.length > 0)
  const filtered = await api(url + '&q=dependency')
  assert(filtered.rows.length && filtered.rows.every((r) => r.revision === 'B'))
  assert.equal((await api(url + '&q=' + encodeURIComponent("'%_"))).rows.length, 0)
  assert.equal((await raw(url + '&before=-1')).status, 422)
  assert.equal((await raw('/deployments?env=' + env + '&limit=1000')).status, 422)
  assert.equal((await guest.raw(url)).status, 404)
  const audit = await api('/audit?limit=2')
  assert(audit.next)
  assert((await api('/audit?limit=2&before=' + audit.next)).rows.every((x) => +x.seq < +audit.next))
  const metrics = await (await fetch('http://127.0.0.1:9101/metrics')).text()
  assert.match(metrics, /forge_cache_reads_total\{result="hit"\} [1-9]/)
  assert.match(metrics, /forge_api_request_duration_seconds_bucket/)
  console.log('PASS cursor pagination, search, tenant checks, cache hits and API histogram')
  const input = await sharp({ create: { width: 120, height: 88, channels: 3, background: '#2e3dd6' } })
    .jpeg()
    .toBuffer()
  await api('/avatar', { data: input.toString('base64') })
  const ws = await api('/workspace')
  assert(ws.user.avatar)
  const path = '/avatar?v=' + ws.user.avatar
  const photo = await raw(path)
  assert.equal(photo.headers.get('content-type'), 'image/webp')
  const info = await sharp(Buffer.from(await photo.arrayBuffer())).metadata()
  assert.equal(info.width, 96)
  assert.equal(info.height, 96)
  assert.equal(info.format, 'webp')
  assert.equal((await guest.raw(path)).status, 404)
  await api('/avatar', { data: null })
  assert.equal((await raw(path)).status, 404)
  console.log('PASS JPEG to private 96px WebP, cross-tenant isolation and removal')
  const password = randomBytes(18).toString('hex')
  await db.query(
    "INSERT INTO credentials VALUES('guest',$1) ON CONFLICT(member) DO UPDATE SET password_hash=excluded.password_hash",
    [await encode(password)]
  )
  const options = {
    AUTH_MODE: 'password',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:' + collector.address().port,
    OTEL_BSP_SCHEDULE_DELAY: '200',
  }
  for (const port of [4102, 4103])
    service('api', {
      ...options,
      API_PORT: String(port),
      METRICS_PORT: String(port + 5006),
      ...(port === 4103 ? { REDIS_PORT: '1' } : {}),
    })
  await Promise.all([ready(4102), ready(4103)])
  const get = (port, path, cookie) => fetch('http://127.0.0.1:' + port + path, { headers: { cookie } })
  const sign = (port, value) =>
    fetch('http://127.0.0.1:' + port + '/login', {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'guest', password: value }),
    })
  assert.equal((await sign(4102)).status, 401)
  const signed = await sign(4102, password)
  assert.equal(signed.status, 200)
  const header = signed.headers.get('set-cookie')
  for (const attr of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/api']) assert(header.includes(attr))
  const cookie = header.split(';')[0]
  assert.equal((await get(4103, '/workspace', cookie)).status, 200)
  assert.equal((await get(4100, '/workspace', cookie)).status, 401)
  for (let i = 0; i < 4; i++)
    assert.equal((await get(4103, '/deployments?env=atlas-production', cookie)).status, 200)
  assert.equal((await get(4103, '/deployments?env=orbit-api-production', cookie)).status, 404)
  for (let i = 0; i < 6; i++) assert.equal((await sign(4102 + (i % 2), 'wrong')).status, 401)
  assert.equal((await sign(4103, 'wrong')).status, 429)
  await db.query("delete from credentials where member='guest'")
  assert.equal((await get(4103, '/workspace', cookie)).status, 401)
  for (let i = 0; i < 40 && !traces.length; i++) await sleep(250)
  assert(traces.some((t) => t.includes(Buffer.from('POST /login'))))
  assert(!traces.some((t) => t.includes(Buffer.from(password))))
  console.log(
    'PASS password login, cookie flags, two API replicas, shared throttle, cache outage fallback, session revocation, OTLP receiver'
  )
  const preview = 'orbit-api-preview'
  const a = await until(await deploy(preview, 'A'))
  const c = await until(await deploy(preview, 'C'))
  assert.equal(c.status, 'ready')
  await api('/settings', {
    env: preview,
    compatible: true,
    autoRollback: true,
    port: 3000,
    path: '/health',
  })
  // Inject three failed observations, with duplicate reads, while holding the controller lock.
  await db.query('BEGIN')
  await db.query('SET LOCAL ROLE df_controller')
  const e = (
    await db.query(
      'SELECT e.*,p.org FROM environments e JOIN projects p ON p.id=e.project WHERE e.id=$1 FOR UPDATE OF e',
      [preview]
    )
  ).rows[0]
  for (let i = 1; i <= 3; i++) {
    await db.query('UPDATE environments SET last_check=NULL WHERE id=$1', [preview])
    await recordHealth(db, e, false)
    await recordHealth(db, e, false)
    const count = (
      await db.query("SELECT id FROM releases WHERE parent=$1 AND actor='auto-recovery'", [c.id])
    ).rowCount
    assert.equal(count, Number(i === 3))
  }
  await db.query('COMMIT')
  const job = (await db.query("SELECT id FROM releases WHERE parent=$1 AND actor='auto-recovery'", [c.id]))
    .rows[0]
  const back = await until(job)
  assert.equal(back.status, 'ready')
  assert.equal(back.attempt, 0)
  assert.equal(back.digest, a.digest)
  assert.equal((await probe(preview)).id, job.id)
  await api('/settings', {
    env: preview,
    compatible: true,
    autoRollback: false,
    port: 3000,
    path: '/health',
  })
  console.log(
    'PASS three injected unhealthy observations, one automatic rollback, confirmed live A, zero rebuilds'
  )
} finally {
  shutdown()
  await db.end()
  collector.close()
  collector.closeAllConnections()
}
