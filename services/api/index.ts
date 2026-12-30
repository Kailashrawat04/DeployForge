import 'reflect-metadata'
import { Module, Controller, All, Req, Res } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { NestFactory } from '@nestjs/core'
import type { Request, Response } from 'express'
import { createCipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { trace, SpanStatusCode } from '@opentelemetry/api'
import { register, collectDefaultMetrics, Counter, Histogram } from 'prom-client'
import { db, one, origin, random, equal, bind, required, tx } from '../../lib/common.ts'
import { submit, authorize, check, audit, Failure, addProject } from '../../lib/state.ts'
import { hash, revisions } from '../../lib/source.ts'
import { approved, begin, callback, webhook } from './providers.ts'
import { log } from '../../lib/common.ts'
import { verifyPassword } from '../../lib/password.ts'
import { auditPage, history, limit, disconnectCache } from './reads.ts'
import { avatar } from './avatar.ts'
const authMode = z.enum(['fixture', 'password', 'oidc']).parse(process.env.AUTH_MODE)
const fixture = authMode === 'fixture'
const passwordMode = authMode === 'password'
if (fixture && !['http://localhost:8080', 'http://localhost:8088'].includes(origin))
  throw Error('Fixture mode requires localhost')
if (!fixture && !origin.startsWith('https:') && !(passwordMode && origin === 'http://localhost:8080'))
  throw Error('HTTPS required')
const secure = fixture ? '' : '; Secure'
const env = z.string().regex(/^[a-z0-9-]{1,60}$/)
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const target = z.object({ env, approve: z.boolean().optional() })
const build = target.extend({ sha, retry: z.uuid().optional() }).strict()
const undo = target.extend({ digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict()
const key = z.string().regex(/^[\w-]{8,100}$/)
const latency = new Histogram({
  name: 'forge_api_request_duration_seconds',
  help: 'API wall time excluding health checks',
  labelNames: ['route', 'method'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 2, 5, 10],
})
function routeOf(path: string) {
  if (/^\/deployments\/[a-f0-9-]{36}$/.test(path)) return '/deployments/:id'
  return [
    '/live',
    '/ready',
    '/mode',
    '/workspace',
    '/avatar',
    '/audit',
    '/login',
    '/logout',
    '/webhooks/github',
    '/oidc',
    '/oidc/callback',
    '/deployments',
    '/rollbacks',
    '/cancellations',
    '/imports',
    '/settings',
    '/secrets',
    '/domains',
    '/ide',
  ].includes(path)
    ? path
    : 'other'
}
collectDefaultMetrics()
import './metrics.ts'
const errors = new Counter({
  name: 'forge_rejected_total',
  help: 'Rejected requests',
  labelNames: ['code'],
})
const sendSession = async (req: Request, res: Response, id: string, seenHash?: string) => {
  const token = random(),
    csrf = random()
  const prior = await sessionUser(req)
  await tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('account/'||$1))", [id])
    if (passwordMode) {
      const current = await one(c, 'SELECT password_hash FROM credentials WHERE member=$1', [id])
      check(current && current.password_hash === seenHash, 401, 'Invalid account or password')
    }
    check(await one(c, 'select id from members where id=$1 and enabled', [id]), 403, 'Access denied')
    if (prior) await c.query('DELETE FROM sessions WHERE hash=$1', [prior.hash])
    await c.query("INSERT INTO sessions VALUES($1,$2,$3,now()+interval '1 hour')", [
      hash(authMode + ':' + token),
      id,
      csrf,
    ])
  })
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
      `WITH visible AS MATERIALIZED (
 SELECT e.*,a.sha,a.digest,a.revision FROM environments e JOIN projects p ON p.id=e.project
 LEFT JOIN releases a ON a.id=e.active WHERE p.org=$1 AND NOT e.closed
 ), names AS (
 SELECT s.env,json_agg(json_build_object('name',s.name,'rotated',s.rotated) ORDER BY s.name) names
 FROM secrets s JOIN visible v ON s.env=v.id GROUP BY s.env
 ), hosts AS (
 SELECT d.env,json_agg(CASE WHEN $2='viewer' OR ($2='maintainer' AND v.stage='production') THEN to_jsonb(d)-'challenge' ELSE to_jsonb(d) END ORDER BY d.host) hosts FROM domains d JOIN visible v ON d.env=v.id GROUP BY d.env
 )
 SELECT v.*,coalesce(n.names,'[]') secrets,coalesce(h.hosts,'[]') domains
 FROM visible v LEFT JOIN names n ON n.env=v.id LEFT JOIN hosts h ON h.env=v.id
 ORDER BY v.stage='production' DESC,v.stage,v.id`,
      [user.org, user.role]
    )
  ).rows
  return {
    user: {
      id: user.id,
      name: user.name,
      avatar: user.avatar,
      role: user.role,
      organization: user.organization,
    },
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
  if (!post && path === '/mode') return { fixture, authMode }
  if (post && path === '/webhooks/github') {
    await limit('hook', 180)
    const id = await webhook(req.rawBody ?? Buffer.alloc(0), req.headers, body, tid, context.span)
    res.status(202)
    return { id }
  }
  const ide = req.headers.authorization?.startsWith('Bearer ')
  if (req.headers.origin || (post && !ide)) check(req.headers.origin === origin, 403, 'Invalid origin')
  if (post) check(req.is('application/json'), 415, 'JSON required')
  if (post && path === '/login' && (fixture || passwordMode)) {
    await limit('login/' + req.ip, fixture ? 200 : 40)
    const { id, password } = z
      .object({ id: z.enum(['owner', 'dev', 'viewer', 'guest']), password: z.string().max(256).optional() })
      .strict()
      .parse(body)
    if (passwordMode) {
      await limit('password/' + id, 8)
      const rec = await one(db, 'SELECT password_hash FROM credentials WHERE member=$1', [id])
      check(await verifyPassword(password ?? '', rec?.password_hash), 401, 'Invalid account or password')
      return { csrf: await sendSession(req, res, id, rec.password_hash) }
    }
    return { csrf: await sendSession(req, res, id) }
  }
  if (!post && authMode === 'oidc' && path === '/oidc') {
    const { state, url } = await begin()
    res.setHeader(
      'Set-Cookie',
      'flow=' + state + '; Secure; HttpOnly; SameSite=Lax; Max-Age=240; Path=/api/oidc'
    )
    return res.redirect(url)
  }
  if (!post && authMode === 'oidc' && path === '/oidc/callback') {
    await sendSession(req, res, await callback(req.originalUrl, req.headers.cookie ?? ''))
    return res.redirect('/')
  }
  const user = ide
    ? await one(
        db,
        'SELECT m.*,t.env FROM ide_tokens t JOIN members m ON m.id=t.member WHERE t.hash=$1 AND t.expires>now() AND m.enabled',
        [hash(authMode + ':' + req.headers.authorization!.slice(7))]
      )
    : await sessionUser(req)
  check(user, 401, 'Sign in required')
  context.user = user
  if (ide) check(post && path === '/deployments' && user.env === body?.env, 403, 'Token scope denied')
  else if (post) check(equal(user.csrf, req.header('x-csrf') ?? ''), 403, 'Invalid CSRF token')
  await limit('session/' + (post ? 'write/' : 'read/') + (user.hash ?? user.id), post ? 450 : 1000)
  if (post) {
    await limit('changes/' + user.org, 600)
    if (path === '/avatar') {
      await limit('photo/' + user.id, 12)
      return avatar(user.id, body)
    }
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
      const id = await tx((c) =>
        submit(c, user, input, k, undoing ? 'rollback' : 'deploy', tid, context.span)
      )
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
            hash(authMode + ':' + token),
            user.id,
            e.id,
          ])
          return { token }
        }
        if (path === '/settings') {
          const s = z
            .object({
              env,
              port: z.literal(3000),
              path: z.literal('/health'),
              compatible: z.boolean(),
              autoRollback: z.boolean().optional(),
            })
            .strict()
            .parse(body)
          await c.query(
            'UPDATE environments SET port=$2,path=$3,compatible=$4,auto_rollback=coalesce($5,auto_rollback) WHERE id=$1',
            [e.id, s.port, s.path, s.compatible, s.autoRollback]
          )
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
            check(fixture || passwordMode, 403, 'DNS adapter disabled')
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
    if (path === '/avatar') {
      const version = z.uuid().parse(req.query.v)
      const found = await one(db, 'select photo from avatars where member=$1 and version=$2', [
        user.id,
        version,
      ])
      check(found, 404, 'Photo unavailable')
      res.type('image/webp').send(found.photo)
      return
    }
    if (path === '/audit') {
      check(user.role === 'owner', 403, 'Owner required')
      return auditPage(user.org, req.query)
    }
    if (path === '/deployments')
      return history(await authorize(db, user, env.parse(req.query.env)), req.query)
    if (path.startsWith('/deployments/')) {
      const id = z.uuid().parse(path.slice(13))
      const r = await one(
        db,
        'SELECT r.id,r.env,r.actor,r.generation,r.sha,r.digest,r.revision,r.status,r.kind,r.parent,r.attempt,r.error,r.trace,r.created,r.started,r.finished,r.switched_at FROM releases r JOIN environments e ON e.id=r.env JOIN projects p ON p.id=e.project WHERE r.id=$1 AND p.org=$2',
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
    const route = routeOf(req.path)
    const method = ['POST', 'GET'].includes(req.method) ? req.method : 'OTHER'
    const started = performance.now()
    const span = trace.getTracer('deployforge').startSpan(method + ' ' + route, {
      attributes: { 'http.route': route, 'http.request.method': method },
    })
    const tid = span.isRecording() ? span.spanContext().traceId : random().slice(0, 32)
    res.setHeader('x-trace-id', tid)
    const timer = setTimeout(() => {
      if (!res.headersSent) res.status(504).json({ error: 'Request timed out', trace: tid })
    }, 9000)
    res.once('finish', () => {
      clearTimeout(timer)
      span.setAttribute('http.response.status_code', res.statusCode)
      if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
      span.end()
      if (route === '/ready' || route === '/live') return
      const ms = performance.now() - started
      latency.observe({ route, method }, ms / 1000)
      console.info(
        JSON.stringify({
          at: new Date().toISOString(),
          service: 'api',
          trace: tid,
          method,
          route,
          status: res.statusCode,
          durationMs: Math.round(ms * 100) / 100,
        })
      )
    })
    res.once('close', () => {
      clearTimeout(timer)
      if (!res.writableFinished) span.end()
    })
    const context: any = { span: span.isRecording() ? span.spanContext().spanId : undefined }
    try {
      const data = await handle(req, res, tid, context)
      if (!res.headersSent) res.json(data)
    } catch (e) {
      const status = e instanceof Failure ? e.status : e instanceof z.ZodError ? 422 : 503
      errors.inc({ code: String(status) })
      if (status === 503) console.error(JSON.stringify({ trace: tid, code: (e as any).code ?? 'internal' }))
      if (!res.headersSent && [429, 503].includes(status))
        res.setHeader('Retry-After', status === 429 ? '60' : '3')
      if (req.method === 'POST' && status !== 429)
        await audit(db, context.user, 'denied ' + status, tid, route).catch(() => {})
      if (!res.headersSent)
        res.status(status).json({
          error:
            e instanceof Failure
              ? e.message
              : status === 422
                ? 'Invalid request. Check the fields.'
                : 'Service temporarily unavailable',
          trace: tid,
        })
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
const server = await app.listen(Number(process.env.API_PORT ?? 4100), bind)
server.requestTimeout = 12000
server.headersTimeout = 8000
server.keepAliveTimeout = 5000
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
