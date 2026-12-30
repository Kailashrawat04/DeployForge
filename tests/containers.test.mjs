import { test, expect } from '@jest/globals'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Queue } from 'bullmq'
import pg from 'pg'
const enabled = process.env.TESTCONTAINERS === '1'
;(enabled ? test : test.skip)(
  'Nest API persists a deployment and dispatcher restores queue from outbox',
  async () => {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql')
    const { GenericContainer } = await import('testcontainers')
    const pgc = await new PostgreSqlContainer(
      'postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325'
    ).start()
    let redis, api, dispatcher, db, queue
    try {
      redis = await new GenericContainer(
        'redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'
      )
        .withExposedPorts(6379)
        .start()
      const env = {
        ...process.env,
        PGHOST: pgc.getHost(),
        PGPORT: String(pgc.getPort()),
        PGUSER: pgc.getUsername(),
        PGDATABASE: pgc.getDatabase(),
        PGPASSWORD: pgc.getPassword(),
        REDIS_HOST: redis.getHost(),
        REDIS_PORT: String(redis.getMappedPort(6379)),
        REDIS_PASSWORD: '',
        AUTH_MODE: 'fixture',
      }
      for (const role of ['BACKUP', 'API', 'WORKER', 'LOGS', 'CONTROLLER', 'DISPATCHER'])
        env[role + '_PASSWORD'] = randomBytes(32).toString('hex')
      for (const file of ['migrate', 'seed'])
        execFileSync(process.execPath, ['scripts/' + file + '.ts'], { env })
      db = new pg.Client({ connectionString: pgc.getConnectionUri() })
      await db.connect()
      const serve = (name) =>
        spawn(process.execPath, ['services/' + name + '/index.ts'], {
          env: { ...env, PGUSER: 'df_' + name, PGPASSWORD: env[name.toUpperCase() + '_PASSWORD'] },
          stdio: 'inherit',
        })
      api = serve('api')
      for (let n = 0; n < 100; n++) {
        try {
          if ((await fetch('http://127.0.0.1:4100/ready')).ok) break
        } catch {}
        await sleep(200)
      }
      const origin = 'http://localhost:8080',
        url = 'http://127.0.0.1:4100'
      const headers = { 'content-type': 'application/json', origin }
      const login = await fetch(url + '/login', {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'owner' }),
      })
      headers.cookie = login.headers.get('set-cookie').split(';')[0]
      headers['x-csrf'] = (await login.json()).csrf
      headers['idempotency-key'] = 'container-test'
      const sha = (await (await fetch(url + '/workspace', { headers })).json()).revisions[0].sha
      const r = await fetch(url + '/deployments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ env: 'orbit-api-preview', sha }),
      })
      expect(r.status).toBe(202)
      const { id } = await r.json()
      expect((await db.query('select * from outbox where job=$1', [id])).rowCount).toBe(1)
      dispatcher = serve('dispatcher')
      queue = new Queue('releases', { connection: { host: env.REDIS_HOST, port: Number(env.REDIS_PORT) } })
      for (let cycle = 0; cycle < 2; cycle++) {
        for (let n = 0; n < 100 && !(await queue.getJob(id)); n++) await sleep(200)
        const job = await queue.getJob(id)
        expect(job?.id).toBe(id)
        await job.remove()
      }
    } finally {
      api?.kill()
      dispatcher?.kill()
      await queue?.close()
      await db?.end()
      await redis?.stop()
      await pgc.stop()
    }
  }
)
