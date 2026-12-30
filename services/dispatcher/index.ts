import { Queue } from 'bullmq'
import { connection, db, tx, log, health, wait } from '../../lib/common.ts'
const queue = new Queue('releases', {
  connection: { ...connection, maxRetriesPerRequest: 1, enableOfflineQueue: false },
})
queue.on('error', () => {})
let alive = false,
  round = 0
health(
  9102,
  async () => {
    await db.query('select 1')
    if (!alive) throw Error()
  },
  () => queue.close()
)
for (;;) {
  try {
    await tx(async (c) => {
      const expired = await c.query(
        "UPDATE releases SET status=CASE WHEN attempt>=3 THEN 'failed' ELSE 'queued' END,token=NULL,lease=NULL,error=CASE WHEN attempt>=3 THEN 'Lease budget exhausted' END,finished=CASE WHEN attempt>=3 THEN now() END WHERE status='building' AND lease<now() RETURNING id,status"
      )
      for (const r of expired.rows) await log(c, r.id, 'Lease expired · ' + r.status)
      if (round++ % 120 === 0)
        await c.query(
          "DELETE FROM request_limits WHERE expires<now();DELETE FROM events WHERE at<now()-interval '7 days';DELETE FROM audit WHERE at<now()-interval '90 days'"
        )
    })
    // Round-robin by project. Keep rows durable so Redis loss needs no manual replay.
    const rows = await db.query(`SELECT job FROM (
 SELECT o.job,o.dispatched,r.created,row_number() OVER(PARTITION BY e.project ORDER BY r.created) AS ordinal
 FROM outbox o JOIN releases r ON r.id=o.job JOIN environments e ON e.id=r.env
 WHERE r.status='queued' AND (o.dispatched IS NULL OR o.dispatched<now()-interval '3 seconds')
 ) q ORDER BY ordinal,created LIMIT 150`)
    const client = await queue.getBackend().client
    if (client.status !== 'ready') throw Error()
    if (rows.rowCount) {
      await queue.addBulk(
        rows.rows.map(({ job }) => ({
          name: 'build',
          data: { id: job },
          opts: { jobId: job, removeOnComplete: true, removeOnFail: true },
        }))
      )
      await db.query('UPDATE outbox SET dispatched=now() WHERE job=ANY($1::uuid[])', [
        rows.rows.map((x) => x.job),
      ])
    }
    alive = true
  } catch {
    if (alive) console.warn('Dispatch interrupted. Will reconcile.')
    alive = false
  }
  await wait(alive ? 350 : 1200 + Math.random() * 500)
}
