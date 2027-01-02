import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Box } from 'lucide-react'
export function useDebounced(value: string) {
  const [term, set] = useState(value)
  useEffect(() => {
    if (!value) {
      set('')
      return
    }
    const timer = setTimeout(() => set(value), 260)
    return () => clearTimeout(timer)
  }, [value])
  return value ? term : ''
}
export function Pager({
  stack,
  next,
  move,
}: {
  stack: string[]
  next?: string | null
  move: (value: string[]) => void
}) {
  if (!stack.length && !next) return null
  return (
    <div className="pager">
      <button className="btn" disabled={!stack.length} onClick={() => move(stack.slice(0, -1))}>
        <ArrowLeft />
        Newer
      </button>
      <small aria-live="polite">Page {stack.length + 1}</small>
      <button className="btn" disabled={!next} onClick={() => next && move([...stack, next])}>
        Older
        <ArrowRight />
      </button>
    </div>
  )
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading releases" className="skeletons">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="placeholder">
          <i />
          <i />
          <i />
        </div>
      ))}
    </div>
  )
}
export function Empty({
  title,
  detail,
  action,
  label,
}: {
  title: string
  detail: string
  action?: () => void
  label?: string
}) {
  return (
    <div className="blank" role="status">
      <Box size={26} />
      <h3>{title}</h3>
      <p>{detail}</p>
      {action && (
        <button className="link" onClick={action}>
          {label}
        </button>
      )}
    </div>
  )
}
export async function preparePhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw Error('Choose a JPEG, PNG or WebP file up to 5 MB.')
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const side = Math.min(image.width, image.height)
    canvas
      .getContext('2d')!
      .drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128)
    return canvas.toDataURL('image/webp', 0.84).split(',')[1]
  } finally {
    image.close()
  }
}
