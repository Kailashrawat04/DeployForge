import next from 'next'
import { createServer } from 'node:http'
import { createReadStream, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const dir = fileURLToPath(new URL('.', import.meta.url))
const root = join(dir, '.next', 'static')
const files = new Map()
for (const name of readdirSync(root, { recursive: true })) {
  if (!/\.(js|css)\.br$/.test(name)) continue
  const path = join(root, name)
  files.set('/_next/static/' + name.replaceAll('\\', '/').slice(0, -3), { path, size: statSync(path).size })
}
const app = next({ dir, dev: false })
await app.prepare()
const handle = app.getRequestHandler()
const server = createServer((req, res) => {
  const url = req.url.split('?')[0]
  const item = files.get(url)
  const br = (req.headers['accept-encoding'] || '')
    .split(',')
    .some((x) => /^\s*br\s*(?:;\s*q=(?:1(?:\.0{0,3})?|0?\.(?!0{1,3}\s*$)\d{1,3}))?\s*$/i.test(x))
  if (item) res.setHeader('Vary', 'Accept-Encoding')
  if (!item || !br || req.headers.range || !['GET', 'HEAD'].includes(req.method)) return handle(req, res)
  res.writeHead(200, {
    'Content-Encoding': 'br',
    'Content-Length': item.size,
    'Content-Type': url.endsWith('.js')
      ? 'application/javascript; charset=utf-8'
      : 'text/css; charset=utf-8',
    'Cache-Control': 'public,max-age=31536000,immutable',
    'X-Content-Type-Options': 'nosniff',
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(item.path)
    .on('error', () => res.destroy())
    .pipe(res)
})
server.listen(3000, process.env.BIND ?? '127.0.0.1')
process.once('SIGTERM', () => {
  server.close()
  server.closeAllConnections()
  app.close().then(() => process.exit())
})
