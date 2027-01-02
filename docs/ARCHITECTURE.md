# Architecture and release invariants

## Changes in this build

The database holds durable release state, sessions, request windows and idempotency records. Neither the API nor the dashboard requires sticky sessions. The Caddy proxy refreshes API addresses every five seconds and selects replicas in round-robin order. The worker and controller can be replicated. The single local runtime owns its process and route map and reconciles from PostgreSQL after a restart. This still has one host failure domain.

When an owner opts in, the controller samples the current routed process directly through the runner. It locks the environment and records observations at least three seconds apart. A good observation clears the count. Three consecutive bad observations permit one recovery job for that active release. A uniqueness constraint prevents a second one. The controller requires a compatible database, a previous verified digest, no competing deployment and a matching active route. It will not automatically roll back an automatic recovery again. The regular promotion path verifies the image and public route before changing the recorded active release. An edge-only outage does not count as an application failure. A missing process still follows the normal restart path.

## Service ownership

```mermaid
flowchart TD
  Browser[Dashboard browser] --> Edge[Caddy]
  Edge --> Web[Next.js]
  Edge --> API[NestJS API]
  Edge --> Logs[Event stream]
  Git[Signed delivery] --> API
  API --> PG[(PostgreSQL)]
  API --> Cache[(Redis usage cache)]
  PG --> Backup[Encrypted daily snapshots]
  Logs --> PG
  PG --> Outbox[Dispatcher]
  Outbox --> Queue[(Redis and BullMQ)]
  Queue --> Worker[Build worker]
  Worker --> Builder[Compiler child]
  Worker --> PG
  Worker --> OCI[(Local registry)]
  PG --> Controller[Release controller]
  Controller --> PG
  Controller --> Runner[Runtime and route map]
  Runner --> OCI
  Guest[App browser] --> Edge
  Edge --> Runner
  Runner --> Slots[Reviewed Node processes]
```

The API controls intent and authorizes writes. It has no Docker access. The dispatcher can recover queue work without a browser. Workers run one task per slot and never choose the live URL. The controller serializes the choice of target. The runner checks signatures, loads a bounded application layer and owns the process map. Caddy has no administration listener. It forwards app traffic to the runner's host-based edge and strips credentials. The log service has read-only database grants and can close slow subscriptions independently. The local database and private registry remain single points of failure.

Each service has its own image definition and workspace. Native Node type stripping runs the checked TypeScript in the backend. Next builds the UI. The API uses NestJS decorators applied explicitly so the runtime does not need a decorator transpiler. The shared lib directory carries transport and policy utilities. There is one schema with restricted roles. The bootstrap service alone has migration authority.

## Data model

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ MEMBERS : grants
  MEMBERS ||--o{ SESSIONS : opens
  MEMBERS ||--o{ IDE_TOKENS : issues
  ORGANIZATIONS ||--o{ PROJECTS : owns
  PROJECTS ||--o{ ENVIRONMENTS : separates
  PROJECTS ||--o{ IMAGES : retains
  ENVIRONMENTS ||--o{ RELEASES : requests
  ENVIRONMENTS ||--o{ SECRETS : scopes
  ENVIRONMENTS ||--o{ DOMAINS : reserves
  RELEASES ||--o| OUTBOX : enqueues
  RELEASES ||--o{ EVENTS : records
  RELEASES ||--o{ RETRIES : deduplicates
  RELEASES o|--o{ DELIVERIES : triggers
```

A member belongs to one organization in this release. Environment IDs map to immutable hosts. A unique environment and generation pair orders attempts. The active ID and observed generation identify the serving release. The intent field records an interrupted switch. A digest is scoped by project. A deployment's parent links retries and rollbacks. A distinct audit table records actor, action, trace and target. A trigger invalidates sessions and IDE tokens on membership updates.

## Successful release

```mermaid
sequenceDiagram
  participant A as API
  participant P as PostgreSQL
  participant W as Queue and worker
  participant C as Controller
  participant E as Runner and edge
  A->>P: Lock environment and commit request plus outbox
  P-->>A: Durable operation ID
  P->>W: Dispatcher enqueues deployment ID
  W->>P: Claim fresh lease and token
  W->>W: Read approved Git objects, compile and scan
  W->>P: Persist signed manifest evidence if lease still valid
  C->>P: Commit intent for latest generation
  C->>P: Reacquire row and verify desired state
  C->>E: Fetch by digest, verify layer and probe candidate
  E-->>C: Healthy revision
  C->>E: Compare current target and switch
  C->>E: GET public health through Caddy
  C->>P: Store verified target, generation and switch time
```

## Reconciliation and rollback

```mermaid
sequenceDiagram
  participant P as PostgreSQL
  participant C as Restarted controller
  participant E as Runtime edge
  C->>P: Read intent and lock environment
  C->>E: Inspect observed target
  alt Desired release still eligible
    C->>E: Verify candidate or already switched target
    C->>E: Check served ID and revision
    C->>P: Finish without building again
  else Cancelled, stale or unhealthy
    C->>E: Restore the last verified target or remove route
    C->>P: Record failure and clear intent
  end
```

An explicit rollback creates another generation, with a reference to a prior ready digest in that environment. A compatibility flag must be true at request and promotion. The controller rechecks provenance and health. A database restore remains a separate operation. The compatibility flag is an operator assertion, so it cannot detect a destructive schema change automatically.

## Roles

| Operation | Viewer | Maintainer | Owner of release | Scoped IDE |
| --- | --- | --- | --- | --- |
| Read own organization status and sanitized events | Yes | Yes | Yes | No |
| Deploy approved preview | No | Yes | Yes | Bound preview only |
| Cancel or restore preview | No | Yes | Yes | No |
| Change production | No | No | Explicit approval for release and rollback | No |
| Rotate secrets or settings | No | Preview | Yes | No |
| Issue preview IDE token | No | Yes | Yes | No |
| Import or read audit | No | No | Yes | No |
| Access another organization | No | No | No | No |

A signed fixture push can submit only the approved main branch to preview. A matching non-fork PR gets a separate environment, with a 24-hour expiry. Event fixtures are in tests/integration.mjs. The trusted Git source is deterministic. The worker reconstructs a real local bare repository from three reviewed versions of fixtures/app.ts. The source policy uses exact Git objects and program bytes. In native mode inspect them with `git --git-dir=.state/approved.git log --oneline`.

## Interview walkthrough

- **Why can’t C win late?** The worker checks its token and unexpired lease. The controller rechecks the desired generation under the row lock. The runtime compares the target ID and rejects older generations. In the race test D is a new request for A after C, so the release ID proves which operation won even when a revision is reused.
- **Why restrict repositories?** Secrets never go into the compiler input. Only reviewed fixture bytes enter the local runner. A malicious build would require a disposable VM, restricted egress, isolated fetch and a separately reviewed trust chain. Local subprocess permissions alone cannot provide multi-tenant isolation.
- **Where can recovery fail?** PostgreSQL and the route map cannot share a transaction. Persisted intent and public HTTP verification close common crash windows. A runner restart can still interrupt traffic while images are reloaded. A network partition during a write needs stronger fencing before hosted use.
- **What should scale first?** Compare queue age, process CPU, database waits and API tail latency on separate capacity. Add worker machines if queue age increases while reads stay fast. Extra API replicas do not repair a missing transaction, and the local Caddy configuration does not guarantee even load balancing.
