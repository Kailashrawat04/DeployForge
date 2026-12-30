import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import http from 'node:http'
export const base = 'http://localhost:8080'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function login(id = 'owner', password) {
  const res = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ id, password }),
  })
  assert.equal(res.status, 200, 'Check the account password or start the disposable demo for test clients')
  const cookie = res.headers.get('set-cookie').split(';')[0]
  const csrf = (await res.json()).csrf
  const raw = (path, body, key = randomUUID(), extra = {}) =>
    fetch(base + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        cookie,
        'x-csrf': csrf,
        'content-type': 'application/json',
        origin: base,
        'idempotency-key': key,
        ...extra,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000),
    })
  const api = async (...args) => {
    const res = await raw(...args)
    const data = await res.text()
    assert(res.ok, args[0] + ' ' + res.status + ' ' + data)
    return JSON.parse(data)
  }
  const workspace = await api('/workspace')
  const sha = (rev) => workspace.revisions.find((r) => r.rev === rev).sha
  const deploy = (env, rev, extra = {}) =>
    api('/deployments', { env, sha: sha(rev), approve: true, ...extra })
  async function until(job, statuses = ['failed', 'cancelled', 'ready', 'superseded'], ms = 50000) {
    const until = Date.now() + ms
    do {
      const r = await api('/deployments/' + job.id)
      if (statuses.includes(r.status)) return r
      await sleep(250)
    } while (Date.now() < until)
    throw Error('Timed out waiting for ' + job.id)
  }
  return { api, raw, workspace, deploy, until, sha }
}
export function probe(env) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      base.replace('8080', '8181') + '/health',
      { headers: { host: env + '.localhost:8181' }, timeout: 3500 },
      (res) => {
        res.resume()
        resolve({
          status: res.statusCode,
          revision: res.headers['x-revision'],
          id: res.headers['x-release'],
        })
      }
    )
    req.on('timeout', () => req.destroy()).on('error', reject)
  })
}
