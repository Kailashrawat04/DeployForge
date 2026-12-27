import http from 'node:http'
import { db, one, session, origin, bind, wait, health } from '../../lib/common.ts'
import { z } from 'zod'
let streams = 0
const server = http
  .createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://logs')
    const job = url.pathname.match(/^\/deployments\/([^/]+)\/events$/)?.[1]
    let after = String(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '0')
    const end = (code: number) => {
      if (!res.headersSent) res.writeHead(code)
      res.end()
    }
    if (req.method !== 'GET' || !z.uuid().safeParse(job).success || !/^\d{1,18}$/.test(after))
      return end(400)
    if (req.headers.origin && req.headers.origin !== origin) return end(403)
    if (streams >= 250) {
      res.setHeader('Retry-After', '3')
      return end(429)
    }
    streams++
    try {
      const until = Date.now() + 45000
      while (!res.destroyed && Date.now() < until) {
        const user = await session(req.headers.cookie)
        if (!user) return end(401)
        const r = await one(
          db,
          'SELECT r.status FROM releases r JOIN environments e ON e.id=r.env JOIN projects p ON p.id=e.project WHERE r.id=$1 AND p.org=$2',
          [job, user.org]
        )
        if (!r) return end(404)
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'private, no-store',
            'X-Accel-Buffering': 'no',
          })
        const rows = (
          await db.query('SELECT seq,at,line FROM events WHERE job=$1 AND seq>$2 ORDER BY seq LIMIT 50', [
            job,
            after,
          ])
        ).rows
        for (const row of rows) {
          if (!res.write('id: ' + row.seq + '\ndata: ' + JSON.stringify(row) + '\n\n')) return end(200)
          after = row.seq
        }
        if (rows.length < 50 && ['ready', 'cancelled', 'failed', 'superseded'].includes(r.status)) {
          res.write('event: done\ndata: {}\n\n')
          return end(200)
        }
        if (!res.write(': heartbeat\n\n')) return end(200)
        await wait(750)
      }
      end(200)
    } catch {
      end(503)
    } finally {
      streams--
    }
  })
  .listen(4101, bind)
health(9106, undefined, async () => {
  server.close()
  server.closeAllConnections()
})
