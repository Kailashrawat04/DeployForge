import { createHmac } from 'node:crypto'
import * as oidc from 'openid-client'
import { z } from 'zod'
import { db, equal, one, origin, random, required, tx } from '../../lib/common.ts'
import { check, addEnv, submit } from '../../lib/state.ts'
import { revisions, detect, hash } from '../../lib/source.ts'
export const approved = [
  { id: 'nova-api', files: ['app.ts'], deps: {} },
  { id: 'studio-web', files: ['package.json'], deps: { react: true } },
  { id: 'notes', files: ['package.json'], deps: { next: true } },
  { id: 'insights', files: ['requirements.txt'], deps: {} },
].map((r) => ({
  id: r.id,
  branch: 'main',
  framework: detect(r.files, r.deps),
  enabled: r.id === 'nova-api',
}))
export async function webhook(
  raw: Buffer,
  headers: any,
  data: unknown,
  trace: string,
  parentSpan?: string
) {
  const signature = 'sha256=' + createHmac('sha256', required('WEBHOOK_SECRET')).update(raw).digest('hex')
  check(equal(signature, headers['x-hub-signature-256'] ?? ''), 401, 'Invalid signature')
  const delivery = z
    .string()
    .regex(/^[\w-]{8,80}$/)
    .parse(headers['x-github-delivery'])
  const type = z.enum(['push', 'pull_request']).parse(headers['x-github-event'])
  const base = z
    .object({
      installation: z.object({ id: z.number().int() }),
      repository: z.object({ full_name: z.string() }),
    })
    .parse(data)
  const fingerprint = hash(Buffer.concat([Buffer.from(type), raw]))
  return tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['delivery/' + delivery])
    const previous = await one(c, 'SELECT * FROM deliveries WHERE id=$1', [delivery])
    if (previous) {
      check(previous.request === fingerprint, 409, 'Delivery data changed')
      return previous.job
    }
    const p = await one(c, 'SELECT * FROM projects WHERE repo=$1 AND installation=$2', [
      base.repository.full_name,
      base.installation.id,
    ])
    check(p, 403, 'Repository not installed')
    let job = null,
      sha,
      env = p.id + '-preview',
      close = false
    if (type === 'push') {
      sha = z.object({ ref: z.literal('refs/heads/main'), after: z.string() }).parse(data).after
    } else {
      const pr = z
        .object({
          action: z.enum(['opened', 'synchronize', 'closed']),
          number: z.number().int().positive().max(999999),
          pull_request: z.object({
            base: z.object({ ref: z.literal('main') }),
            head: z.object({
              repo: z.object({ full_name: z.literal(p.repo), fork: z.literal(false) }),
              sha: z.string(),
            }),
          }),
        })
        .parse(data)
      sha = pr.pull_request.head.sha
      env = await addEnv(c, p.id, 'pr-' + pr.number)
      close = pr.action === 'closed'
    }
    check(
      revisions.some((x) => x.sha === sha),
      403,
      'Commit not reviewed'
    )
    if (close) {
      await c.query('update environments set closed=true,desired=desired+1 where id=$1 AND NOT closed', [
        env,
      ])
    } else {
      job = await submit(
        c,
        { org: p.org, id: 'github', role: 'maintainer' },
        { env, sha },
        env + '/' + sha,
        type === 'push' ? 'push' : 'pr',
        trace,
        parentSpan
      )
    }
    await c.query('INSERT INTO deliveries VALUES($1,$2,$3)', [delivery, fingerprint, job])
    return job
  })
}
const redirect = origin + '/api/oidc/callback'
async function provider() {
  return oidc.discovery(
    new URL(required('OIDC_ISSUER')),
    required('OIDC_CLIENT_ID'),
    required('OIDC_CLIENT_SECRET'),
    undefined,
    { timeout: 6 }
  )
}
export async function begin() {
  const state = random(),
    verifier = oidc.randomPKCECodeVerifier()
  await db.query("insert into login_flow values($1,$2,now()+interval '4 minutes')", [state, verifier])
  return {
    state,
    url: oidc.buildAuthorizationUrl(await provider(), {
      redirect_uri: redirect,
      scope: 'openid',
      state,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    }).href,
  }
}
export async function callback(url: string, cookie: string) {
  const target = new URL('/api' + url, origin)
  const state = target.searchParams.get('state') ?? ''
  check(equal(state, cookie.match(/(?:^|; *)flow=(\w+)/)?.[1] ?? ''), 403, 'Invalid state')
  const flow = await one(db, 'DELETE FROM login_flow WHERE state=$1 AND expires>now() RETURNING verifier', [
    state,
  ])
  check(flow, 403, 'Flow expired')
  const result = await oidc.authorizationCodeGrant(await provider(), target, {
    pkceCodeVerifier: flow.verifier,
    expectedState: state,
  })
  const claims = result.claims()
  check(claims && Array.isArray(claims.amr) && claims.amr.includes('mfa'), 403, 'MFA required')
  const map = new Map(Object.entries(JSON.parse(required('OIDC_MEMBERS'))))
  return z.string().parse(map.get(claims.sub))
}
