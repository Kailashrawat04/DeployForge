import { useEffect, useState } from 'react'
import { useDebounced } from './Controls'
import { Copy, Search, Sparkles, Terminal, Check, RotateCcw } from 'lucide-react'
import { type Release, type Stage, when, pending } from './types'
export function CopyValue({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, set] = useState(false)
  return (
    <button
      type="button"
      className="icon"
      aria-label={label}
      title={label}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        set(true)
        setTimeout(() => set(false), 1500)
      }}
    >
      {done ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}
export function Logs({
  job,
  e,
  change,
  can,
  rollback,
  retry,
}: {
  job: Release
  e: Stage
  change: (path: string, data: object) => void
  can: boolean
  rollback: () => void
  retry: () => void
}) {
  const [logs, set] = useState<{ seq: string; line: string; at: string }[]>([]),
    [filter, search] = useState(''),
    [state, connection] = useState('Connecting'),
    [explain, consent] = useState(false)
  useEffect(() => {
    const source = new EventSource('/api/deployments/' + job.id + '/events')
    source.onopen = () => connection('Streaming')
    source.onerror = () => connection('Reconnecting')
    source.onmessage = (event) => {
      const row = JSON.parse(event.data)
      set((items) => (items.some((i) => i.seq === row.seq) ? items : [...items, row].slice(-300)))
    }
    source.addEventListener('done', () => {
      source.close()
      connection('Complete')
    })
    return () => source.close()
  }, [job.id])
  const query = useDebounced(filter)
  const rows = logs.filter((x) => x.line.toLowerCase().includes(query.toLowerCase()))
  const details = rows.map((r) => r.at + ' ' + r.line).join('\n')
  return (
    <section className="panel detail">
      <div className="sectionhead">
        <h3>
          <Terminal size={18} /> Deployment logs
        </h3>
        <span className="muted">
          #{job.generation} · {state}
        </span>
      </div>
      <div className="pad">
        <div className="flexline wrap">
          <b>Revision {job.revision}</b>
          <span className={'pill ' + job.status}>{job.status}</span>
          <code>{job.sha.slice(0, 12)}</code>
          <div className="grow" />
          {can && pending(job) && (
            <button className="btn danger" onClick={() => change('/cancellations', { id: job.id })}>
              Cancel deployment
            </button>
          )}
          {can && job.status === 'ready' && job.digest !== e.digest && (
            <button className="btn" onClick={rollback}>
              <RotateCcw />
              Roll back
            </button>
          )}
          {can && !pending(job) && job.status !== 'ready' && job.kind !== 'rollback' && (
            <button className="btn" onClick={retry}>
              Retry
            </button>
          )}
        </div>
        {job.error && (
          <div className="alert flexline">
            {job.error}
            <CopyValue text={job.error} label="Copy error" />
          </div>
        )}
        <div className="terminal">
          <div className="toolbar">
            <Search size={15} />
            <input
              aria-label="Search logs"
              placeholder="Search logs"
              value={filter}
              onChange={(ev) => search(ev.target.value)}
            />
            <CopyValue label="Copy filtered logs" text={details} />
          </div>
          <div className="output" aria-live="polite">
            {rows.map((row) => (
              <div key={row.seq}>
                <time>{new Date(row.at).toISOString().slice(11, 23)}</time> {row.line}
              </div>
            ))}
            {!rows.length && (filter ? 'No matching lines' : 'Waiting for retained events…')}
          </div>
        </div>
        <button className="link" onClick={() => consent(!explain)}>
          <Sparkles size={15} />
          {explain ? 'Hide explanation' : 'Explain visible logs locally'}
        </button>
        {explain && (
          <p className="hint">
            Offline rules ·{' '}
            {details.includes('503')
              ? 'The candidate could not reach a required dependency. Verify the dependency before retrying.'
              : details.includes('100%')
                ? 'The controller confirmed the revision through the public route.'
                : details.includes('Superseded')
                  ? 'A newer request replaced this release.'
                  : 'No known errors in the selected lines.'}{' '}
            No data leaves your computer.
          </p>
        )}
        <dl>
          {[
            ['Digest', job.digest],
            ['Switch time', job.switched_at && when(job.switched_at)],
            ['Trace', job.trace],
            ['Parent', job.parent],
          ].map(
            ([k, v]) =>
              v && (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>
                    <code>{v}</code>
                    <CopyValue text={v} label={'Copy ' + k} />
                  </dd>
                </div>
              )
          )}
        </dl>
      </div>
    </section>
  )
}
