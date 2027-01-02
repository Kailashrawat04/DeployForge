import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'
// Build once. No runtime compression of sensitive, reflected, or streaming data.
const folder = '.next/static'
for (const file of await readdir(folder, { recursive: true })) {
  if (!/\.(js|css)$/.test(file)) continue
  const path = join(folder, file)
  const data = await readFile(path)
  if (data.length < 1024) continue
  const compressed = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
  if (compressed.length < data.length) await writeFile(path + '.br', compressed)
}
