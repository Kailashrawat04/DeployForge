import { migrate, service, ready, shutdown } from './supervisor.mjs'
migrate()
for (const name of ['caddy', 'api', 'logs', 'worker', 'dispatcher', 'runner', 'controller', 'web'])
  service(name).once('exit', (code) => {
    if (code) shutdown()
  })
await Promise.all([4100, 9106, 9102, 9103, 9104, 9105].map((p) => ready(p)))
console.log('Local console at http://localhost:8080')
