import { randomUUID } from 'node:crypto'
import { one, log, appHost, random, type DB } from './common.ts'
import { hash, revisions } from './source.ts'
export class Failure extends Error {
  status: number
  constructor(status: number, msg: string) {
    super(msg)
    this.status = status
  }
}
export function check(ok: unknown, status: number, msg: string): asserts ok {
  if (!ok) throw new Failure(status, msg)
}
export async function addProject(c: DB, id: string, org: string, owner: string, repo: string) {
  await c.query("INSERT INTO projects VALUES($1,$2,$3,$4,$5,'Node.js') ON CONFLICT DO NOTHING", [
    id,
    org,
    repo,
    org === 'north' ? 101 : 202,
    owner,
  ])
  for (const stage of ['production', 'preview']) await addEnv(c, id, stage)
}
export async function addEnv(c: DB, id: string, stage: string) {
  const env = id + '-' + stage
  await c.query(
    "INSERT INTO environments(id,project,stage,host,expires) VALUES($1,$2,$3,$4,CASE WHEN $3 LIKE 'pr-%' THEN now()+interval '1 day' END) ON CONFLICT DO NOTHING",
    [env, id, stage, appHost(env)]
  )
  return env
}
export async function authorize(c: DB, user: any, env: string, write = false) {
  const e = await one(
    c,
    'SELECT e.*,p.owner_id,p.org FROM environments e JOIN projects p ON p.id=e.project WHERE e.id=$1 AND p.org=$2 AND NOT e.closed' +
      (write ? ' FOR UPDATE OF e' : ''),
    [env, user.org]
  )
  check(e, 404, 'Environment not found')
  if (write) check(['owner', 'maintainer'].includes(user.role), 403, 'Maintainer access required')
  return e
}
export async function audit(c: DB, user: any, action: string, trace: string, target: string) {
  await c.query('INSERT INTO audit(org,actor,action,trace,target) VALUES($1,$2,$3,$4,$5)', [
    user?.org,
    user?.id,
    action,
    trace,
    target,
  ])
}
export type Action = { env: string; sha?: string; digest?: string; approve?: boolean; retry?: string }
export async function submit(
  c: DB,
  user: any,
  body: Action,
  key: string,
  kind = 'deploy',
  trace = random().slice(0, 32),
  parentSpan?: string
) {
  const e = await authorize(c, user, body.env, true)
  if (e.stage === 'production')
    check(
      user.id === e.owner_id && body.approve === true,
      403,
      'Production requires release owner approval'
    )
  check(!e.expires || e.expires > new Date(), 409, 'Preview expired')
  const scope = [user.org, user.id, kind].join('/')
  const request = hash(JSON.stringify(body))
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope + key])
  const prev = await one(c, 'SELECT * FROM retries WHERE scope=$1 AND key=$2', [scope, key])
  if (prev) {
    check(request === prev.request, 409, 'Idempotency key reused with different input')
    return prev.job
  }
  let parent = null,
    sha = body.sha
  if (kind === 'rollback') {
    check(e.compatible, 409, 'Database compatibility check failed')
    parent = await one(
      c,
      "SELECT * FROM releases WHERE env=$1 AND digest=$2 AND status='ready' ORDER BY generation DESC LIMIT 1",
      [e.id, body.digest]
    )
    check(parent, 409, 'Retained healthy image required')
    sha = parent.sha
  } else if (body.retry) {
    parent = await one(
      c,
      "SELECT * FROM releases WHERE env=$1 AND id=$2 AND status IN ('failed','cancelled','superseded') AND kind!='rollback'",
      [e.id, body.retry]
    )
    check(parent && parent.sha === sha, 409, 'Invalid retry target')
    kind = 'retry'
  }
  const revision = revisions.find((x) => x.sha === sha)
  check(revision && e.path === '/health' && e.port === 3000, 422, 'Commit or preset is not approved')
  await c.query('SELECT pg_advisory_xact_lock(4162)')
  const usage = await one(
    c,
    "SELECT count(*) total,count(*) FILTER(WHERE p.org=$1) tenant,count(*) FILTER(WHERE actor=$2) personal FROM releases r JOIN environments e ON r.env=e.id JOIN projects p ON p.id=e.project WHERE r.status IN ('queued','building','checking','switching')",
    [user.org, user.id]
  )
  check(+usage.total < 150 && +usage.tenant < 120 && +usage.personal < 105, 429, 'Deployment queue full')
  const id = randomUUID(),
    generation = e.desired + 1
  await c.query('UPDATE environments SET desired=$2 WHERE id=$1', [e.id, generation])
  await c.query(
    'INSERT INTO releases(id,env,generation,actor,kind,parent,revision,sha,status,digest,trace,parent_span) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [
      id,
      e.id,
      generation,
      user.id,
      kind,
      parent?.id,
      revision.rev,
      sha,
      kind === 'rollback' ? 'checking' : 'queued',
      body.digest,
      trace,
      parentSpan,
    ]
  )
  if (kind !== 'rollback') await c.query('INSERT INTO outbox(job) VALUES($1)', [id])
  await c.query('INSERT INTO retries VALUES($1,$2,$3,$4)', [scope, key, request, id])
  await log(
    c,
    id,
    kind === 'rollback'
      ? 'Restoring retained image. Build skipped.'
      : 'Queued revision ' + revision.rev + ' · generation ' + generation
  )
  await audit(c, user, kind, trace, id)
  return id
}
