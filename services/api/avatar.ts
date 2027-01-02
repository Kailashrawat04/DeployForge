import sharp from 'sharp'
import { randomUUID } from 'node:crypto'
import { db } from '../../lib/common.ts'
import { Failure } from '../../lib/state.ts'
import { z } from 'zod'

export async function avatar(member: string, body: unknown) {
  const { data } = z
    .object({
      data: z
        .string()
        .max(31000)
        .regex(/^[a-zA-Z0-9+/]+={0,2}$/)
        .nullable(),
    })
    .strict()
    .parse(body)
  if (data === null) {
    await db.query('delete from avatars where member=$1', [member])
    return { ok: true }
  }
  // Accept only small browser-resized raster inputs. Reject SVG, multi-frame files and metadata.
  let photo: Buffer
  try {
    const input = sharp(Buffer.from(data, 'base64'), { limitInputPixels: 512 * 512, failOn: 'warning' })
    const meta = await input.metadata()
    if (!['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages ?? 1) !== 1) throw Error()
    photo = await input.rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 84 }).toBuffer()
  } catch {
    throw new Failure(422, 'Choose a valid JPEG, PNG or WebP image.')
  }
  await db.query(
    'INSERT INTO avatars(member,version,photo) VALUES($1,$2,$3) ON CONFLICT(member) DO UPDATE SET photo=excluded.photo,version=excluded.version',
    [member, randomUUID(), photo]
  )
  return { ok: true }
}
