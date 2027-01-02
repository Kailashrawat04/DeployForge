import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { Queue } from 'bullmq'
import { migrate, service, shutdown, ready } from '../scripts/supervisor.mjs'
import { login, sleep, probe } from './client.mjs'
assert.equal(
  process.env.PGDATABASE,
  'forge_drill',
  'Requires disposable forge_drill database and separate local Redis and registry'
)
process.env.LOAD_FIXTURES = '1'
process.env.AUTH_MODE = 'fixture'
migrate()
const db = new pg.Client({ password: process.env.PGPASSWORD ?? process.env.POSTGRES_PASSWORD })
await db.connect()
const queue = new Queue('releases', {
  connection: {
    host: '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD,
  },
})
async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return
  const p = once(child, 'exit')
  child.kill('SIGKILL')
  await p
}
const worker = (port, extra = {}) =>
  service('worker', {
    HEALTH_PORT: String(port),
    GIT_DIR: '.state/test-' + port + '.git',
    BUILD_MS: '250',
    PROJECT_LIMIT: '2',
    ...extra,
  })
const workers = [worker(9103, { TEST_DELAY_C: '1' }), worker(9203, { TEST_DELAY_C: '1' })]
let controller = service('controller')
let dispatcher = service('dispatcher')
for (const s of ['api', 'logs', 'runner', 'caddy']) service(s)
const env = 'bench-0-preview'
try {
  await Promise.all([4100, 9102, 9103, 9203, 9104, 9105, 9106].map((p) => ready(p)))
  const { deploy, until, api, raw, sha } = await login()
  const start = await until(await deploy(env, 'A'))
  assert.equal(start.status, 'ready')
  const c = await deploy(env, 'C')
  await until(c, ['building'])
  // Use a new deployment of A as the later request D, retaining the three-revision fixture.
  const d = await deploy(env, 'A')
  const later = await until(d),
    older = await until(c)
  assert.equal(later.status, 'ready')
  assert.equal(older.status, 'superseded')
  assert(new Date(later.finished) < new Date(older.finished))
  assert.equal((await probe(env)).id, d.id)
  console.log('PASS newer D finished before C', JSON.stringify({ older, later, served: await probe(env) }))
  const cancelled = await deploy(env, 'C')
  await until(cancelled, ['building'])
  await api('/cancellations', cancelled)
  assert.equal((await until(cancelled)).status, 'cancelled')
  await sleep(3400)
  assert.equal((await probe(env)).id, d.id)
  console.log('PASS cancelled build cannot promote')
  for (const w of workers) await stop(w)
  let single = worker(9103, { BUILD_MS: '30000' })
  await ready(9103)
  const orphan = await deploy(env, 'C')
  await until(orphan, ['building'])
  const getToken = async () =>
    (await db.query('select token from releases where id=$1', [orphan.id])).rows[0].token
  const token = await getToken()
  await stop(single)
  await until(orphan, ['queued'])
  const stale = await db.query(
    "UPDATE releases SET status='checking' WHERE id=$1 AND token=$2 AND status='building' AND lease>clock_timestamp()",
    [orphan.id, token]
  )
  assert.equal(stale.rowCount, 0)
  single = worker(9103)
  await ready(9103)
  const recovered = await until(orphan)
  assert.equal(recovered.status, 'ready')
  assert.equal(recovered.attempt, 2)
  console.log('PASS expired lease fenced. Successful attempts', recovered.attempt)
  await stop(single)
  const lost = await deploy(env, 'A')
  for (let n = 0; n < 100 && !(await queue.getJob(lost.id)); n++) await sleep(200)
  const queued = await queue.getJob(lost.id)
  assert(queued)
  await stop(dispatcher)
  await queued.remove()
  assert.equal((await probe(env)).revision, 'C')
  dispatcher = service('dispatcher')
  await ready(9102)
  for (let n = 0; n < 100 && !(await queue.getJob(lost.id)); n++) await sleep(200)
  assert(await queue.getJob(lost.id))
  single = worker(9103)
  await ready(9103)
  assert.equal((await until(lost)).status, 'ready')
  console.log('PASS dispatcher reconstitutes lost Redis job')
  for (const point of ['TEST_HALT_INTENT', 'TEST_HALT_ROUTE']) {
    await stop(controller)
    controller = service('controller', { [point]: '1' })
    await ready(9104)
    const halted = once(controller, 'exit')
    const job = await deploy(env, point === 'TEST_HALT_ROUTE' ? 'A' : 'C')
    const [exit] = await Promise.race([halted, delay(60000, [-1], { ref: false })])
    assert.equal(exit, point === 'TEST_HALT_INTENT' ? 52 : 53)
    const during = await probe(env)
    const state = (
      await db.query('SELECT desired,observed,intent,active FROM environments WHERE id=$1', [env])
    ).rows[0]
    assert.equal(state.intent, job.id)
    assert.equal(during.id, point === 'TEST_HALT_ROUTE' ? job.id : state.active)
    controller = service('controller')
    await ready(9104)
    const result = await until(job)
    assert.equal(result.status, 'ready')
    assert.equal(result.attempt, 1)
    assert.equal((await probe(env)).id, job.id)
    console.log('PASS recovery', point, JSON.stringify({ state, during, after: await probe(env) }))
  }
  await api('/settings', { env, path: '/health', port: 3000, compatible: false })
  assert.equal((await raw('/rollbacks', { env, digest: recovered.digest })).status, 409)
  await api('/settings', { env, path: '/health', port: 3000, compatible: true })
  console.log('PASS migration incompatibility blocks rollback')
  await stop(single)
  const blocked = worker(9103, { SCAN_MODE: 'unavailable' })
  await ready(9103)
  const unscanned = await until(await api('/deployments', { env, sha: sha('C') }, randomUUID()))
  assert.equal(unscanned.status, 'failed')
  assert.match(unscanned.error, /scanner/)
  assert.equal((await probe(env)).revision, 'A')
  console.log('PASS unavailable scanner fails closed')
  await stop(blocked)
} finally {
  shutdown()
  await db.end()
  await queue.close()
}
