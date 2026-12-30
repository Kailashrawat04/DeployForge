import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { pull } from '../../lib/image.ts'
import { bind, equal, health, required } from '../../lib/common.ts'
const secret = required('RUNNER_SECRET')
type Slot = {
  child: ChildProcess
  port: number
  id: string
  host: string
  rev: string
  born: number
  generation: number
}
const slots = new Map<string, Slot>(),
  routes = new Map<string, Slot>()
const fence = new Map<string, number>()
// Linux exposes CPU time in nanoseconds and RSS in KiB. Never guess usage on other hosts.
async function runtime(slot?: Slot) {
  if (!slot?.child.pid || process.platform !== 'linux') return null
  try {
    const dir = '/proc/' + slot.child.pid + '/'
    const [sched, stat] = await Promise.all([
      readFile(dir + 'schedstat', 'utf8'),
      readFile(dir + 'status', 'utf8'),
    ])
    const cpu = Number(sched.trim().split(/\s+/)[0]) / 1e9
    const rss = Number(stat.match(/^VmRSS:\s+(\d+)/m)?.[1]) / 1024
    if (!Number.isFinite(cpu + rss)) return null
    return {
      seconds: Math.round(cpu * 1000) / 1000,
      mb: Math.round(rss * 10) / 10,
      at: new Date().toISOString(),
    }
  } catch {
    return null
  }
}
function stop(s?: Slot) {
  if (!s) return
  slots.delete(s.id)
  if (routes.get(s.host) === s) routes.delete(s.host)
  s.child.kill('SIGTERM')
  setTimeout(() => {
    if (s.child.exitCode === null) s.child.kill('SIGKILL')
  }, 1500).unref()
}
async function probe(s: Slot) {
  const res = await fetch('http://127.0.0.1:' + s.port + '/health', { signal: AbortSignal.timeout(1100) })
  const data = (await res.json()) as any
  return {
    ok: res.ok && data.healthy && data.revision === s.rev,
    status: res.status,
    revision: data.revision,
  }
}
async function prepare(i: any) {
  if (slots.has(i.id)) return slots.get(i.id)!
  if (slots.size >= 24) throw Error('No free slots')
  const program = await pull(i.image)
  // Run this one approved module from stdin, without inheriting any runner credentials.
  const child = spawn(
    process.execPath,
    ['--permission', '--max-old-space-size=48', '--input-type=module', '-'],
    { env: { PORT: '0' }, stdio: ['pipe', 'pipe', 'ignore'] }
  )
  child.stdin.on('error', () => {})
  child.stdin.end(program)
  const slot: Slot = {
    id: i.id,
    host: i.host,
    rev: i.rev,
    port: 0,
    child,
    born: Date.now(),
    generation: i.generation,
  }
  child.once('exit', () => {
    if (slots.get(i.id) === slot) stop(slot)
  })
  try {
    slot.port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Startup timeout')), 8000)
      child.once('error', reject)
      child.once('exit', () => reject(Error('Exited')))
      child.stdout.once('data', (data) => {
        clearTimeout(timer)
        try {
          resolve(JSON.parse(data.toString()).port)
        } catch {
          reject(Error('Startup failure'))
        }
      })
    })
    slots.set(i.id, slot)
    return slot
  } catch (e) {
    stop(slot)
    throw e
  }
}
const command = z
  .object({
    op: z.enum(['start', 'route', 'discard', 'status', 'drop']),
    host: z.string().regex(/^[a-z0-9-]+\.localhost$/),
    id: z.uuid().optional(),
    generation: z.number().int().nonnegative().optional(),
    rev: z.enum(['A', 'B', 'C']).optional(),
    image: z.any().optional(),
    monitor: z.boolean().optional(),
    expected: z.uuid().nullable().optional(),
  })
  .strict()
const admin = http
  .createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method !== 'POST' || !equal(req.headers.authorization ?? '', 'Bearer ' + secret)) {
      res.writeHead(403)
      return res.end('{}')
    }
    try {
      let body = ''
      for await (const part of req) {
        body += part
        if (body.length > 12288) throw Error()
      }
      const i = command.parse(JSON.parse(body))
      const current = routes.get(i.host)
      if (i.op === 'status')
        return res.end(
          JSON.stringify({
            runtime: await runtime(current),
            healthy:
              i.monitor && current
                ? await probe(current).then(
                    (r) => !!r.ok,
                    () => false
                  )
                : undefined,
            id: current?.id ?? null,
            generation: fence.get(i.host) ?? 0,
            slots: slots.size,
          })
        )
      if (i.op === 'start') {
        if (!i.id || !i.rev || !i.generation) throw Error()
        const slot = await prepare(i)
        const result = await probe(slot)
        if (!result.ok) stop(slot)
        return res.end(JSON.stringify(result))
      }
      const candidate = i.id ? slots.get(i.id) : undefined
      if (i.op === 'discard') {
        if (candidate && candidate.host === i.host && candidate !== current) stop(candidate)
      } else {
        if (
          !i.generation ||
          i.generation < (fence.get(i.host) ?? 0) ||
          i.expected !== (current?.id ?? null)
        )
          throw Error()
        if (i.op === 'drop') {
          stop(current)
        } else {
          if (
            !candidate ||
            candidate.host !== i.host ||
            !(await probe(candidate)).ok ||
            routes.get(i.host) !== current
          )
            throw Error()
          routes.set(i.host, candidate)
        }
        fence.set(i.host, i.generation)
      }
      res.end('{"ok":true}')
    } catch (cause) {
      console.error(
        JSON.stringify({ reason: cause instanceof Error ? cause.message.slice(0, 90) : 'Invalid input' })
      )
      res.writeHead(409)
      res.end('{"ok":false}')
    }
  })
  .listen(9090, bind)
const edge = http
  .createServer((req, res) => {
    const host = req.headers.host?.split(':')[0] ?? ''
    const target = routes.get(host)
    if (!target || req.method !== 'GET' || !['/', '/health'].includes(req.url ?? '')) {
      res.writeHead(target ? 404 : 503)
      return res.end('No healthy target')
    }
    const upstream = http.get(
      { host: '127.0.0.1', port: target.port, path: req.url, timeout: 2200 },
      (r) => {
        res.writeHead(r.statusCode ?? 502, {
          'content-type': r.headers['content-type'] ?? 'text/plain',
          'x-revision': target.rev,
          'x-release': target.id,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        r.pipe(res)
      }
    )
    upstream
      .on('timeout', () => upstream.destroy())
      .on('error', () => {
        if (!res.headersSent) res.writeHead(503)
        res.end()
      })
  })
  .listen(8182, bind)
setInterval(() => {
  for (const s of slots.values()) if (routes.get(s.host) !== s && Date.now() - s.born > 45000) stop(s)
}, 5000)
health(
  9105,
  async () => true,
  async () => {
    admin.close()
    edge.close()
    for (const s of slots.values()) stop(s)
  }
)
