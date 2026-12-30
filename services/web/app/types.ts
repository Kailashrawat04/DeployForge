export type Project = { id: string; repo: string; owner: string; framework: string }
export type Stage = {
  id: string
  stage: string
  project: string
  runtime?: { seconds: number; mb: number; at: string }
  active: string
  host: string
  health: string
  observed: number
  desired: number
  compatible: boolean
  auto_rollback: boolean
  revision: string
  digest: string
  sha: string
  switched_at: string
  expires: string
  secrets: { name: string; rotated: string }[]
  domains: { host: string; verified: boolean; certificate: string; challenge: string }[]
}
export type Release = {
  id: string
  actor: string
  sha: string
  revision: string
  generation: number
  kind: string
  status: string
  created: string
  started: string
  finished: string
  switched_at: string
  digest: string
  error: string
  trace: string
  parent: string
}
export type Workspace = {
  user: { avatar?: string; id: string; name: string; role: string; organization: string }
  csrf: string
  fixture: boolean
  projects: Project[]
  environments: Stage[]
  revisions: { sha: string; title: string; rev: string }[]
  approved: { id: string; enabled: boolean; framework: string }[]
}
export type History = {
  rows: Release[]
  next?: string | null
  usage: { seconds: number; bytes: number; success: number; total: number }
}
export type Audit = {
  seq: string
  at: string
  actor: string
  action: string
  target: string
  trace: string
}
export const short = (v: string) => v?.slice(0, 7)
export const when = (v: string) =>
  v
    ? new Date(v).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      })
    : '—'
export function ago(v: string) {
  const s = (Date.now() - Date.parse(v)) / 1000
  if (s < 60) return 'Just now'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  return Math.floor(s / 86400) + 'd ago'
}
export function duration(r: Release) {
  const ms = Date.parse(r.finished) - Date.parse(r.created)
  if (!r.finished) return '—'
  if (ms > 3600000) return (ms / 3600000).toFixed(1) + 'h'
  if (ms > 60000) return (ms / 60000).toFixed(1) + 'm'
  return (ms / 1000).toFixed(1) + 's'
}
export function pending(r: Release) {
  return ['building', 'queued', 'checking', 'switching'].includes(r.status)
}
export async function request(path: string, body?: object, csrf?: string) {
  const r = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF': csrf ?? '',
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw Error(data?.error ?? 'Control plane unavailable. Reconnecting…')
  return data
}
