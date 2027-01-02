import { stage } from '../../lib/telemetry.ts'
import { Worker } from 'bullmq'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { statfsSync } from 'node:fs'
import { freemem } from 'node:os'
import { db, one, tx, connection, health, log, wait } from '../../lib/common.ts'
import { seedGit, checkout } from '../../lib/source.ts'
import { attest, publish } from '../../lib/image.ts'
import { scan } from './scan.ts'
const git = process.env.GIT_DIR ?? '.state/approved.git'
seedGit(git)
function compileJob(input: string, signal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--permission', '--max-old-space-size=48', 'services/worker/builder.mjs'],
      { env: {}, signal, timeout: 12000, stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const parts: Buffer[] = []
    child.stdout.on('data', (p) => parts.push(p))
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(parts)) : reject(Error('Build failed'))
    )
    child.stdin.end(input)
  })
}
const worker = new Worker(
  'releases',
  async (job) => {
    const token = randomUUID(),
      id = job.id!
    if (job.data.id !== id) return
    const r = await tx(async (c) => {
      const row = await one(
        c,
        "SELECT r.*,e.project,e.desired,e.closed FROM releases r JOIN environments e ON r.env=e.id WHERE r.id=$1 AND r.status='queued' FOR UPDATE OF r",
        [id]
      )
      if (!row) return
      if (row.closed || row.desired !== row.generation) {
        await c.query("update releases set status='superseded',finished=now() where id=$1", [id])
        await log(c, id, 'Superseded before build')
        return
      }
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['project/' + row.project])
      const others = await one(
        c,
        "SELECT count(*) n FROM releases r JOIN environments e ON e.id=r.env WHERE e.project=$1 AND status='building'",
        [row.project]
      )
      if (+others.n >= Number(process.env.PROJECT_LIMIT ?? 1)) return
      await c.query(
        "update releases set status='building',started=now(),token=$2,lease=now()+interval '12 seconds',attempt=attempt+1 where id=$1",
        [id, token]
      )
      await log(c, id, 'Checked out approved Git object ' + row.sha.slice(0, 12))
      return row
    })
    if (!r) return
    const end = stage('worker.build', r.trace, id, r.parent_span)
    let success = false
    const abort = new AbortController()
    const guarded = " WHERE id=$1 AND token=$2 AND status='building' AND lease>clock_timestamp()"
    const beat = setInterval(async () => {
      try {
        if (
          !(await db.query("update releases set lease=now()+interval '12 seconds'" + guarded, [id, token]))
            .rowCount
        )
          abort.abort()
      } catch {
        abort.abort()
      }
    }, 400)
    let reason = 'Build failed or exceeded limits'
    try {
      const stat = statfsSync(git)
      if (stat.bavail * stat.bsize < 64 * 1024 ** 2 || freemem() < 96 * 1024 ** 2) throw Error()
      const input = checkout(git, r.sha)
      await wait(
        Number(process.env.BUILD_MS ?? 1100) +
          (process.env.TEST_DELAY_C === '1' && r.revision === 'C' ? 3000 : 0)
      )
      abort.signal.throwIfAborted()
      const output = await compileJob(input, abort.signal)
      reason = 'Artifact rejected or scanner unavailable'
      const report = await scan(r.sha, input, output)
      abort.signal.throwIfAborted()
      reason = 'Registry unavailable. Retry after recovery.'
      const image = await publish(r.project, r.sha, output)
      const proof = attest({ ...image, project: r.project, sha: r.sha, report })
      await tx(async (c) => {
        if (
          !(
            await c.query(
              "UPDATE releases SET status='checking',built_at=clock_timestamp(),token=NULL,lease=NULL,digest=$3" +
                guarded,
              [id, token, image.digest]
            )
          ).rowCount
        )
          return
        await c.query(
          'INSERT INTO images(project,digest,sha,proof,report,bytes) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
          [r.project, image.digest, r.sha, proof, report, image.bytes]
        )
        await log(c, id, 'Compiled app.ts · ' + output.length + ' bytes · ' + report.scanner + ' passed')
        await log(c, id, 'Published ' + image.digest)
        await log(c, id, 'Starting candidate · checking GET /health')
      })
      success = true
    } catch {
      await tx(async (c) => {
        if (
          (
            await c.query(
              "UPDATE releases SET status='failed',finished=now(),token=NULL,lease=NULL,error=$3" + guarded,
              [id, token, reason]
            )
          ).rowCount
        )
          await log(c, id, reason)
      })
    } finally {
      end(!success)
      clearInterval(beat)
    }
  },
  { connection, concurrency: 1, lockDuration: 15000, maxStalledCount: 2, stalledInterval: 5000 }
)
worker.on('error', () => console.warn('Worker waiting for queue'))
health(
  Number(process.env.HEALTH_PORT ?? 9103),
  async () => {
    await db.query('select 1')
    if ((await worker.getBackend().client).status !== 'ready') throw Error()
  },
  () => worker.close()
)
