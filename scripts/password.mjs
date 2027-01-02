import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { encode } from '../lib/password.ts'
const member = process.argv[2] || 'owner'
if (!['owner', 'dev', 'viewer', 'guest'].includes(member)) throw Error('Choose owner, dev, viewer or guest')
if (!process.stdout.isTTY && !process.env.DF_ALLOW_PASSWORD_OUTPUT)
  throw Error('Use an interactive terminal to receive the generated password')
const password = randomBytes(18).toString('base64url')
const hash = await encode(password)
// The DB client receives only a salted hash, via stdin. No API container can change credentials.
const statement =
  'INSERT INTO credentials(member,password_hash) VALUES($1,$2) ON CONFLICT(member) DO UPDATE SET password_hash=excluded.password_hash'
if (process.argv[3] === '--native') {
  process.loadEnvFile('.env')
  const { default: pg } = await import('pg')
  const db = new pg.Client({
    host: '127.0.0.1',
    user: 'forge',
    password: process.env.POSTGRES_PASSWORD,
    database: 'forge',
  })
  await db.connect()
  try {
    await db.query('BEGIN')
    await db.query("select pg_advisory_xact_lock(hashtext('account/'||$1))", [member])
    await db.query(statement, [member, hash])
    await db.query('COMMIT')
  } finally {
    await db.end()
  }
} else {
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'forge',
      '-d',
      'forge',
    ],
    {
      input:
        '\\set member ' +
        member +
        "\n\\set hash '" +
        hash +
        "'\nBEGIN;\nSELECT pg_advisory_xact_lock(hashtext('account/'||:'member'));\n" +
        statement.replace('$1', ":'member'").replace('$2', ":'hash'") +
        ';\nCOMMIT;\n',
    }
  )
}
console.log('Save the new password in your password manager. It will only be shown once.')
console.log(member + '   ' + password)
