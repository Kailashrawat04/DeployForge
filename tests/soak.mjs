// Run only against an isolated, synthetic database with LOAD_FIXTURES=1.
import pg from 'pg'
import { login, probe, sleep } from './client.mjs'
import { randomUUID, createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
const db = new pg.Client()
await db.connect()
const { deploy, until, raw, sha } = await login()
const start = Date.now(),
  env = 'bench-9-preview'
async function rss() {
  const out = {}
  for (const p of [9101, 9102, 9103, 9104, 9105, 9106]) {
    try {
      const text = await (await fetch('http://127.0.0.1:' + p + '/metrics')).text()
      out[p] = Number(text.match(/^process_resident_memory_bytes (\d+)/m)?.[1])
    } catch {
      out[p] = null
    }
  }
  return out
}
console.log(JSON.stringify({ start: new Date(), rss: await rss() }))
let cycle = 0,
  errors = 0
while (Date.now() - start < Number(process.env.SOAK_MS ?? 1800000)) {
  const before = Date.now()
  try {
    const rev = cycle % 2 ? 'A' : 'C'
    const job = await deploy(env, rev)
    const stream = await raw('/deployments/' + job.id + '/events')
    const r = await until(job)
    assert.equal(r.status, 'ready')
    await sleep(1000)
    assert((await stream.text()).includes('event: done'))
    assert.equal((await probe(env)).revision, rev)
    if (cycle % 6 === 0) {
      const n = Math.floor(Math.random() * 900000) + 10000
      const body = {
        installation: { id: 101 },
        repository: { full_name: 'northstar/bench-9' },
        action: 'opened',
        number: n,
        pull_request: {
          base: { ref: 'main' },
          head: { sha: sha(rev), repo: { full_name: 'northstar/bench-9', fork: false } },
        },
      }
      const resp = await raw('/webhooks/github', body, randomUUID(), {
        'x-github-event': 'pull_request',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256':
          'sha256=' +
          createHmac('sha256', process.env.WEBHOOK_SECRET).update(JSON.stringify(body)).digest('hex'),
      })
      assert.equal(resp.status, 202)
      assert.equal((await until(await resp.json())).status, 'ready')
      const preview = 'bench-9-pr-' + n
      assert.equal((await probe(preview)).revision, rev)
      await db.query("update environments set expires=now()-interval '1 second' where id=$1", [preview])
      for (let i = 0; i < 20 && (await probe(preview)).status === 200; i++) await sleep(500)
      assert.equal((await probe(preview)).status, 503)
    }
    console.log(JSON.stringify({ cycle, rev, rss: await rss(), ms: Date.now() - before }))
  } catch (e) {
    errors++
    console.error(JSON.stringify({ cycle, error: e.message }))
  }
  cycle++
  await sleep(Math.max(0, 30000 - Date.now() + before))
}
console.log(JSON.stringify({ end: new Date(), cycle, errors, rss: await rss() }))
await db.end()
assert.equal(errors, 0)
