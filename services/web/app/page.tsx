'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Box,
  ChartNoAxesColumn,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  Clock3,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Globe2,
  History as HistoryIcon,
  KeyRound,
  Layers3,
  LayoutGrid,
  LoaderCircle,
  LogOut,
  Menu,
  Monitor,
  Orbit,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Terminal,
  UserRound,
  X,
} from 'lucide-react'
import { Pager, Skeleton, Empty, useDebounced, preparePhoto } from './Controls'
import Terrain from './Terrain'
import {
  type Release,
  type History,
  type Workspace,
  type Audit,
  ago,
  duration,
  pending,
  request,
  short,
  when,
} from './types'
import { Logs, CopyValue } from './Logs'
const tabs = [
  ['Overview', LayoutGrid],
  ['Deployments', Layers3],
  ['Logs', Terminal],
  ['Domains', Globe2],
  ['Secrets', KeyRound],
  ['Usage', ChartNoAxesColumn],
  ['Audit log', HistoryIcon],
  ['Settings', Settings2],
] as const
const profiles = [
  ['owner', 'Kai Reed', 'Northstar · Owner'],
  ['dev', 'Sam Lee', 'Northstar · Maintainer'],
  ['viewer', 'Alex Chen', 'Northstar · Viewer'],
  ['guest', 'Ira Shah', 'Southwind · Owner'],
]
function Brand() {
  return (
    <div className="brand">
      <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden>
        <path fill="#7153fa" d="M1 5h34l-6 8H7z" />
        <path fill="#5632d8" d="M7 16h21l-6 8h-9z" />
        <path fill="#967fff" d="M13 27h9l-4.5 6z" />
      </svg>
      DeployForge
    </div>
  )
}
function Status({ r }: { r: Release }) {
  return (
    <span className={'pill ' + r.status}>
      {r.status === 'ready' ? (
        <CheckCircle2 />
      ) : r.status === 'failed' ? (
        <CircleAlert />
      ) : pending(r) ? (
        <LoaderCircle className="spin" />
      ) : (
        <Clock3 />
      )}
      {r.status}
    </span>
  )
}
function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <div className="sectionhead">
        <h3>{title}</h3>
        <button className="icon" aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      <div className="pad">{children}</div>
    </dialog>
  )
}
export default function Home() {
  const [ws, setWs] = useState<Workspace>(),
    [project, pick] = useState(''),
    [stage, choose] = useState('production'),
    [page, navigate] = useState('Overview')
  const [history, setHistory] = useState<History>(),
    [audit, entries] = useState<Audit[]>([]),
    [job, select] = useState(''),
    [rev, revision] = useState('C')
  const [modal, open] = useState(''),
    [mobile, toggle] = useState(false),
    [busy, lock] = useState(false),
    [error, warn] = useState(''),
    [notice, notify] = useState('')
  const [loading, load] = useState(true),
    [filter, search] = useState(''),
    [token, showToken] = useState(''),
    [authMode, setMode] = useState(''),
    [stack, setStack] = useState<string[]>([]),
    [auditNext, setAuditNext] = useState<string | null>(null),
    [saving, optimistic] = useState<{ env: string; compatible: boolean; autoRollback: boolean }>(),
    [fetching, fetchingPage] = useState(false)
  const query = useDebounced(filter.trim())
  const before = stack.at(-1) ?? ''
  const ref = useRef(false),
    epoch = useRef(0)
  const p = ws?.projects.find((v) => v.id === project) ?? ws?.projects[0]
  const stages = ws?.environments.filter((v) => v.project === p?.id) ?? []
  const e = stages.find((v) => v.stage === stage) ?? stages[0]
  const actor = ws?.user
  const can = actor?.role === 'owner' || (actor?.role === 'maintainer' && e?.stage !== 'production')
  const rows = history?.rows ?? [],
    current = rows.find((r) => r.id === job) ?? rows[0]

  const rollback = rows.find((r) => r.status === 'ready' && r.digest !== e?.digest)
  const refresh = useCallback(async () => {
    const id = ++epoch.current
    try {
      const w: Workspace = await request('/workspace')
      const proj = w.projects.find((v) => v.id === project) ?? w.projects[0]
      const list = w.environments.filter((s) => s.project === proj.id)
      const target = list.find((s) => s.stage === stage) ?? list[0]
      if (!target) throw Error('This account has no active environments.')
      const params = new URLSearchParams({ env: target.id, limit: page === 'Deployments' ? '10' : '20' })
      if (page === 'Deployments') {
        if (before) params.set('before', before)
        if (query) params.set('q', query)
      }
      const [h, events]: [History, { rows: Audit[]; next: string | null } | null] = await Promise.all([
        request('/deployments?' + params),
        page === 'Audit log' ? request('/audit?limit=12' + (before ? '&before=' + before : '')) : null,
      ])
      if (page === 'Logs' && job && !h.rows.some((r) => r.id === job)) {
        const r = await request('/deployments/' + job)
        if (r.env === target.id) h.rows.unshift(r)
      }
      if (id === epoch.current) {
        setWs(w)
        setHistory(h)
        if (events) {
          entries(events.rows)
          setAuditNext(events.next)
        }
      }
    } catch (err) {
      if (id !== epoch.current) return
      const msg = (err as Error).message
      if (msg === 'Sign in required') {
        setWs(undefined)
        setHistory(undefined)
        entries([])
        select('')
        showToken('')
        navigate('Overview')
        setStack([])
        search('')
      } else warn(msg)
    } finally {
      if (id === epoch.current) {
        load(false)
        fetchingPage(false)
      }
    }
  }, [project, stage, page, query, before, job])
  async function sign(id: string, password?: string) {
    warn('')
    lock(true)
    try {
      await request('/login', { id, password })
      await refresh()
    } catch (err) {
      warn((err as Error).message)
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    if (ref.current) return
    ref.current = true
    async function init() {
      try {
        const mode = await request('/mode')
        setMode(mode.authMode)
        if (mode.fixture && !sessionStorage.getItem('visited')) {
          sessionStorage.setItem('visited', '1')
          try {
            await request('/workspace')
          } catch {
            await request('/login', { id: 'owner' })
          }
        }
        await refresh()
      } catch (err) {
        warn((err as Error).message)
        load(false)
      }
    }
    init()
  }, [refresh])
  useEffect(() => {
    if (ref.current && actor) refresh()
  }, [refresh])
  const running = rows.some(pending)
  useEffect(() => {
    if (
      current &&
      current.id === job &&
      !pending(current) &&
      (notice === 'Deployment queued' || notice === 'Rollback requested')
    )
      notify('')
  }, [current, job, notice])

  useEffect(() => {
    if (!actor) return
    const id = setInterval(
      () => {
        if (!document.hidden) refresh()
      },
      running ? 1200 : 7500
    )
    return () => clearInterval(id)
  }, [actor?.id, refresh, running])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => notify(''), 4000)
    return () => clearTimeout(id)
  }, [notice])
  const move = (dest: string[]) => {
    epoch.current++
    fetchingPage(true)
    setStack(dest)
    window.scrollTo(0, 0)
  }
  const go = (name: string) => {
    if (page !== name) fetchingPage(['Deployments', 'Audit log'].includes(name))
    setStack([])
    navigate(name)
    search('')
    toggle(false)
    open('')
    warn('')
    showToken('')
    window.scrollTo(0, 0)
  }
  async function change(path: string, data: object) {
    if (busy) return
    lock(true)
    warn('')
    try {
      if (path === '/settings') optimistic(data as typeof saving)
      const result = await request(path, data, ws?.csrf)
      if (path === '/logout') {
        epoch.current++
        setWs(undefined)
        setHistory(undefined)
        entries([])
        notify('')
        pick('')
        choose('production')
        select('')
        go('Overview')
        return
      }
      if (path === '/imports') {
        pick(result.id)
        choose('production')
        go('Overview')
        setWs(await request('/workspace'))
        setHistory(undefined)
        select('')
        return
      }
      if (path === '/ide') showToken(result.token)
      if (['/deployments', '/rollbacks', '/cancellations'].includes(path)) {
        select(result.id)
        go('Logs')
      }
      open('')
      notify(
        path === '/deployments'
          ? 'Deployment queued'
          : path === '/rollbacks'
            ? 'Rollback requested'
            : path === '/cancellations'
              ? 'Cancellation recorded'
              : 'Saved'
      )
      if (!['/deployments', '/rollbacks', '/cancellations'].includes(path) || page === 'Logs')
        await refresh()
    } catch (err) {
      warn((err as Error).message)
    } finally {
      optimistic(undefined)
      lock(false)
    }
  }
  if (loading)
    return (
      <div className="shell" aria-busy="true">
        <aside>
          <Brand />
          <Skeleton />
        </aside>
        <main className="workspace">
          <header />
          <div className="content">
            <div className="heading">
              <i className="ghost-title" />
            </div>
            <div className="hero ghost-hero" />
            <div className="columns">
              <section className="panel">
                <Skeleton rows={5} />
              </section>
              <section className="panel">
                <Skeleton rows={3} />
              </section>
            </div>
          </div>
        </main>
      </div>
    )
  if (!ws || !actor || !p || !e)
    return (
      <main className="signin">
        <section className="panel pad">
          <Brand />
          <>
            <h2>Sign in</h2>
            {authMode === 'password' ? (
              <form
                className="form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const values = new FormData(event.currentTarget)
                  void sign(String(values.get('id')), String(values.get('password')))
                }}
              >
                <label>
                  Account
                  <select name="id" className="profile" autoComplete="username">
                    {profiles.map(([id, name, org]) => (
                      <option value={id} key={id}>
                        {name} · {org}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Password
                  <input
                    name="password"
                    className="profile"
                    required
                    type="password"
                    maxLength={256}
                    autoComplete="current-password"
                  />
                </label>
                <button disabled={busy} className="btn primary">
                  {busy ? 'Signing in…' : 'Sign in'}
                </button>
                <p className="hint">
                  First sign-in? Run <code>npm run password -- owner</code> in the project folder for Kai
                  Reed.
                </p>
              </form>
            ) : authMode === 'oidc' ? (
              <a className="primary btn" href="/api/oidc">
                Continue with SSO
              </a>
            ) : authMode === 'fixture' ? (
              <>
                <p className="muted">Choose a local test identity</p>
                {profiles.map(([id, name, org]) => (
                  <button className="profile" key={id} disabled={busy} onClick={() => sign(id)}>
                    <UserRound />
                    {name}
                    <small>{org}</small>
                  </button>
                ))}
              </>
            ) : (
              <button className="btn" onClick={() => window.location.reload()}>
                Reconnect
              </button>
            )}
            {error && <div className="alert">{error}</div>}
          </>
        </section>
      </main>
    )
  const title = (r: Release) =>
    r.kind === 'rollback'
      ? 'Rollback to revision ' + r.revision
      : ws.revisions.find((s) => s.rev === r.revision)?.title
  const dest = 'http://' + e.host + ':8181'
  const deploy = () => {
    revision(e.revision === 'C' ? 'A' : 'C')
    open('New deployment')
  }
  const visible = rows
  const prefs = saving?.env === e.id ? saving : { compatible: e.compatible, autoRollback: e.auto_rollback }
  const saveSetting = (patch: Partial<typeof prefs>) =>
    change('/settings', {
      env: e.id,
      path: '/health',
      port: 3000,
      compatible: prefs.compatible,
      autoRollback: prefs.autoRollback,
      ...patch,
    })
  const searching = fetching || (page === 'Deployments' && query !== filter.trim())
  const review = modal === 'Roll back' || modal === 'Retry deployment'
  const selected = modal === 'Roll back' || modal === 'Retry deployment' ? current : undefined
  const banner = (
    <div className="alert flexline" role="alert">
      {error}
      <button className="icon" onClick={() => warn('')} aria-label="Dismiss">
        <X size={15} />
      </button>
    </div>
  )
  const historyPanel = (
    <section className="panel">
      <div className="sectionhead">
        <h3>{page === 'Overview' ? 'Recent deployments' : 'Deployment history'}</h3>
        {page === 'Overview' ? (
          <button className="link" onClick={() => go('Deployments')}>
            View all <ArrowRight size={15} />
          </button>
        ) : (
          <div className="search">
            <Search size={14} />
            <input
              aria-label="Filter deployments"
              value={filter}
              maxLength={100}
              onChange={(ev) => {
                search(ev.target.value)
                setStack([])
              }}
              placeholder="Filter releases"
            />
          </div>
        )}
      </div>
      {searching || !history ? (
        <Skeleton rows={page === 'Overview' ? 5 : 10} />
      ) : !visible.length ? (
        filter ? (
          <Empty
            title="No matching releases"
            detail="Try a commit, status or revision."
            label="Clear filter"
            action={() => search('')}
          />
        ) : (
          <Empty
            title="No deployments yet"
            detail="Pick an approved commit to activate this environment."
            action={can ? deploy : undefined}
            label="New deployment"
          />
        )
      ) : (
        visible.slice(0, page === 'Overview' ? 5 : 10).map((r) => (
          <button
            className="row"
            key={r.id}
            onClick={() => {
              select(r.id)
              go('Logs')
            }}
          >
            <span className={'jobico ' + r.status}>{r.kind === 'rollback' ? <RotateCcw /> : <Box />}</span>
            <span className="rowtitle">
              <strong>{title(r)}</strong>
              <small>
                <GitCommitHorizontal size={14} />
                <code>{short(r.sha)}</code> <i /> {r.kind === 'rollback' ? 'Rollback' : 'main'}{' '}
                {e.active === r.id && <em>Live</em>}
              </small>
            </span>
            <Status r={r} />
            <span className="timing" title={when(r.created)}>
              {ago(r.created)}
              <small>{duration(r)}</small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))
      )}
      {page === 'Deployments' && !searching && <Pager stack={stack} next={history?.next} move={move} />}
    </section>
  )
  const u = history?.usage
  const usage = (
    <section className="panel usage">
      <div className="sectionhead">
        <h3>Resource usage</h3>
        {page === 'Overview' && (
          <button aria-label="Open usage" className="icon" onClick={() => go('Usage')}>
            <ArrowUpRight size={18} />
          </button>
        )}
      </div>
      <div className="pad">
        {(
          [
            ['Build minutes', Number(((u?.seconds ?? 0) / 60).toFixed(2)), 100, 'min'],
            ['Image storage', Number(((u?.bytes ?? 0) / 1024).toFixed(1)), 1024, 'KB'],
            ['Deployments', u?.total ?? 0, 100, 'runs'],
          ] as const
        ).map(([label, val, total, unit], i) => (
          <div key={label} className="meter">
            <div className="between">
              <span>{label}</span>
              <span>
                <b>{val}</b> / {total} {unit}
              </span>
            </div>
            <div className={'track t' + i}>
              <div style={{ width: Math.min(100, (100 * val) / total) + '%' }} />
            </div>
            {val >= total * 0.8 && <small>Usage warning · over 80%</small>}
          </div>
        ))}
        <div className="foot">
          <Activity size={15} /> {u?.success ?? 0} successful releases
        </div>
      </div>
    </section>
  )
  return (
    <div className="shell">
      {mobile && <button className="shade" aria-label="Close menu" onClick={() => toggle(false)} />}
      <aside className={mobile ? 'shown' : ''}>
        <Brand />
        <button className="project" onClick={() => open('Switch project')}>
          <span className="projectico">
            <Orbit size={20} />
          </span>
          <span>
            <b>{p.id}</b>
            <small>{p.framework}</small>
          </span>
          <ChevronsUpDown size={16} />
        </button>
        <nav>
          {tabs.map(([name, Icon], i) =>
            name === 'Audit log' && actor.role !== 'owner' ? null : (
              <div key={name}>
                {[0, 3].includes(i) && <label>{i === 0 ? 'Project' : 'Manage'}</label>}
                <button
                  aria-current={page === name ? 'page' : undefined}
                  className={page === name ? 'active' : ''}
                  onClick={() => go(name)}
                >
                  <Icon />
                  {name}
                </button>
              </div>
            )
          )}
        </nav>
        <div className="grow" />
        <div className="identity">
          <span className="avatar">
            {actor.avatar ? (
              <img
                width="35"
                height="35"
                loading="lazy"
                decoding="async"
                alt=""
                src={'/api/avatar?v=' + actor.avatar}
              />
            ) : (
              actor.name
                .split(' ')
                .map((x) => x[0])
                .join('')
            )}
          </span>
          <div>
            <b>{actor.name}</b>
            <small>{actor.role}</small>
          </div>
          <button
            title="Sign out"
            aria-label="Sign out"
            className="icon"
            onClick={() => change('/logout', {})}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <main className="workspace">
        <header>
          <button aria-label="Open menu" className="mobile icon" onClick={() => toggle(true)}>
            <Menu />
          </button>
          <span className="org">
            <span className="orgico">
              <Layers3 size={15} />
            </span>
            {actor.organization}
          </span>
          <span className="slash">/</span>
          <button className="flexline" onClick={() => open('Switch project')}>
            {p.id} <ChevronDown size={14} />
          </button>
          <div className="grow" />
          {ws.fixture && (
            <button className="fixture" onClick={() => open('Local fixture')}>
              <Monitor size={15} />
              Local fixture
            </button>
          )}
          <button className="icon" aria-label="Refresh" onClick={refresh}>
            <RefreshCw size={16} />
          </button>
        </header>
        <div className="content enter" key={page + e.id}>
          <div className="heading">
            <h1>{page}</h1>
            <label className="select">
              <span className={'dot ' + e.health} />
              <select
                aria-label="Environment"
                value={e.stage}
                onChange={(ev) => {
                  choose(ev.target.value)
                  setHistory(undefined)
                  select('')
                  go('Overview')
                }}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.stage}>
                    {s.stage[0].toUpperCase() + s.stage.slice(1)}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
            <div className="grow" />
            {can && (
              <button className="primary btn" onClick={deploy}>
                <Plus /> New deployment
              </button>
            )}
          </div>
          {error && !modal && banner}
          {page === 'Overview' ? (
            <>
              <section className="hero">
                <Terrain />
                <div className="fade" />
                <div className="heroContent">
                  <div className="heroTop">
                    <Radio size={16} /> {e.active ? 'Serving now' : 'Awaiting release'}
                    <span className={'health ' + e.health}>
                      <span className="dot" />
                      {e.health}
                    </span>
                  </div>
                  <h2>{p.id}</h2>
                  {e.active ? (
                    <a href={dest} target="_blank" rel="noreferrer">
                      {e.host}:8181 <ExternalLink size={14} />
                    </a>
                  ) : (
                    <p>Deploy your first revision to activate this route.</p>
                  )}
                  <div className="metadata">
                    {e.active ? (
                      <>
                        <span>
                          <GitBranch />
                          main
                        </span>
                        <span>
                          <GitCommitHorizontal />
                          {short(e.sha)}
                        </span>
                        <span title={when(e.switched_at)}>
                          <Clock3 />
                          {ago(e.switched_at)}
                        </span>
                      </>
                    ) : (
                      <span>
                        <UserRound />
                        {p.owner}
                      </span>
                    )}
                  </div>
                </div>
                <div className="heroBar">
                  <div className="flexline">
                    <span className="liveicon">
                      <Box size={17} />
                    </span>{' '}
                    {e.active ? 'Revision ' + e.revision : 'No active image'}
                    {e.active && (
                      <>
                        <span className="digest">{e.digest.slice(0, 19)}…</span>
                        <CopyValue label="Copy live digest" text={e.digest} />
                      </>
                    )}
                  </div>
                  <div className="flexline">
                    {can && rollback && (
                      <button
                        className="glass"
                        onClick={() => {
                          select(rollback.id)
                          open('Roll back')
                        }}
                      >
                        <RotateCcw size={15} />
                        Roll back
                      </button>
                    )}
                    {e.active && (
                      <a className="visit" href={dest} target="_blank" rel="noreferrer">
                        Visit app
                        <ArrowUpRight size={15} />
                      </a>
                    )}
                  </div>
                </div>
              </section>
              {running && (
                <button
                  className="notice"
                  onClick={() => {
                    select(rows.find(pending)!.id)
                    go('Logs')
                  }}
                >
                  <LoaderCircle className="spin" />
                  Deployment in progress · View logs
                  <ChevronRight />
                </button>
              )}
              <div className="columns">
                {historyPanel}
                {usage}
              </div>
              <div className="caption">
                Owned by {p.owner} · Desired generation {e.desired} · Serving generation {e.observed}
                {e.expires ? ' · Expires ' + when(e.expires) : ''}
              </div>
            </>
          ) : (
            <>
              <div className="strip">
                <span className={'dot ' + e.health} />
                {e.active ? 'Serving ' + e.revision + ' · ' + short(e.sha) : 'Offline'}
                <span className="muted">
                  Generation {e.observed} / {e.desired}
                </span>
                <div className="grow" />
                {e.active && (
                  <a className="link" href={dest} target="_blank" rel="noreferrer">
                    Visit app <ArrowUpRight size={14} />
                  </a>
                )}
              </div>
              {page === 'Deployments' && historyPanel}
              {page === 'Logs' && (
                <>
                  <div className="between choice">
                    <button className="link" onClick={() => go('Deployments')}>
                      <ArrowLeft size={15} /> History
                    </button>
                    <select
                      aria-label="Deployment"
                      value={current?.id ?? ''}
                      onChange={(ev) => select(ev.target.value)}
                    >
                      {rows.map((r) => (
                        <option key={r.id} value={r.id}>
                          #{r.generation} · {title(r)} · {r.status}
                        </option>
                      ))}
                    </select>
                  </div>
                  {current ? (
                    <Logs
                      key={current.id}
                      job={current}
                      e={e}
                      can={can}
                      change={change}
                      retry={() => open('Retry deployment')}
                      rollback={() => open('Roll back')}
                    />
                  ) : (
                    <div className="panel empty">No builds in this environment.</div>
                  )}
                </>
              )}
              {page === 'Usage' && (
                <>
                  {usage}
                  <section className="panel pad form" style={{ marginBlock: 18 }}>
                    <h3>Live runtime</h3>
                    {e.runtime && e.active ? (
                      <>
                        <div className="between">
                          <span>Resident memory</span>
                          <b>{e.runtime.mb} MiB</b>
                        </div>
                        <div className="between">
                          <span>CPU time since launch</span>
                          <b>{e.runtime.seconds} s</b>
                        </div>
                        <small>Sampled {when(e.runtime.at)}</small>
                      </>
                    ) : (
                      <p>Waiting for a Linux runtime sample.</p>
                    )}
                  </section>
                  <p className="hint">
                    Local reference budgets across this environment’s lifetime. Image storage includes all
                    project stages. See internal Prometheus endpoints for service CPU and memory.
                  </p>
                </>
              )}
              {page === 'Settings' && (
                <section className="panel pad form">
                  <h3>Build preset</h3>
                  <p>
                    {p.repo} · main · {p.framework}
                  </p>
                  <p>Approved fixture · Port 3000 · GET /health</p>
                  <label className="flexline">
                    <input
                      type="checkbox"
                      disabled={!can || busy}
                      checked={prefs.compatible}
                      onChange={(event) => saveSetting({ compatible: event.target.checked })}
                    />{' '}
                    Database is compatible with retained images
                  </label>
                  <p className="hint">
                    Clear this after an incompatible migration to block rollback. Images cannot restore
                    data.
                  </p>
                  <label className="flexline">
                    <input
                      type="checkbox"
                      disabled={!can || busy}
                      checked={prefs.autoRollback}
                      onChange={(event) => saveSetting({ autoRollback: event.target.checked })}
                    />
                    Automatically roll back unhealthy releases
                  </label>
                  <p className="hint">
                    After three failed app checks, restore a previous verified image. Recovery pauses during
                    deployments and incompatible migrations.
                  </p>
                  <div className="photo">
                    <h3>Profile photo</h3>
                    <p className="hint">JPEG, PNG or WebP up to 5 MB. Saved as a square WebP.</p>
                    <input
                      type="file"
                      aria-label="Profile photo"
                      disabled={busy}
                      accept="image/jpeg,image/webp,image/png"
                      onChange={async (event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ''
                        if (!file) return
                        try {
                          const data = await preparePhoto(file)
                          await change('/avatar', { data })
                        } catch {
                          warn('Choose a valid JPEG, PNG or WebP file up to 5 MB.')
                        }
                      }}
                    />
                    {actor.avatar && (
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => change('/avatar', { data: null })}
                      >
                        Remove photo
                      </button>
                    )}
                  </div>
                  {can && e.stage === 'preview' && (
                    <>
                      <button className="btn" onClick={() => change('/ide', { env: e.id })}>
                        Issue 10-minute IDE token
                      </button>
                      {token && (
                        <div className="alert flexline">
                          <code>{token}</code>
                          <CopyValue text={token} />
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}
              {page === 'Secrets' && (
                <section className="panel pad form">
                  <h3>Environment secrets</h3>
                  <p className="hint">
                    Write-only encrypted values for {e.stage}. Saving the same name rotates its value. The
                    sample runs without secrets.
                  </p>
                  {can && (
                    <form
                      className="tools"
                      onSubmit={(ev) => {
                        ev.preventDefault()
                        const f = ev.currentTarget
                        change('/secrets', { env: e.id, ...Object.fromEntries(new FormData(f)) })
                        f.reset()
                      }}
                    >
                      <input
                        required
                        pattern="[A-Z][A-Z0-9_]{1,60}"
                        name="name"
                        placeholder="SECRET_NAME"
                      />
                      <input
                        required
                        type="password"
                        name="value"
                        autoComplete="new-password"
                        placeholder="Value"
                      />
                      <button className="btn" disabled={busy}>
                        Save secret
                      </button>
                    </form>
                  )}
                  {!e.secrets.length && <p>No secrets configured</p>}
                  {e.secrets.map((s) => (
                    <div className="strip" key={s.name}>
                      <code>{s.name}</code>Rotated {when(s.rotated)}
                    </div>
                  ))}
                </section>
              )}
              {page === 'Domains' && (
                <section className="panel pad form">
                  <h3>Domains</h3>
                  <p>{e.host}:8181 · Local HTTP</p>
                  <p className="hint">
                    Offline DNS exercise. Only .test names can be reserved. Enter the challenge as the
                    simulated TXT record to confirm ownership. No public certificate will be issued.
                  </p>
                  {can && (
                    <form
                      className="tools"
                      onSubmit={(ev) => {
                        ev.preventDefault()
                        change('/domains', {
                          env: e.id,
                          ...Object.fromEntries(new FormData(ev.currentTarget)),
                        })
                      }}
                    >
                      <input required name="host" placeholder="orbit.test" />
                      <button className="btn">Request verification</button>
                    </form>
                  )}
                  {!e.domains.length && (
                    <p className="muted">No custom domains yet. The local address stays available.</p>
                  )}
                  {e.domains.map((d) => (
                    <div key={d.host}>
                      <b>{d.host}</b> · Certificate {d.certificate}
                      {d.verified
                        ? ' · Verified'
                        : can && (
                            <form
                              className="tools"
                              onSubmit={(ev) => {
                                ev.preventDefault()
                                change('/domains', {
                                  env: e.id,
                                  host: d.host,
                                  ...Object.fromEntries(new FormData(ev.currentTarget)),
                                })
                              }}
                            >
                              <code>{d.challenge}</code>
                              <CopyValue text={d.challenge} />
                              <input name="txt" required placeholder="TXT value" />
                              <button className="btn">Verify</button>
                            </form>
                          )}
                    </div>
                  ))}
                </section>
              )}
              {page === 'Audit log' && (
                <div className="panel">
                  {fetching ? (
                    <Skeleton />
                  ) : !audit.length ? (
                    <Empty
                      title="No audit events"
                      detail="Deployment and settings activity will appear here."
                    />
                  ) : (
                    audit.map((a) => (
                      <div className="audit" key={a.seq}>
                        <b>
                          {a.actor} · {a.action}
                        </b>
                        <span>{when(a.at)}</span>
                        <code>{a.target}</code>
                        <small>Trace {a.trace}</small>
                      </div>
                    ))
                  )}
                  {!fetching && <Pager stack={stack} next={auditNext} move={move} />}
                </div>
              )}
            </>
          )}
        </div>
      </main>
      {notice && (
        <div className="toast" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}
      {modal && (
        <Modal
          title={modal}
          close={() => {
            open('')
            warn('')
          }}
        >
          {error && banner}
          {modal === 'Switch project' ? (
            <>
              {ws.projects.map((item) => (
                <button
                  key={item.id}
                  className="profile"
                  onClick={() => {
                    pick(item.id)
                    choose('production')
                    setHistory(undefined)
                    select('')
                    go('Overview')
                  }}
                >
                  <Orbit />
                  {item.id}
                  {item.id === p.id && <Check />}
                </button>
              ))}
              {actor.role === 'owner' && (
                <button className="btn primary" onClick={() => open('Import repository')}>
                  <Plus />
                  Import repository
                </button>
              )}
            </>
          ) : modal === 'Import repository' ? (
            <div className="form">
              <p>Approved GitHub App fixtures · main</p>
              {ws.approved.map((v) => (
                <div key={v.id} className="between">
                  <b>{v.id}</b>
                  {v.framework} {v.enabled ? '· port 3000 · /health' : '· detect only'}
                </div>
              ))}
              <button
                className="primary btn"
                onClick={() => change('/imports', { repo: 'nova-api', branch: 'main' })}
              >
                Import nova-api
              </button>
            </div>
          ) : modal === 'Local fixture' ? (
            <div className="form">
              <ShieldCheck />
              <p>
                Local test identities and reviewed Git commits only. GitHub and DNS are simulated. Releases
                use your local registry and Caddy.
              </p>
              <button className="btn" onClick={() => change('/logout', {})}>
                Switch identity
              </button>
            </div>
          ) : (
            <form
              className="form"
              onSubmit={(ev) => {
                ev.preventDefault()
                change(modal === 'Roll back' ? '/rollbacks' : '/deployments', {
                  env: e.id,
                  approve: true,
                  ...(modal === 'Roll back'
                    ? { digest: selected?.digest }
                    : {
                        sha: ws.revisions.find((r) => r.rev === (selected?.revision ?? rev))!.sha,
                        retry: selected?.id,
                      }),
                })
              }}
            >
              <p>
                {p.id} · <b>{e.stage}</b> · main
              </p>
              {review ? (
                <>
                  <strong>
                    Revision {selected?.revision} · {short(selected?.sha ?? '')}
                  </strong>
                  {modal === 'Roll back' && (
                    <>
                      <code>{selected?.digest}</code>
                      <p className="alert">
                        Rollback reuses this image. An incompatible database migration can break the
                        restored version.
                      </p>
                      {!e.compatible && <p>Blocked by the compatibility setting.</p>}
                    </>
                  )}
                </>
              ) : (
                ws.revisions.map((o) => (
                  <label className={'option ' + (rev === o.rev ? 'picked' : '')} key={o.sha}>
                    <input
                      type="radio"
                      name="revision"
                      checked={rev === o.rev}
                      onChange={() => revision(o.rev)}
                    />
                    <span>
                      <b>Revision {o.rev}</b>
                      <small>
                        {o.title}
                        {o.rev === 'B' ? ' · Fails /health' : ''}
                      </small>
                    </span>
                    <code>{short(o.sha)}</code>
                  </label>
                ))
              )}
              {e.stage === 'production' && (
                <label className="flexline">
                  <input type="checkbox" required />I approve this production change
                </label>
              )}
              <button disabled={busy || (modal === 'Roll back' && !e.compatible)} className="primary btn">
                {modal === 'Roll back'
                  ? 'Confirm rollback'
                  : review
                    ? 'Retry build'
                    : 'Deploy revision ' + rev}
              </button>
            </form>
          )}
        </Modal>
      )}
    </div>
  )
}
