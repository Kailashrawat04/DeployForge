import { recordHealth } from './recovery.ts'
import { stage } from '../../lib/telemetry.ts'
import http from 'node:http'
import { db, one, tx, log, health, required, wait, type DB } from '../../lib/common.ts'
import { verified } from '../../lib/image.ts'
import { audit } from '../../lib/state.ts'
const secret = required('RUNNER_SECRET')
async function command(host: string, op: string, fields: object = {}) {
  const response = await fetch(process.env.RUNNER ?? 'http://127.0.0.1:9090', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + secret },
    body: JSON.stringify({ host, op, ...fields }),
    signal: AbortSignal.timeout(op === 'start' ? 14500 : 3500),
  })
  if (!response.ok) throw Error('Runtime rejected ' + op)
  return (await response.json()) as any
}
function probe(host: string, id: string, rev: string) {
  return new Promise<boolean>((resolve) => {
    const req = http.get(
      {
        hostname: process.env.EDGE_HOST ?? '127.0.0.1',
        port: 8181,
        path: '/health',
        headers: { host: host + ':8181' },
        timeout: 1300,
      },
      (r) => {
        r.resume()
        resolve(r.statusCode === 200 && r.headers['x-revision'] === rev && r.headers['x-release'] === id)
      }
    )
    req.on('timeout', () => req.destroy()).on('error', () => resolve(false))
  })
}
async function prepare(c: DB, e: any, r: any) {
  const image = await one(c, 'SELECT * FROM images WHERE project=$1 AND digest=$2 AND sha=$3', [
    e.project,
    r.digest,
    r.sha,
  ])
  if (!verified(image)) return 'Signature or scan evidence is missing'
  const result = await command(e.host, 'start', {
    id: r.id,
    generation: r.generation,
    rev: r.revision,
    image,
  })
  if (!result.ok)
    return (
      'GET /health returned ' +
      result.status +
      ' for revision ' +
      r.revision +
      '. Check the service dependency. Traffic was not switched.'
    )
}
async function restore(c: DB, e: any, current: string | null) {
  const active = e.active && (await one(c, 'SELECT * FROM releases WHERE id=$1', [e.active]))
  if (active && !e.closed) {
    if (current !== active.id || !(await probe(e.host, active.id, active.revision))) {
      const failure = await prepare(c, e, active)
      if (failure) throw Error('Could not restore healthy image')
      await command(e.host, 'route', { id: e.active, generation: e.desired, expected: current })
      if (!(await probe(e.host, active.id, active.revision))) throw Error('Restored route unhealthy')
    }
    if (e.health !== 'healthy')
      await c.query("UPDATE environments SET health='healthy' WHERE id=$1", [e.id])
  } else {
    if (current) await command(e.host, 'drop', { expected: current, generation: e.desired })
    await c.query("UPDATE environments SET health='offline',active=NULL,runtime=NULL WHERE id=$1", [e.id])
  }
}
async function reconcile(env: string) {
  // Phase one writes the route intent durably. Another controller may finish phase two.
  await tx(async (c) => {
    const e = await one(c, 'SELECT * FROM environments WHERE id=$1 FOR UPDATE SKIP LOCKED', [env])
    if (!e) return
    if (e.expires && e.expires <= new Date())
      await c.query('UPDATE environments SET closed=true WHERE id=$1', [env])
    const stale = await c.query(
      "UPDATE releases SET status='superseded',finished=now() WHERE env=$1 AND (generation<>$2 OR $3) AND status='checking' RETURNING id",
      [env, e.desired, e.closed]
    )
    for (const j of stale.rows) await log(c, j.id, 'Stale generation rejected')
    if (e.intent || e.closed) return
    const r = await one(
      c,
      "UPDATE releases SET status='switching' WHERE env=$1 AND generation=$2 AND status='checking' RETURNING id",
      [env, e.desired]
    )
    if (r) await c.query('UPDATE environments SET intent=$2 WHERE id=$1', [env, r.id])
  })
  if (
    process.env.TEST_HALT_INTENT === '1' &&
    (await one(db, 'select intent from environments where id=$1', [env]))?.intent
  )
    process.exit(52)
  // The row lock serializes cancellation, approval and the active routing writer.
  await tx(async (c) => {
    const e = await one(
      c,
      'SELECT e.*,p.org FROM environments e JOIN projects p ON p.id=e.project WHERE e.id=$1 FOR UPDATE OF e SKIP LOCKED',
      [env]
    )
    if (!e) return
    const observed = await command(e.host, 'status', { monitor: e.auto_rollback && !e.intent && !e.closed })
    const current = observed.id
    if (current && current === e.active && observed.runtime)
      await c.query('UPDATE environments SET runtime=$1 WHERE id=$2', [observed.runtime, env])
    if (!e.intent && current && current === e.active && typeof observed.healthy === 'boolean') {
      if (await recordHealth(c, e, observed.healthy)) return
    }
    if (!e.intent) return restore(c, e, current)
    const r = await one(c, 'SELECT * FROM releases WHERE id=$1 FOR UPDATE', [e.intent])
    const end = stage('controller.promote', r.trace, r.id, r.parent_span)
    let error: string | undefined
    let done = false
    try {
      const stale = r.generation !== e.desired || r.status !== 'switching' || e.closed
      if (stale) error = 'Superseded or cancelled before promotion'
      else if (r.actor === 'auto-recovery' && !e.auto_rollback) error = 'Automatic recovery was disabled'
      else if (r.kind === 'rollback' && !e.compatible) error = 'Database compatibility check failed'
      else {
        try {
          error = await prepare(c, e, r)
          if (!error && current !== r.id)
            await command(e.host, 'route', { id: r.id, generation: r.generation, expected: current })
          if (!error && process.env.TEST_HALT_ROUTE === '1') process.exit(53)
          if (!error && !(await probe(e.host, r.id, r.revision)))
            error = 'Public revision mismatch. Restoring previous route.'
        } catch (cause) {
          console.warn(JSON.stringify({ trace: r.trace, reason: (cause as Error).message }))
          error = 'Runtime or registry verification failed. Check service health.'
        }
      }
      if (error) {
        await restore(c, e, (await command(e.host, 'status')).id)
        await command(e.host, 'discard', { id: r.id })
        await c.query(
          "UPDATE releases SET status=$2,error=$3,finished=clock_timestamp() WHERE id=$1 AND status='switching'",
          [r.id, stale ? 'superseded' : 'failed', error]
        )
        await c.query('UPDATE environments SET intent=NULL WHERE id=$1', [env])
        await log(c, r.id, error)
      } else {
        await c.query(
          "UPDATE releases SET status='ready',switched_at=clock_timestamp(),finished=clock_timestamp() WHERE id=$1",
          [r.id]
        )
        await c.query(
          "UPDATE environments SET active=$2,observed=$3,runtime=NULL,switched_at=(SELECT switched_at FROM releases WHERE id=$2),health='healthy',intent=NULL,bad_checks=0,last_check=NULL WHERE id=$1",
          [env, r.id, r.generation]
        )
        await log(c, r.id, 'Verified public revision ' + r.revision + ' · 100% of traffic switched')
        if (e.active && e.active !== r.id) await command(e.host, 'discard', { id: e.active })
      }
      await audit(
        c,
        { id: 'controller', org: e.org },
        error ? 'promotion rejected' : 'promoted',
        r.trace,
        r.id
      )
      done = !error
    } finally {
      end(!done)
    }
  })
}
let ready = false,
  round = 0
health(Number(process.env.HEALTH_PORT ?? 9104), async () => {
  if (!ready) throw Error()
  await db.query('select 1')
})
for (;;) {
  try {
    const pending = await db.query(
      `SELECT id FROM environments e WHERE intent IS NOT NULL OR EXISTS(SELECT 1 FROM releases r WHERE r.env=e.id AND r.status='checking') OR (active IS NOT NULL AND (closed OR $1)) OR (NOT closed AND expires<now()) ORDER BY intent NULLS LAST`,
      [round++ % 12 === 0]
    )
    for (const { id } of pending.rows) {
      try {
        await reconcile(id)
      } catch (err) {
        console.error(
          JSON.stringify({
            service: 'controller',
            env: id,
            event: 'reconciliation deferred',
            reason: (err as Error).message,
          })
        )
        await db.query("UPDATE environments SET health='degraded' WHERE id=$1", [id])
      }
    }
    ready = true
  } catch {
    ready = false
  }
  await wait(300)
}
