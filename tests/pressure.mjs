import pg from 'pg'
import assert from 'node:assert/strict'
import { login, sleep } from './client.mjs'
const db = new pg.Client()
await db.connect()
try {
  const { raw, sha } = await login()
  const start = Date.now()
  const accepted = [],
    results = [],
    latencies = []
  let inFlight = 0,
    maxBuilding = 0
  const sample = async () => {
    const n = await db.query("select count(*)::int n from releases where status='building'")
    maxBuilding = Math.max(maxBuilding, n.rows[0].n)
  }
  const tick = setInterval(() => {
    sample().catch(() => {})
  }, 150)
  try {
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        for (let j = 0; j < 10; j++) {
          const env = 'bench-' + i + '-production'
          const before = Date.now()
          try {
            inFlight++
            const r = await raw('/deployments', { env, approve: true, sha: sha(j % 2 ? 'C' : 'A') })
            const body = await r.json()
            if (r.status === 202) accepted.push(body.id)
            results.push({ env, http: r.status, id: body.id, ms: Date.now() - before })
          } catch (e) {
            results.push({ env, http: 0, error: e.name, ms: Date.now() - before })
          } finally {
            inFlight--
            latencies.push(Date.now() - before)
          }
        }
      })
    )
    let rows
    do {
      rows = (
        await db.query(
          'SELECT r.id,r.env,r.status,r.error,r.generation,r.started,r.finished,e.active,e.desired FROM releases r JOIN environments e ON e.id=r.env WHERE r.id=ANY($1::uuid[]) ORDER BY r.created',
          [accepted]
        )
      ).rows
      if (rows.length === accepted.length && rows.every((r) => r.finished)) break
      await sleep(750)
    } while (Date.now() - start < 240000)
    latencies.sort((a, b) => a - b)
    const count = (fn) => results.filter(fn).length
    const summary = {
      attempted: results.length,
      admitted: accepted.length,
      deferred: count((x) => [429, 503].includes(x.http)),
      rejected: count((x) => x.http >= 400 && ![429, 503].includes(x.http)),
      timeouts: count((x) => x.http === 0),
      unexpected: rows.filter((r) => !['superseded', 'ready'].includes(r.status)).length,
      dropped: accepted.length - rows.filter((r) => r.finished).length,
      ready: rows.filter((r) => r.status === 'ready').length,
      superseded: rows.filter((r) => r.status === 'superseded').length,
      projectsServed: new Set(
        rows.filter((r) => r.active === r.id && r.generation === r.desired).map((x) => x.env)
      ).size,
      ms: Date.now() - start,
      p50: latencies[49],
      p95: latencies[94],
      p99: latencies[98],
      maxBuilding,
      inFlight,
    }
    console.log(JSON.stringify({ summary, results, rows }))
    assert.equal(summary.dropped + summary.unexpected + summary.timeouts + summary.rejected, 0)
    assert.equal(summary.projectsServed, 10)
    assert.equal(maxBuilding, Number(process.env.SLOTS ?? 1))
  } finally {
    clearInterval(tick)
  }
} finally {
  await db.end()
}
