import pg from 'pg'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { collectDefaultMetrics, register } from 'prom-client'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
export const config = process.env
if (config.OTEL_EXPORTER_OTLP_ENDPOINT)
  new NodeTracerProvider({ spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())] }).register()
export const bind = config.BIND ?? '127.0.0.1'
export const origin = config.ORIGIN ?? 'http://localhost:8080'
export function required(name: string) {
  if (!config[name]) throw Error('Missing ' + name)
  return config[name]!
}
export const random = () => randomBytes(32).toString('hex')
export function equal(a: string, b: string) {
  return (
    !!a && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
  )
}
export const db = new pg.Pool({
  max: 16,
  connectionTimeoutMillis: 2500,
  statement_timeout: 4500,
  idle_in_transaction_session_timeout: 22000,
})
db.on('error', (e) => console.warn('database connection lost', e.name))
export type DB = Pick<pg.PoolClient, 'query'>
export async function tx<T>(run: (c: pg.PoolClient) => Promise<T>) {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const val = await run(c)
    await c.query('COMMIT')
    return val
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}
export async function one(c: DB, q: string, args: unknown[] = []) {
  return (await c.query(q, args)).rows[0]
}
export function clean(line: string) {
  return line
    .replace(
      /(authorization:\s*bearer|bearer|password|token|secret|api[_-]?key)[\s=:]+[^\s]+/gi,
      '[redacted]'
    )
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, '[email]')
    .replace(/(gh[pousr]_\w+|sk-[\w-]{10,})/g, '[redacted]')
    .slice(0, 600)
}
export async function log(c: DB, job: string, line: string) {
  await c.query('INSERT INTO events(job,line) VALUES($1,$2)', [job, clean(line)])
}
export const connection = {
  host: config.REDIS_HOST ?? '127.0.0.1',
  port: Number(config.REDIS_PORT ?? 6379),
  password: config.REDIS_PASSWORD || undefined,
  connectTimeout: 3000,
  maxRetriesPerRequest: null,
}
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const appHost = (env: string) => env + '.localhost'
export const appURL = (host: string) => 'http://' + host + ':8181'
export async function session(cookie: string | undefined) {
  const sid = cookie?.match(/(?:^|; *)df=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (!sid) return null
  const { createHash } = await import('node:crypto')
  return one(
    db,
    'SELECT m.*,s.hash,s.csrf,o.name organization,a.version avatar FROM sessions s LEFT JOIN avatars a ON a.member=s.member JOIN members m ON m.id=s.member JOIN organizations o ON o.id=m.org WHERE s.hash=$1 AND s.expires>now() AND m.enabled',
    [
      createHash('sha256')
        .update((config.AUTH_MODE ?? 'password') + ':' + sid)
        .digest('hex'),
    ]
  )
}
export function health(
  port: number,
  ready: () => Promise<unknown> = () => db.query('SELECT 1'),
  beforeExit?: () => Promise<unknown>
) {
  collectDefaultMetrics()
  const server = http
    .createServer(async (req, res) => {
      try {
        if (req.url === '/metrics') {
          res.setHeader('content-type', register.contentType)
          return res.end(await register.metrics())
        }
        if (req.url === '/ready') await ready()
        else if (req.url !== '/live') res.statusCode = 404
        res.end('ok')
      } catch {
        res.writeHead(503)
        res.end('unavailable')
      }
    })
    .listen(port, bind)
  const stop = async () => {
    server.close()
    setTimeout(() => process.exit(1), 13000).unref()
    let failed = false
    try {
      await beforeExit?.()
    } catch (reason) {
      failed = true
      console.warn('Shutdown dependency unavailable', (reason as Error).name)
    }
    await db.end()
    process.exit(failed ? 1 : 0)
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
