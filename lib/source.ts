import { createHash } from 'node:crypto'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { deflateSync, inflateSync } from 'node:zlib'
import { stripTypeScriptTypes } from 'node:module'
export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const template = readFileSync('fixtures/app.ts', 'utf8').replaceAll('\r\n', '\n')
export const messages: Record<string, string> = {
  A: 'Launch Orbit API',
  B: 'Add dependency health check',
  C: 'Restore service connectivity',
}
const objects = new Map<string, Buffer>()
function object(type: string, body: string | Buffer) {
  const content = Buffer.from(body)
  const data = Buffer.concat([Buffer.from(type + ' ' + content.length + '\0'), content])
  const id = createHash('sha1').update(data).digest('hex')
  objects.set(id, data)
  return id
}
let parent = ''
export const revisions = Object.entries(messages).map(([rev, title], i) => {
  const source = template.replace("'REV'", "'" + rev + "'")
  const blob = object('blob', source)
  const tree = object('tree', Buffer.concat([Buffer.from('100644 app.ts\0'), Buffer.from(blob, 'hex')]))
  const author = 'Fixture <demo@example.invalid> ' + (1700000000 + i) + ' +0000'
  const sha = object(
    'commit',
    'tree ' +
      tree +
      '\n' +
      (parent ? 'parent ' + parent + '\n' : '') +
      'author ' +
      author +
      '\ncommitter ' +
      author +
      '\n\n' +
      title +
      '\n'
  )
  parent = sha
  return { rev, sha, title, blob, tree, source }
})
export function seedGit(dir: string) {
  for (const [id, data] of objects) {
    const folder = dir + '/objects/' + id.slice(0, 2)
    mkdirSync(folder, { recursive: true })
    writeFileSync(folder + '/' + id.slice(2), deflateSync(data))
  }
  mkdirSync(dir + '/refs/heads', { recursive: true })
  writeFileSync(dir + '/HEAD', 'ref: refs/heads/main\n')
  writeFileSync(dir + '/refs/heads/main', parent + '\n')
  writeFileSync(dir + '/config', '[core]\n bare = true\n')
}
export function checkout(dir: string, sha: string) {
  const rev = revisions.find((x) => x.sha === sha)
  if (!rev) throw Error('Unapproved commit')
  for (const id of [sha, rev.tree, rev.blob]) {
    const data = inflateSync(readFileSync(dir + '/objects/' + id.slice(0, 2) + '/' + id.slice(2)), {
      maxOutputLength: 8192,
    })
    if (!objects.get(id)?.equals(data)) throw Error('Source integrity check failed')
    if (id === rev.blob) return data.subarray(data.indexOf(0) + 1).toString()
  }
  throw Error('Missing blob')
}
export const compile = (source: string) => Buffer.from(stripTypeScriptTypes(source))
export function detect(files: string[], dependencies: Record<string, unknown> = {}) {
  if ('next' in dependencies || files.includes('next.config.js')) return 'Next.js'
  if ('react' in dependencies) return 'Static React'
  if (files.some((x) => ['requirements.txt', 'pyproject.toml'].includes(x))) return 'Python'
  if (files.includes('package.json') || files.includes('app.ts')) return 'Node.js'
  throw Error('Unsupported project')
}
