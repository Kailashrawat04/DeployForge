import { spawn, execFileSync } from 'node:child_process'
import { loadEnvFile } from 'node:process'
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import './setup.mjs'
loadEnvFile('.env')
const settings = process.env
const common = {
  PATH: settings.PATH,
  HOME: settings.HOME,
  TEMP: settings.TEMP,
  TMP: settings.TMP,
  SystemRoot: settings.SystemRoot,
  NO_PROXY: '127.0.0.1,localhost,.localhost',
  NEXT_TELEMETRY_DISABLED: '1',
}
const children = new Set()
export function migrate() {
  const admin = {
    ...settings,
    PGUSER: settings.PGUSER ?? 'forge',
    PGDATABASE: settings.PGDATABASE ?? 'forge',
    PGHOST: settings.PGHOST ?? '127.0.0.1',
    PGPASSWORD: settings.PGPASSWORD ?? settings.POSTGRES_PASSWORD,
  }
  for (const task of ['migrate', 'seed'])
    execFileSync(process.execPath, ['scripts/' + task + '.ts'], { env: admin, stdio: 'inherit' })
}
const extra = {
  worker: ['REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD', 'REGISTRY', 'SIGN_KEY', 'SCAN_MODE', 'CLAM_HOST'],
  dispatcher: ['REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD'],
  runner: ['VERIFY_KEY', 'RUNNER_SECRET', 'REGISTRY'],
  api: ['WEBHOOK_SECRET', 'VAULT_KEY', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD'],
  controller: ['VERIFY_KEY', 'RUNNER_SECRET', 'RUNNER', 'EDGE_HOST'],
}
export function service(name, opts = {}) {
  const env = { ...common }
  if (!['web', 'runner', 'caddy'].includes(name)) {
    Object.assign(env, {
      PGUSER: 'df_' + name,
      PGPASSWORD: settings[name.toUpperCase() + '_PASSWORD'],
      PGDATABASE: settings.PGDATABASE ?? 'forge',
      PGHOST: settings.PGHOST ?? '127.0.0.1',
      PGPORT: settings.PGPORT ?? '5432',
    })
  }
  if (name === 'api' || name === 'logs') env.AUTH_MODE = settings.AUTH_MODE ?? 'password'
  for (const key of extra[name] ?? []) if (settings[key]) env[key] = settings[key]
  const next = existsSync('services/web/.next/BUILD_ID')
    ? ['services/web/server.mjs']
    : ['node_modules/next/dist/bin/next', 'dev', 'services/web', '-H', '127.0.0.1', '-p', '3000']
  const caddy = name === 'caddy'
  const args = caddy
    ? ['run', '--config', 'infra/Caddyfile']
    : name === 'web'
      ? next
      : ['services/' + name + '/index.ts']
  const child = spawn(caddy ? 'caddy' : process.execPath, args, {
    env: { ...env, ...opts },
    stdio: 'inherit',
  })
  children.add(child)
  child.on('exit', () => children.delete(child))
  return child
}
export async function ready(port, path = '/ready') {
  for (let i = 0; i < 180; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + path, { signal: AbortSignal.timeout(1600) })
      if (response.ok) return
    } catch {}
    await sleep(500)
  }
  throw Error('Service timeout ' + port)
}
export function shutdown() {
  for (const c of children) c.kill()
}
process.once('exit', shutdown)
for (const event of ['SIGINT', 'SIGTERM'])
  process.once(event, () => {
    shutdown()
    setTimeout(() => process.exit(), 5000).unref()
  })
