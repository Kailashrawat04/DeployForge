# DeployForge

Deploy a reviewed Node.js revision, watch a failed candidate stay out of traffic, then restore a signed image without rebuilding. The dashboard runs on **http://localhost:8080**. The sample app has its own origin at **http://orbit-api-production.localhost:8181**.

![The release console with a live revision, a failed build and a rollback](docs/evidence/dashboard.png)

**Scope** — A local, single-machine release lab for three reviewed fixture commits. The web app, PostgreSQL transactions, Redis queue, compiler, registry, signing, HTTP candidates, health checks, proxy, and rollback all run locally. The application layer needs the bundled Node runner. GitHub discovery, identity selection and DNS verification use offline fixtures. Do not expose this stack to the internet, add real credentials, or run outside code. Review [the status and measured limits](docs/REPORT.md) before making any performance or security claim.

## Quick start on Windows

Use Windows PowerShell, Git, Node.js 24.14 or newer in the 24.x line, and Docker Desktop with Linux containers, WSL 2 and Compose v2. Use an empty folder on a local drive. A 16 GB laptop can start with 4 CPUs and 6–8 GB available to Docker. This is a starting allocation. The tested machine and unverified Docker checks are listed in the report.

From the folder containing the ZIP, run these commands once.

```powershell
Expand-Archive .\DeployForge.zip -DestinationPath .
Set-Location .\DeployForge
node -v
docker compose version
$env:COMPOSE_PARALLEL_LIMIT = "2"
npm.cmd ci --ignore-scripts
npm.cmd run up
docker compose ps
Start-Process "http://localhost:8080"
```

The first build downloads dependencies and base images. The setup script generates a private local `.env`, runs migrations and seeds Northstar, Southwind and the first A deployment. Leave `.env.example` alone. Keep the generated keys with the disposable volumes. Losing the signing or vault keys invalidates retained evidence or encrypted values. Never commit them. Use **localhost** in the address bar because the browser origin is checked.

### One-command demo

With the services running, use `npm.cmd run smoke`. This creates real operations on the demo production route. Set `$env:FULL_PROBE="1"` first for a minute of one-second probes. Clear it with `Remove-Item Env:FULL_PROBE` afterward.

| Step | Dashboard action | Verify at the same URL |
| --- | --- | --- |
| 1 | Open **New deployment**, choose A, approve and deploy. | Health returns 200 and revision A. |
| 2 | Choose B, approve, deploy, open Logs and search for 503. | The candidate fails. The live URL keeps A. |
| 3 | Deploy C. Open its row and copy the digest. | The live endpoint returns C after the controller verifies it. |
| 4 | On Overview choose **Roll back**, review the retained image and confirm. | A returns with its old digest. The operation has zero build attempts. |

The latest desired generation can exceed the serving generation after failure. A failed operation stays in history. If the domain does not resolve in a local tool, try Chromium or the direct check below.

```powershell
curl.exe -H "Host: orbit-api-production.localhost:8181" http://127.0.0.1:8181/health
docker compose logs --tail 80 api worker dispatcher controller
docker compose exec worker node -e "console.log(process.env.GIT_DIR)"
docker compose run --rm migrate
npm.cmd run check
npm.cmd run lint
npm.cmd test
npm.cmd run test:integration
npx.cmd playwright install chromium
npm.cmd run e2e
```

Re-running the migration service is idempotent. The integration test intentionally changes the preview environment and uses synthetic data. Run the browser check after the smoke test finishes on A. On the first visit, the dashboard chooses a local owner identity. **Local fixture → Switch identity** opens the role selector. Open the project switcher to import the second reviewed Node fixture. A viewer can inspect authorized releases and logs. The second organization cannot access Northstar's records. See [the role matrix](docs/ARCHITECTURE.md).

### Stop, restart, or discard

```powershell
npm.cmd run down
npm.cmd run up
```

Stopping keeps the database and registry. Use the following reset **only** to remove the two disposable Compose volumes and their data. It requires an explicit flag and retains the local key file.

```powershell
npm.cmd run reset -- --discard-demo
```

### Recovery and monitoring

- Under **Settings**, enable **Automatically roll back unhealthy releases** for an environment. The production owner must enable it. A verified earlier image and a compatible database are required. Keep the option off after a breaking migration.
- The default stack creates daily encrypted PostgreSQL snapshots. Copy them off the machine and protect the key separately. See [backup and restore](docs/OPERATIONS.md#backup-and-hosted-trial).
- Use **Deployments** to search all generations and move between pages. **Settings** also accepts an optional profile photo.

### Other profiles

- For a smaller setup, use the default profile, keep monitoring off and build one service at a time with `$env:COMPOSE_PARALLEL_LIMIT="1"`. Reduce the Docker memory allocation only after checking `docker stats`.
- To run two worker slots, two API processes and two cooperating controllers, stop the local profile and run `npm.cmd run scale`. This enables ten synthetic projects and delays C for the race exercise. Shut it down with `docker compose -f compose.yaml -f compose.scale.yaml down`. Each controller competes for the same per-environment PostgreSQL lock. Replicas share a failure domain.
- For optional metrics, run `docker compose -f compose.yaml -f compose.monitor.yaml up -d`. Sign in to http://localhost:3300 as admin with the generated GRAFANA_PASSWORD. The dashboard and alert rules are provisioned from infra. Shut down with the same two files and `down`.
- For native Linux testing without a daemon, see [the test and restore guide](docs/OPERATIONS.md). No paid account, public domain or GitHub token is needed.

## Repository guide

| Where | What to inspect |
| --- | --- |
| services/web and services/api | Next.js, Tailwind, NestJS, identity, policy and desired releases |
| services/dispatcher and services/worker | Durable outbox, BullMQ, lease guards, trusted compiler and evidence |
| services/controller and services/runner | Route intent, registry verification, candidates and HTTP traffic |
| services/logs | Revocable server-sent events and resume cursor |
| db, lib, fixtures | PostgreSQL migrations, common code and reproducible Git history |
| contracts | [OpenAPI v1](contracts/openapi.v1.yaml) and [event payloads](contracts/events.v1.json) |
| docs | [Architecture](docs/ARCHITECTURE.md), [threat model](docs/SECURITY.md), [operations and AWS estimate](docs/OPERATIONS.md) and [test evidence](docs/REPORT.md) |
| tests, scripts and .github | Unit, integration, load, recovery, browser and CI checks |

The archive deliberately excludes dependencies, running services, the generated Git object database, private credentials and database volumes. Use [HANDOFF.md](HANDOFF.md) for remaining work.
