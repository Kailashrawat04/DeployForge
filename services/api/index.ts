import 'reflect-metadata'
import { Module, Controller, All, Req, Res } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { NestFactory } from '@nestjs/core'
import type { Request, Response } from 'express'
import { createCipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { trace } from '@opentelemetry/api'
import { register, collectDefaultMetrics, Counter } from 'prom-client'
import { db, one, origin, random, equal, bind, required, tx } from '../../lib/common.ts'
import { submit, authorize, check, audit, Failure, addProject } from '../../lib/state.ts'
import { hash, revisions } from '../../lib/source.ts'
import { approved, begin, callback, webhook } from './providers.ts'
import { log } from '../../lib/common.ts'
const fixture = process.env.AUTH_MODE === 'fixture'
if (fixture && !['http://localhost:8080', 'http://localhost:8088'].includes(origin))
  throw Error('Fixture mode requires localhost')
const secure = origin.startsWith('https:') ? '; Secure' : ''
if (!fixture && !secure) throw Error('OIDC requires HTTPS')
const env = z.string().regex(/^[a-z0-9-]{1,60}$/)
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const target = z.object({ env, approve: z.boolean().optional() })
const build = target.extend({ sha, retry: z.uuid().optional() }).strict()
const undo = target.extend({ digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict()
const key = z.string().regex(/^[\w-]{8,100}$/)
const counters = new Map<string, { n: number; until: number }>()
function limit(k: string, max: number) {
  const entry = counters.get(k) ?? { n: 0, until: Date.now() + 60000 }
  if (entry.until < Date.now()) {
    entry.n = 0
    entry.until = Date.now() + 60000
  }
  counters.set(k, entry)
  check(++entry.n <= max, 429, 'Too many requests')
}
setInterval(() => {
  for (const [k, v] of counters) if (v.until < Date.now()) counters.delete(k)
}, 60000).unref()
collectDefaultMetrics()
import './metrics.ts'
const errors = new Counter({
  name: 'forge_rejected_total',
  help: 'Rejected requests',
  labelNames: ['code'],
})
const sendSession = async (req: Request, res: Response, id: string) => {
  const member = await one(db, 'select * from members where id=$1 and enabled', [id])
  check(member, 403, 'Access denied')
  const token = random(),
    csrf = random()
  const prior = await sessionUser(req)
  if (prior) await db.query('DELETE FROM sessions WHERE hash=$1', [prior.hash])
  await db.query("INSERT INTO sessions VALUES($1,$2,$3,now()+interval '1 hour')", [
    hash(token),
    member.id,
    csrf,
  ])
  res.setHeader(
    'Set-Cookie',
    'df=' + token + '; HttpOnly; SameSite=Strict; Max-Age=3600; Path=/api' + secure
  )
  return csrf
}
import { session } from '../../lib/common.ts'
const sessionUser = (req: Request) => session(req.headers.cookie)
async function workspace(user: any) {
  const projects = (
    await db.query(
      "SELECT p.*,m.name owner FROM projects p join members m on m.id=p.owner_id WHERE p.org=$1 ORDER BY p.id LIKE 'bench-%',p.id",
      [user.org]
    )
  ).rows
  const environments = (
    await db.query(
      `SELECT e.*,a.sha,a.digest,a.revision,
 (SELECT coalesce(json_agg(json_build_object('name',s.name,'rotated',s.rotated)), '[]') FROM secrets s WHERE s.env=e.id) secrets,
 (SELECT coalesce(json_agg(d), '[]') FROM domains d WHERE d.env=e.id) domains
 FROM environments e JOIN projects p ON p.id=e.project LEFT JOIN releases a ON a.id=e.active WHERE p.org=$1 AND NOT e.closed ORDER BY stage='production' DESC,stage`,
      [user.org]
    )
  ).rows
  return {
    user: { id: user.id, name: user.name, role: user.role, organization: user.organization },
    csrf: user.csrf,
    fixture,
    projects,
    environments,
    revisions: revisions.map(({ rev, sha, title }) => ({ rev, sha, title })),
    approved,
  }
}
async function handle(req: Request & { rawBody?: Buffer }, res: Response, tid: string, context: any) {
  const path = req.path,
    post = req.method === 'POST',
    body = req.body
  res.setHeader('Cache-Control', 'private, no-store')
  check(post || req.method === 'GET', 405, 'Method not allowed')
  if (!post && path === '/live') return { ok: true }
  if (!post && path === '/ready') {
    await db.query('select 1')
    return { ok: true }
  }
  if (!post && path === '/mode') return { fixture }
  if (post && path === '/webhooks/github') {
    limit('hook', 180)
    const id = await webhook(req.rawBody ?? Buffer.alloc(0), req.headers, body, tid)
    res.status(202)
    return { id }
  }
  const ide = req.headers.authorization?.startsWith('Bearer ')
  if (req.headers.origin || (post && !ide)) check(req.headers.origin === origin, 403, 'Invalid origin')
  if (post) check(req.is('application/json'), 415, 'JSON required')
  if (post && path === '/login' && fixture) {
    limit('login/' + req.ip, 200)
    const { id } = z
      .object({ id: z.enum(['owner', 'dev', 'viewer', 'guest']) })
      .strict()
      .parse(body)
    return { csrf: await sendSession(req, res, id) }
  }
  if (!post && !fixture && path === '/oidc') {
    const { state, url } = await begin()
    res.setHeader(
      'Set-Cookie',
      'flow=' + state + '; Secure; HttpOnly; SameSite=Lax; Max-Age=240; Path=/api/oidc'
    )
    return res.redirect(url)
  }
  if (!post && !fixture && path === '/oidc/callback') {
    await sendSession(req, res, await callback(req.originalUrl, req.headers.cookie ?? ''))
    return res.redirect('/')
  }
  const user = ide
    ? await one(
        db,
        'SELECT m.*,t.env FROM ide_tokens t JOIN members m ON m.id=t.member WHERE t.hash=$1 AND t.expires>now() AND m.enabled',
        [hash(req.headers.authorization!.slice(7))]
      )
    : await sessionUser(req)
  check(user, 401, 'Sign in required')
  context.user = user
  if (ide) check(post && path === '/deployments' && user.env === body?.env, 403, 'Token scope denied')
  else if (post) check(equal(user.csrf, req.header('x-csrf') ?? ''), 403, 'Invalid CSRF token')
  limit('session/' + (user.hash ?? user.id), post ? 450 : 1000)
  if (post) {
    limit('changes/' + user.org, 600)
    if (path === '/logout') {
      await db.query('DELETE FROM sessions WHERE hash=$1', [user.hash])
      await db.query('DELETE FROM ide_tokens WHERE member=$1', [user.id])
      res.setHeader('Set-Cookie', 'df=; HttpOnly; SameSite=Strict; Max-Age=0; Path=/api' + secure)
      return { ok: true }
    }
    if (path === '/deployments' || path === '/rollbacks') {
      const undoing = path === '/rollbacks'
      const input = undoing ? undo.parse(body) : build.parse(body)
      const k = key.parse(req.header('idempotency-key'))
      const id = await tx((c) => submit(c, user, input, k, undoing ? 'rollback' : 'deploy', tid))
      res.status(202)
      return { id }
    }
    if (path === '/cancellations') {
      const { id } = z.object({ id: z.uuid() }).strict().parse(body)
      return tx(async (c) => {
        const r = await one(c, 'SELECT env FROM releases WHERE id=$1', [id])
        check(r, 404, 'Unknown release')
        const e = await authorize(c, user, r.env, true)
        if (e.stage === 'production') check(e.owner_id === user.id, 403, 'Release owner required')
        const updated = await one(
          c,
          "UPDATE releases SET status='cancelled',finished=now(),lease=NULL,token=NULL WHERE id=$1 AND status IN ('queued','building','checking','switching') RETURNING id",
          [id]
        )
        if (updated) {
          await log(c, id, 'Cancelled by maintainer')
          await audit(c, user, 'cancel', tid, id)
        }
        return { id }
      })
    }
    if (path === '/imports') {
      check(user.role === 'owner', 403, 'Owner required')
      z.object({ repo: z.literal('nova-api'), branch: z.literal('main') })
        .strict()
        .parse(body)
      const id = user.org + '-nova-api'
      await tx(async (c) => {
        await addProject(c, id, user.org, user.id, user.org + '/nova-api')
        await audit(c, user, 'import', tid, id)
      })
      return { id }
    }
    if (['/settings', '/secrets', '/domains', '/ide'].includes(path)) {
      return tx(async (c) => {
        const e = await authorize(c, user, env.parse(body?.env), true)
        if (e.stage === 'production') check(e.owner_id === user.id, 403, 'Release owner required')
        await audit(c, user, path, tid, e.id)
        if (path === '/ide') {
          check(e.stage === 'preview', 403, 'Preview only')
          const token = random()
          await c.query("INSERT INTO ide_tokens VALUES($1,$2,$3,now()+interval '10 minutes')", [
            hash(token),
            user.id,
            e.id,
          ])
          return { token }
        }
        if (path === '/settings') {
          const s = z
            .object({ env, port: z.literal(3000), path: z.literal('/health'), compatible: z.boolean() })
            .strict()
            .parse(body)
          await c.query('UPDATE environments SET port=$2,path=$3,compatible=$4 WHERE id=$1', [
            e.id,
            s.port,
            s.path,
            s.compatible,
          ])
        } else if (path === '/secrets') {
          const s = z
            .object({
              env,
              name: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/),
              value: z.string().min(1).max(2048),
            })
            .strict()
            .parse(body)
          const iv = randomBytes(12)
          const cipher = createCipheriv('aes-256-gcm', Buffer.from(required('VAULT_KEY'), 'hex'), iv)
          cipher.setAAD(Buffer.from(e.id + '/' + s.name))
          const sealed = Buffer.concat([
            iv,
            cipher.update(s.value, 'utf8'),
            cipher.final(),
            cipher.getAuthTag(),
          ]).toString('base64')
          await c.query(
            'INSERT INTO secrets(env,name,cipher) VALUES($1,$2,$3) ON CONFLICT(env,name) DO UPDATE SET cipher=excluded.cipher,rotated=now()',
            [e.id, s.name, sealed]
          )
        } else {
          const d = z
            .object({
              env,
              host: z.string().regex(/^[a-z0-9][a-z0-9-]{0,50}\.test$/),
              txt: z.string().optional(),
            })
            .strict()
            .parse(body)
          if (!d.txt) {
            const inserted = await c.query(
              'INSERT INTO domains(host,env,challenge) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
              [d.host, e.id, random().slice(0, 20)]
            )
            check(inserted.rowCount, 409, 'Domain already reserved')
          } else {
            check(fixture, 403, 'DNS adapter disabled')
            const result = await c.query(
              "UPDATE domains SET verified=true,certificate='simulated' WHERE env=$1 AND host=$2 AND challenge=$3",
              [e.id, d.host, d.txt]
            )
            check(result.rowCount, 422, 'TXT value does not match')
          }
        }
        return { ok: true }
      })
    }
  } else {
    if (path === '/workspace') return workspace(user)
    if (path === '/audit') {
      check(user.role === 'owner', 403, 'Owner required')
      return (
        await db.query(
          'SELECT actor,action,trace,target,at FROM audit WHERE org=$1 ORDER BY seq DESC LIMIT 100',
          [user.org]
        )
      ).rows
    }
    if (path === '/deployments') {
      const e = await authorize(db, user, env.parse(req.query.env))
      const rows = (
        await db.query(
          `SELECT id,generation,actor,kind,parent,revision,sha,status,digest,created,started,finished,switched_at,error,trace FROM releases WHERE env=$1 ORDER BY generation DESC LIMIT 50`,
          [e.id]
        )
      ).rows
      const usage = await one(
        db,
        `SELECT count(*)::int total,count(*) FILTER(WHERE status='ready')::int success,coalesce(sum(extract(epoch FROM (coalesce(built_at,finished,now())-started))),0)::float seconds,(select coalesce(sum(bytes),0)::int from images WHERE project=$2) bytes FROM releases WHERE env=$1`,
        [e.id, e.project]
      )
      return { rows, usage }
    }
    if (path.startsWith('/deployments/')) {
      const id = z.uuid().parse(path.slice(13))
      const r = await one(
        db,
        'SELECT r.id,r.env,r.generation,r.sha,r.digest,r.revision,r.status,r.kind,r.parent,r.attempt,r.error,r.trace,r.created,r.started,r.finished,r.switched_at FROM releases r JOIN environments e ON e.id=r.env JOIN projects p ON p.id=e.project WHERE r.id=$1 AND p.org=$2',
        [id, user.org]
      )
      check(r, 404, 'Deployment not found')
      return r
    }
  }
  throw new Failure(404, 'Endpoint not found')
}
class Api {
  async request(req: Request, res: Response) {
    const span = trace.getTracer('deployforge').startSpan('api.' + req.method)
    const tid = span.isRecording() ? span.spanContext().traceId : random().slice(0, 32)
    res.setHeader('x-trace-id', tid)
    const context: any = {}
    try {
      const data = await handle(req, res, tid, context)
      if (!res.headersSent) res.json(data)
    } catch (e) {
      const status = e instanceof Failure ? e.status : e instanceof z.ZodError ? 422 : 503
      errors.inc({ code: String(status) })
      if (status === 503) console.error(JSON.stringify({ trace: tid, code: (e as any).code ?? 'internal' }))
      if ([429, 503].includes(status)) res.setHeader('Retry-After', '3')
      if (req.method === 'POST')
        await audit(db, context.user, 'denied ' + status, tid, req.path.slice(0, 80)).catch(() => {})
      res.status(status).json({
        error:
          e instanceof Failure
            ? e.message
            : status === 422
              ? 'Invalid request. Check the fields.'
              : 'Service temporarily unavailable',
        trace: tid,
      })
    } finally {
      span.end()
    }
  }
}
Controller()(Api)
Req()(Api.prototype, 'request', 0)
Res()(Api.prototype, 'request', 1)
All('{*path}')(Api.prototype, 'request', Object.getOwnPropertyDescriptor(Api.prototype, 'request')!)
class App {}
Module({ controllers: [Api] })(App)
const app = await NestFactory.create<NestExpressApplication>(App, {
  rawBody: true,
  logger: ['error', 'warn'],
})
app.useBodyParser('json', { limit: '32kb' })
app.getHttpAdapter().getInstance().disable('x-powered-by')
await app.listen(4100, bind)
import http from 'node:http'
const metrics = http
  .createServer(async (_req, res) => {
    res.setHeader('content-type', register.contentType)
    res.end(await register.metrics())
  })
  .listen(Number(process.env.METRICS_PORT ?? 9101), bind)
process.once('SIGTERM', async () => {
  metrics.close()
  disconnectCache()
  await app.close()
  await db.end()
})
