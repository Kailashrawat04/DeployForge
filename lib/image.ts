import { Circuit } from './breaker.ts'
const registry = new Circuit()
import { sign, verify, createPrivateKey, createPublicKey } from 'node:crypto'
import tar from 'tar-stream'
import { required } from './common.ts'
import { hash, compile, revisions } from './source.ts'
const media = 'application/vnd.oci.image.manifest.v1+json'
const digest = (x: Buffer) => 'sha256:' + hash(x)
const descriptor = (mediaType: string, x: Buffer) => ({ mediaType, digest: digest(x), size: x.length })
const base = (project: string) => (process.env.REGISTRY ?? 'http://127.0.0.1:5000') + '/v2/forge/' + project
async function request(url: string, method = 'GET', body?: Buffer, type = 'application/octet-stream') {
  return registry.run(async () => {
    const res = await fetch(url, {
      method,
      body: body && new Uint8Array(body),
      headers: { 'Content-Type': type, Accept: media },
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
    })
    if (!res.ok) throw Error('Registry returned HTTP ' + res.status)
    return res
  })
}
async function readVerified(url: string, expected: string) {
  const res = await request(url)
  if (Number(res.headers.get('content-length') ?? Infinity) > 32768)
    throw Error('Artifact outside size budget')
  const bytes = Buffer.from(await res.arrayBuffer())
  if (digest(bytes) !== expected) throw Error('Artifact integrity check failed')
  return bytes
}
async function upload(url: string, bytes: Buffer) {
  const res = await request(url + '/blobs/uploads/', 'POST')
  const location = new URL(res.headers.get('location')!, url)
  if (
    location.origin !== new URL(url).origin ||
    !location.pathname.startsWith(new URL(url).pathname + '/blobs/uploads/')
  )
    throw Error('Unexpected registry destination')
  location.searchParams.set('digest', digest(bytes))
  await request(location.href, 'PUT', bytes)
}
export async function layer(program: Buffer) {
  const pack = tar.pack()
  pack.entry({ name: 'app.mjs', mode: 0o444, mtime: new Date(0) }, program)
  pack.finalize()
  const chunks = []
  for await (const chunk of pack) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
export async function unpack(bytes: Buffer) {
  if (bytes.length > 16384) throw Error('Invalid archive length')
  const extract = tar.extract()
  let files = 0
  let value = Buffer.alloc(0)
  extract.end(bytes)
  for await (const file of extract) {
    const h = file.header
    if (++files > 1 || h.type !== 'file' || h.name !== 'app.mjs' || h.linkname || !h.size || h.size > 8192)
      throw Error('Invalid archive member')
    for await (const part of file) value = Buffer.concat([value, part as Buffer])
  }
  if (files !== 1 || !bytes.equals(await layer(value))) throw Error('Noncanonical archive')
  return value
}
export async function publish(project: string, sha: string, program: Buffer) {
  const blob = await layer(program)
  const cfg = Buffer.from(
    JSON.stringify({
      architecture: 'amd64',
      os: 'linux',
      config: { Entrypoint: ['node', '/app.mjs'], Labels: { 'org.opencontainers.image.revision': sha } },
      rootfs: { type: 'layers', diff_ids: [digest(blob)] },
    })
  )
  const manifest = Buffer.from(
    JSON.stringify({
      mediaType: media,
      schemaVersion: 2,
      config: descriptor('application/vnd.oci.image.config.v1+json', cfg),
      layers: [descriptor('application/vnd.oci.image.layer.v1.tar', blob)],
    })
  )
  const url = base(project)
  await Promise.all([upload(url, cfg), upload(url, blob)])
  await request(url + '/manifests/' + digest(manifest), 'PUT', manifest, media)
  return { digest: digest(manifest), bytes: blob.length + manifest.length + cfg.length }
}
function signed(i: any) {
  return Buffer.from(
    JSON.stringify([
      i.project,
      i.sha,
      i.digest,
      i.report.source,
      i.report.output,
      i.report.scanner,
      i.report.passed,
    ])
  )
}
export function attest(i: any) {
  return sign(
    null,
    signed(i),
    createPrivateKey({ key: Buffer.from(required('SIGN_KEY'), 'base64'), format: 'der', type: 'pkcs8' })
  ).toString('base64')
}
export function verified(i: any) {
  return (
    !!i?.report?.passed &&
    verify(
      null,
      signed(i),
      createPublicKey({ key: Buffer.from(required('VERIFY_KEY'), 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(i.proof, 'base64')
    )
  )
}
export async function pull(i: any) {
  if (!verified(i)) throw Error('Unverified image')
  const url = base(i.project)
  const manifest = JSON.parse((await readVerified(url + '/manifests/' + i.digest, i.digest)).toString())
  if (manifest.layers.length !== 1 || manifest.mediaType !== media) throw Error('Invalid manifest')
  const [data] = await Promise.all([
    readVerified(url + '/blobs/' + manifest.layers[0].digest, manifest.layers[0].digest),
    readVerified(url + '/blobs/' + manifest.config.digest, manifest.config.digest),
  ])
  const program = await unpack(data)
  const rev = revisions.find((x) => x.sha === i.sha)
  if (
    !rev ||
    hash(rev.source) !== i.report.source ||
    hash(program) !== i.report.output ||
    !program.equals(compile(rev.source))
  )
    throw Error('Unapproved executable')
  return program
}
