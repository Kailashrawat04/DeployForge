import { Redis } from 'ioredis'
import { Counter } from 'prom-client'
import { z } from 'zod'
import { db, one, connection } from '../../lib/common.ts'
import { hash, messages } from '../../lib/source.ts'
import { check } from '../../lib/state.ts'
import { Circuit } from '../../lib/breaker.ts'

const cache = new Redis({
  ...connection,
  host: process.env.CACHE_HOST ?? connection.host,
  password: process.env.CACHE_PASSWORD ?? connection.password,
  db: 1,
  connectTimeout: 600,
  commandTimeout: 180,
  maxRetriesPerRequest: 0,
  enableOfflineQueue: false,
})
cache.on('error', () => {})
export const disconnectCache = () => cache.disconnect()
const breaker = new Circuit()
const reads = new Counter({
  name: 'forge_cache_reads_total',
  help: 'Usage cache reads',
  labelNames: ['result'],
})
// PostgreSQL enforces the same window on every replica, even when cache or queue is down.
export async function limit(key: string, max: number) {
  const hit = await one(
    db,
    `INSERT INTO request_limits VALUES ($1,now()+interval '60 seconds',1)
 ON CONFLICT(bucket) DO UPDATE SET
 hits=CASE WHEN request_limits.expires<=now() THEN 1 ELSE request_limits.hits+1 END,
 expires=CASE WHEN request_limits.expires<=now() THEN excluded.expires ELSE request_limits.expires END
 RETURNING hits,ceil(extract(epoch FROM expires-now()))::int seconds`,
    [hash(key)]
  )
  check(hit.hits <= max, 429, 'Too many requests')
}
async function usage(e: any) {
  const key =
    'df:usage:' +
    hash(JSON.stringify([process.env.PGDATABASE, e.org, e.project, e.id, e.desired, e.observed]))
  try {
    const raw = await breaker.run(() => cache.get(key))
    if (raw) {
      const stats = z
        .object({ total: z.number(), success: z.number(), seconds: z.number(), bytes: z.number() })
        .parse(JSON.parse(raw))
      reads.inc({ result: 'hit' })
      return stats
    }
    reads.inc({ result: 'miss' })
  } catch {
    reads.inc({ result: 'bypass' })
  }
  const stats = await one(
    db,
    `SELECT count(*)::int total,count(*) FILTER(WHERE status='ready')::int success,
 coalesce(sum(extract(epoch FROM (coalesce(built_at,finished,now())-started))),0)::float seconds,
 (select coalesce(sum(bytes),0)::float from images WHERE project=$2) bytes FROM releases WHERE env=$1`,
    [e.id, e.project]
  )
  await breaker.run(() => cache.set(key, JSON.stringify(stats), 'EX', 4)).catch(() => {})
  return stats
}
const pageSize = z.coerce.number().int().min(1).max(50).default(20)
const cursor = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/)
  .optional()
export async function history(e: any, query: unknown) {
  const { limit, before, q } = z
    .object({ limit: pageSize, before: cursor, q: z.string().trim().max(100).default('') })
    .parse(query)
  const [result, stats] = await Promise.all([
    db.query(
      `SELECT id,generation,actor,kind,parent,revision,sha,status,digest,created,started,finished,switched_at,error,trace
 FROM releases WHERE env=$1 AND ($2::bigint IS NULL OR generation<$2)
 AND ($3='' OR strpos(lower(concat_ws(' ',status,sha,revision,actor,kind,
 CASE WHEN kind='rollback' THEN 'Rollback to revision '||revision ELSE ($4::jsonb)->>revision END)),lower($3))>0)
 ORDER BY generation DESC LIMIT $5`,
      [e.id, before, q, JSON.stringify(messages), limit + 1]
    ),
    usage(e),
  ])
  const rows = result.rows.slice(0, limit)
  return { rows, usage: stats, next: result.rows.length > limit ? String(rows.at(-1).generation) : null }
}
export async function auditPage(org: string, query: unknown) {
  const { limit, before } = z.object({ limit: pageSize, before: cursor }).parse(query)
  const result = await db.query(
    'SELECT seq,actor,action,trace,target,at FROM audit WHERE org=$1 AND ($2::bigint IS NULL OR seq<$2) ORDER BY seq DESC LIMIT $3',
    [org, before, limit + 1]
  )
  const rows = result.rows.slice(0, limit)
  return { rows, next: result.rows.length > limit ? rows.at(-1).seq : null }
}
