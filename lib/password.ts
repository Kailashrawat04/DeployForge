import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'

const prefix = '$argon2id$v=19$m=19456,t=2,p=1$'
function derive(password: string, nonce: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    argon2(
      'argon2id',
      { message: password, nonce, memory: 19456, parallelism: 1, passes: 2, tagLength: 32 },
      (err, result) => (err ? reject(err) : resolve(result))
    )
  )
}
export async function encode(password: string) {
  const salt = randomBytes(16)
  return (
    prefix +
    salt.toString('base64').replace(/=+$/, '') +
    '$' +
    (await derive(password, salt)).toString('base64').replace(/=+$/, '')
  )
}
export async function verifyPassword(password: string, hash?: string) {
  // Always spend one bounded derivation on missing or malformed records.
  const fields = hash?.startsWith(prefix) ? hash.slice(prefix.length).split('$') : []
  const valid =
    fields.length === 2 && /^[a-zA-Z0-9+/]{22}$/.test(fields[0]) && /^[a-zA-Z0-9+/]{43}$/.test(fields[1])
  const actual = await derive(password, valid ? Buffer.from(fields[0], 'base64') : randomBytes(16))
  return valid && timingSafeEqual(actual, Buffer.from(fields[1], 'base64'))
}
