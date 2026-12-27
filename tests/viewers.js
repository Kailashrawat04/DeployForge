import http from 'k6/http'
import { check, sleep } from 'k6'
import { Counter, Trend } from 'k6/metrics'
const base = 'http://localhost:8080/api'
const latency = new Trend('read_ms', true),
  violations = new Counter('invalid_events')
export const options = {
  vus: Number(__ENV.VIEWERS || 100),
  duration: __ENV.DURATION || '10m',
  noCookiesReset: true,
  summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    read_ms: ['p(95)<400'],
    http_req_failed: ['rate<0.01'],
    invalid_events: ['count==0'],
    checks: ['rate>0.99'],
  },
}
let id,
  after = 0
export default function () {
  if (!id) {
    sleep(Math.random() * 4)
    const login = http.post(base + '/login', JSON.stringify({ id: 'viewer' }), {
      headers: { Origin: 'http://localhost:8080', 'Content-Type': 'application/json' },
    })
    if (!check(login, { authenticated: (r) => r.status === 200 })) {
      sleep(15)
      return
    }
    const jobs = http.get(base + '/deployments?env=orbit-api-production')
    if (jobs.status !== 200) return
    const ready = jobs.json().rows.find((r) => r.status === 'ready')
    if (!ready) return
    id = ready.id
  }
  const r = http.get(base + '/deployments/' + id, { timeout: '5s', tags: { name: 'status' } })
  latency.add(r.timings.duration)
  check(r, { 'status ok': (r) => r.status === 200 && r.json().id === id })
  const stream = http.get(base + '/deployments/' + id + '/events?after=' + after, {
    timeout: '5s',
    tags: { name: 'stream' },
  })
  const ok = stream.status === 200 && stream.body.includes('event: done')
  if (ok)
    for (const line of stream.body.split('\n'))
      if (line.startsWith('id: ')) {
        const seq = Number(line.slice(4))
        violations.add(seq <= after ? 1 : 0)
        after = seq
      }
  check(stream, { 'stream complete': () => ok })
  if (__ITER % 8 === 7) after = 0
  sleep(2 + Math.random())
}
