import net from 'node:net'
import { compile, hash, revisions } from '../../lib/source.ts'
function clam(command: string, bytes?: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection(3310, process.env.CLAM_HOST ?? 'clamav')
    const timer = setTimeout(() => socket.destroy(Error('Scanner timeout')), 4000)
    let response = ''
    socket.on('error', reject).on('close', () => clearTimeout(timer))
    socket.on('data', (d) => {
      response += d
      if (response.length > 512) socket.destroy(Error('Scanner overflow'))
    })
    socket.on('end', () => resolve(response.replaceAll('\0', '').trim()))
    socket.on('connect', () => {
      socket.write('z' + command + '\0')
      if (bytes) {
        const header = Buffer.alloc(4)
        header.writeUInt32BE(bytes.length)
        socket.write(header)
        socket.write(bytes)
        socket.write(Buffer.alloc(4))
      }
    })
  })
}
export async function scan(
  sha: string,
  source: string,
  program: Buffer,
  mode = process.env.SCAN_MODE ?? 'fixture'
) {
  const ref = revisions.find((x) => x.sha === sha)
  if (!ref || source !== ref.source || !compile(ref.source).equals(program))
    throw Error('Source not approved')
  let scanner = 'fixture-allowlist/1'
  if (mode === 'clamav') {
    scanner = await clam('VERSION')
    const version = scanner.split('/')
    if (
      !scanner.startsWith('ClamAV ') ||
      !version[1] ||
      !(Math.abs(Date.now() - Date.parse(version[2])) < 2 * 86400000)
    )
      throw Error('Stale scanner')
    for (const data of [Buffer.from(source), program])
      if ((await clam('INSTREAM', data)) !== 'stream: OK') throw Error('Malware gate rejected')
  } else if (mode !== 'fixture') throw Error('Scan unavailable')
  return { source: hash(source), output: hash(program), scanner, passed: true }
}
