import assert from 'node:assert/strict'
import { login, probe, sleep, base } from '../tests/client.mjs'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
const mode = await (await fetch(base + '/api/mode', { signal: AbortSignal.timeout(5000) })).json()
let password
if (mode.authMode === 'password') {
  if (!process.stdin.isTTY) throw Error('Use an interactive terminal for password sign-in')
  const input = createInterface({
    input: process.stdin,
    output: new Writable({
      write(_chunk, _enc, cb) {
        cb()
      },
    }),
    terminal: true,
    historySize: 0,
  })
  try {
    process.stdout.write('Owner password (hidden) > ')
    password = await input.question('')
  } finally {
    input.close()
    process.stdout.write('\n')
  }
}
const { api, deploy, until } = await login('owner', password)
password = undefined
const env = 'orbit-api-production'
const check = async (r, status, live) => {
  const p = await probe(env)
  console.log(
    JSON.stringify({
      revision: r.revision,
      generation: r.generation,
      status: r.status,
      digest: r.digest,
      error: r.error,
      attempt: r.attempt,
      live: p.revision,
      switched: r.switched_at,
    })
  )
  assert.equal(r.status, status)
  assert.equal(p.status, 200)
  assert.equal(p.revision, live)
}
const a = await until(await deploy(env, 'A'))
await check(a, 'ready', 'A')
const samples = []
const start = Date.now()
const timer = setInterval(async () => {
  try {
    samples.push((await probe(env)).revision)
  } catch {
    samples.push('error')
  }
}, 1000)
try {
  const b = await until(await deploy(env, 'B'))
  await check(b, 'failed', 'A')
  assert.match(b.error, /503/)
  const c = await until(await deploy(env, 'C'))
  await check(c, 'ready', 'C')
  assert.notEqual(c.digest, a.digest)
  const before = Date.now()
  const rollback = await until(await api('/rollbacks', { env, digest: a.digest, approve: true }))
  await check(rollback, 'ready', 'A')
  assert.equal(rollback.attempt, 0)
  assert.equal(rollback.digest, a.digest)
  const elapsed = Date.now() - before
  assert(elapsed < 30000)
  if (process.env.FULL_PROBE === '1') await sleep(Math.max(1, 60500 - (Date.now() - start)))
  console.log(JSON.stringify({ rollbackMs: elapsed, samples }))
  assert(samples.every((s) => s === 'A' || s === 'C'))
} finally {
  clearInterval(timer)
}
