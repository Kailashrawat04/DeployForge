import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
if (!existsSync('.env')) {
  const keys = generateKeyPairSync('ed25519')
  const lines = [
    'POSTGRES_PASSWORD',
    'API_PASSWORD',
    'LOGS_PASSWORD',
    'DISPATCHER_PASSWORD',
    'WORKER_PASSWORD',
    'CONTROLLER_PASSWORD',
    'REDIS_PASSWORD',
    'WEBHOOK_SECRET',
    'RUNNER_SECRET',
    'VAULT_KEY',
    'GRAFANA_PASSWORD',
  ].map((k) => k + '=' + randomBytes(32).toString('hex'))
  for (const [k, key, type] of [
    ['SIGN_KEY', keys.privateKey, 'pkcs8'],
    ['VERIFY_KEY', keys.publicKey, 'spki'],
  ])
    lines.push(k + '=' + key.export({ type, format: 'der' }).toString('base64'))
  writeFileSync('.env', lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
  console.log('Created local credentials in .env')
}
