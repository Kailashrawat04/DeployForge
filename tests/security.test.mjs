import { test, expect, afterAll } from '@jest/globals'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { clean, db, equal } from '../lib/common.ts'
import { revisions, seedGit, checkout, compile, detect } from '../lib/source.ts'
import { attest, verified, unpack, layer } from '../lib/image.ts'
import { scan } from '../services/worker/scan.ts'
const [a] = revisions
const program = compile(a.source)
afterAll(async () => {
  await db.end()
})
test('source objects form three readable Git revisions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'df-'))
  try {
    seedGit(dir)
    expect(
      execFileSync('git', ['--git-dir=' + dir, 'rev-list', '--count', 'HEAD'])
        .toString()
        .trim()
    ).toBe('3')
    for (const r of revisions) expect(checkout(dir, r.sha)).toBe(r.source)
    expect(() => checkout(dir, 'main')).toThrow()
    writeFileSync(join(dir, 'objects', a.blob.slice(0, 2), a.blob.slice(2)), 'changed')
    expect(() => checkout(dir, a.sha)).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('only exact reviewed output reaches the fixture registry', async () => {
  await expect(scan(a.sha, a.source, Buffer.from('changed'))).rejects.toThrow()
  await expect(scan(a.sha, a.source, program, 'unavailable')).rejects.toThrow('Scan unavailable')
  await expect(scan(a.sha, a.source, program, 'fixture')).resolves.toHaveProperty('passed', true)
})
test('canonical layer only, rejects path changes, links, trailing records, and large archives', async () => {
  const data = await layer(program)
  expect((await unpack(data)).equals(program)).toBe(true)
  const bad = Buffer.from(data)
  bad.write('../a.js')
  const link = Buffer.from(data)
  link[156] = 50
  for (const item of [bad, link, Buffer.concat([data, data]), Buffer.alloc(17000)])
    await expect(unpack(item)).rejects.toThrow()
})
test('signed provenance binds project, commit, output and scanner', async () => {
  const keys = generateKeyPairSync('ed25519')
  process.env.SIGN_KEY = keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  process.env.VERIFY_KEY = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const i = {
    project: 'orbit-api',
    sha: a.sha,
    digest: 'demo',
    report: await scan(a.sha, a.source, program, 'fixture'),
  }
  i.proof = attest(i)
  expect(verified(i)).toBe(true)
  for (const k of ['project', 'digest', 'sha']) expect(verified({ ...i, [k]: 'different' })).toBe(false)
  expect(verified({ ...i, report: { ...i.report, passed: false } })).toBe(false)
})
test('redacts and bounds event messages', () => {
  expect(clean('password=sample token=sample Bearer sample a@example.invalid')).not.toMatch(/sample|@/)
  expect(clean('a'.repeat(2000))).toHaveLength(600)
  expect(equal('a', 'ab')).toBe(false)
})
test('build presets prefer framework dependencies', () => {
  expect(detect(['package.json'])).toBe('Node.js')
  expect(detect([], { react: true })).toBe('Static React')
  expect(detect([], { next: true, react: true })).toBe('Next.js')
  expect(detect(['pyproject.toml'])).toBe('Python')
  expect(() => detect([])).toThrow()
})

import { encode, verifyPassword } from '../lib/password.ts'
import { Circuit } from '../lib/breaker.ts'
test('Argon2id uses fresh salts and rejects missing or mismatched credentials', async () => {
  const a = await encode('temporary test password')
  const b = await encode('temporary test password')
  expect(a.startsWith('$argon2id$')).toBe(true)
  expect(a).not.toEqual(b)
  expect(await verifyPassword('temporary test password', a)).toBe(true)
  expect(await verifyPassword('incorrect', a)).toBe(false)
  expect(await verifyPassword('anything')).toBe(false)
})
test('a failing dependency opens, allows one half-open probe and recovers', async () => {
  const breaker = new Circuit()
  const fail = async () => {
    throw Error('unavailable')
  }
  for (let i = 0; i < 3; i++) await expect(breaker.run(fail)).rejects.toThrow('unavailable')
  await expect(breaker.run(fail)).rejects.toThrow('circuit open')
  breaker.until = Date.now() - 1
  let release
  const probe = breaker.run(
    () =>
      new Promise((r) => {
        release = r
      })
  )
  await expect(breaker.run(fail)).rejects.toThrow('circuit open')
  release(42)
  expect(await probe).toBe(42)
  expect(await breaker.run(async () => 5)).toBe(5)
})
