import { login, sleep, probe } from './client.mjs'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { loadEnvFile } from 'node:process'
if (!process.env.WEBHOOK_SECRET) loadEnvFile()
const { raw, api, sha, deploy, until } = await login()
const other = await login('guest'),
  viewer = await login('viewer'),
  dev = await login('dev')
const env = 'orbit-api-preview'
const production = 'orbit-api-production'
const check = async (response, n) => {
  const r = await response
  assert.equal(r.status, n, await r.text())
}
const job = { env, sha: sha('C') }
await check(viewer.raw('/deployments', job), 403)
await check(dev.raw('/deployments', { ...job, env: production, approve: true }), 403)
await check(raw('/deployments', { ...job, env: production }), 403)
await check(raw('/deployments', job, randomUUID(), { 'x-csrf': '' }), 403)
await check(raw('/deployments', job, randomUUID(), { origin: 'http://unrelated.test' }), 403)
await check(raw('/deployments', { ...job, sha: '0'.repeat(40) }), 422)
await check(raw('/rollbacks', { env, digest: 'sha256:' + '0'.repeat(64) }), 409)
console.log('PASS viewer, owner approval, CSRF, origin, SHA and digest gates')
const key = randomUUID(),
  j = await api('/deployments', job, key)
assert.equal((await api('/deployments', job, key)).id, j.id)
await check(raw('/deployments', { ...job, sha: sha('A') }, key), 409)
await check(other.raw('/deployments/' + j.id), 404)
await check(other.raw('/deployments/' + j.id + '/events'), 404)
await check(other.raw('/cancellations', j), 404)
await check(other.raw('/deployments', job), 404)
for (let i = 0; i < 2; i++) await api('/cancellations', j)
assert.equal((await until(j)).status, 'cancelled')
console.log('PASS key replay, conflict, tenant isolation and cancellation')
const hook = (body, id, signature, type = 'push') =>
  raw('/webhooks/github', body, randomUUID(), {
    'x-github-event': type,
    'x-github-delivery': id,
    'x-hub-signature-256':
      signature ??
      'sha256=' +
        createHmac('sha256', process.env.WEBHOOK_SECRET).update(JSON.stringify(body)).digest('hex'),
  })
const delivery = randomUUID()
const body = {
  ref: 'refs/heads/main',
  after: sha('A'),
  installation: { id: 101 },
  repository: { full_name: 'northstar/orbit-api' },
}
await check(hook(body, delivery, 'invalid'), 401)
const jobs = await Promise.all(
  Array.from({ length: 20 }, async () => {
    const r = await hook(body, delivery)
    assert.equal(r.status, 202)
    return (await r.json()).id
  })
)
assert.equal(new Set(jobs).size, 1)
assert.equal((await (await hook(body, randomUUID())).json()).id, jobs[0])
await check(hook({ ...body, after: sha('C') }, delivery), 409)
console.log('PASS 20 duplicate deliveries and second delivery key map to one release')
const pr = {
  ...body,
  number: Math.floor(Math.random() * 100000) + 100,
  action: 'opened',
  pull_request: {
    base: { ref: 'main' },
    head: { repo: { full_name: 'northstar/orbit-api', fork: true }, sha: sha('A') },
  },
}
await check(hook(pr, randomUUID(), null, 'pull_request'), 422)
pr.pull_request.head.repo.fork = false
const p = await hook(pr, randomUUID(), null, 'pull_request')
assert.equal(p.status, 202)
const r = await until(await p.json())
assert.equal(r.status, 'ready')
assert.equal((await probe(r.env)).revision, 'A')
await check(hook({ ...pr, action: 'closed' }, randomUUID(), null, 'pull_request'), 202)
for (let i = 0; i < 30 && (await probe(r.env)).status === 200; i++) await sleep(300)
assert.equal((await probe(r.env)).status, 503)
console.log('PASS fork blocked, PR isolated and removed')
const pending = await deploy(env, 'B')
const stream = await viewer.raw('/deployments/' + pending.id + '/events')
assert.equal(stream.status, 200)
await viewer.api('/logout', {})
const text = await stream.text()
assert(!text.includes('event: done'))
await check(viewer.raw('/deployments/' + pending.id + '/events'), 401)
const failed = await until(pending)
assert.equal(failed.status, 'failed')
const all = await (await raw('/deployments/' + pending.id + '/events')).text()
const ids = [...all.matchAll(/^id: (\d+)$/gm)].map((x) => +x[1])
assert(ids.length > 1)
const resumed = await (await raw('/deployments/' + pending.id + '/events?after=' + ids[0])).text()
assert.deepEqual(
  [...resumed.matchAll(/^id: (\d+)$/gm)].map((x) => +x[1]),
  ids.slice(1)
)
const retried = await deploy(env, 'B', { retry: pending.id })
await api('/cancellations', retried)
assert.equal((await until(retried)).parent, pending.id)
console.log('PASS revocation on open stream, ordered resume, linked retry')
const sample = randomUUID()
await api('/secrets', { env, name: 'DEMO_TOKEN', value: sample })
const w = await api('/workspace')
assert(!JSON.stringify(w).includes(sample))
assert(!w.environments.find((x) => x.id === production).secrets.some((x) => x.name === 'DEMO_TOKEN'))
const { token } = await api('/ide', { env })
await check(
  raw('/deployments', { ...job, env: production, approve: true }, randomUUID(), {
    authorization: 'Bearer ' + token,
  }),
  403
)
const scoped = await raw('/deployments', job, randomUUID(), { authorization: 'Bearer ' + token })
assert.equal(scoped.status, 202)
await api('/cancellations', await scoped.json())
console.log('PASS write-only secrets and IDE scope')
