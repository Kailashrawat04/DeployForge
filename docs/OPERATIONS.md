# Operations and reproducible tests

## Isolated native Linux test

The native verification driver creates a fresh password-protected database cluster, Redis server and registry in a private temporary directory, runs the fault tests in forge_drill, then starts a separate forge database for the end-to-end test. Its EXIT handler stops its own processes and removes only its temporary runtime directory. Use a disposable checkout with the listed loopback ports free. The test writes a local .env if missing. Never run the fault driver against an existing shared database or Redis.

The verified path used Debian Linux with Git, Node 24, PostgreSQL 17 client and server tools, Redis 8, Caddy 2, Docker Distribution registry 2, curl, Bash, k6 and a Chromium binary. Ensure initdb, pg_ctl, createdb, pg_dump, pg_restore, dropdb, docker-registry, redis-server and caddy are on PATH. Run as a regular user. For Debian, the versioned PostgreSQL binary directory is often outside PATH.

```bash
export PATH="/usr/lib/postgresql/17/bin:$PATH"
npm ci --ignore-scripts
npm run lint
npm run build
npm test
npx playwright install chromium
E2E=1 FULL_PROBE=1 bash tests/local-stack.sh
```

If you have Chromium already, set CHROMIUM_PATH to the full executable path. The emitter only writes screenshots when CAPTURE points to an existing directory. Native development with `npm run dev` expects PostgreSQL, Redis and the registry running separately. Use a dedicated forge database with admin migration privileges. Set PGHOST, PGDATABASE, PGUSER and PGPASSWORD to your **local test** cluster. Redis uses REDIS_PASSWORD from the generated file. No raw PostgreSQL or Redis ports are mapped by Compose.

Native development uses password mode unless explicitly set to fixture. On the local native test cluster, use `npm run password -- owner --native` after migration. This mode expects a loopback PostgreSQL server with database and administrator both named forge. The isolated shell harness deliberately selects fixture mode, which uses the same reviewed deployments. It also starts two additional password APIs for an integration check.

## Test matrix

| Check | Command | Expected outcome |
| --- | --- | --- |
| Unit tests | npm test | Eight checks cover source, scan, archive, signature, redaction, detection, password hashing and circuit recovery. The container suite is skipped by default. |
| Containers | TESTCONTAINERS=1 npm test | Isolated PostgreSQL and Redis containers plus a native Nest API and dispatcher. Requires Docker and a free API port. |
| Local routing | FULL_PROBE=1 npm run smoke | A healthy, B rejected with 503, C healthy, A restored in under 30 seconds. Zero samples of B. |
| Authorization | npm run test:integration | Synthetic signed events, duplicate and key conflicts, denied writes, revoked stream, cursor resume, secret isolation and scoped IDE action. |
| Browser | npm run e2e | A live, keyboard deploy B, filter logs, inspect width at 390 px, viewer cannot deploy. |
| Faults | bash tests/local-stack.sh | Two workers, cancellation, stale completion, expired lease, queue reconstruction, two controller interruption points, compatibility and scan failures. |
| Queue | npm run test:pressure | 100 requests over 10 projects, one worker at local capacity. Every admitted job reaches a recorded terminal result. |
| Read traffic | k6 run --summary-export=read.json --out csv=read.csv.gz tests/viewers.js | 100 viewers for 10 minutes. Authenticated reads and recurring SSE reconnects. API p95 under 400 ms, failed HTTP fraction under 1%, no invalid event order. |
| Soak | npm run test:soak | A half hour, deployment every 30 seconds, delayed reading, forced PR expiry every sixth cycle and service RSS sampling. |
| Recovery | npm run test:restore | Snapshot, AES-GCM round trip, restore into a new isolated database, verify signed images and compare routes. |
| Compose | npm run check:compose | Parse local and scale configurations. Inspect actual limits with docker inspect and docker stats on the Docker host. |

For pressure, soak and restore use the native setup with LOAD_FIXTURES=1, the local database environment and all services running. These tests need direct database access. The pressure test targets only bench-0-production through bench-9-production. The soak uses bench-9-preview. The restore script requires local access, uses a randomized scratch name and deletes its own restored database. The native test driver invokes the pressure, smoke, integration and recovery checks automatically.

Repeat load runs with a fresh synthetic identity set per trial. The k6 driver uses the currently ready release and reopens the event endpoint using the last sequence number. Its CSV does not contain session headers. Preserve a failure log for every nonterminal accepted UUID. Compare profile, commit, co-running tasks and machine before combining results. A superseded attempt is intentional when the reviewer requests a newer release before the old build finishes.

## Inspect and repair

```powershell
docker compose logs --tail=80 controller worker dispatcher
docker compose exec postgres psql -U forge -d forge
```

```sql
SELECT id, desired, observed, active, intent, health, switched_at
FROM environments WHERE active IS NOT NULL OR intent IS NOT NULL;
SELECT env,generation,revision,status,attempt,lease,error,trace
FROM releases ORDER BY created DESC LIMIT 15;
SELECT r.id,r.status,o.dispatched
FROM releases r LEFT JOIN outbox o ON r.id=o.job
WHERE r.status='queued' AND o.job IS NULL;
SELECT e.id FROM environments e JOIN releases r ON r.id=e.active
WHERE r.env<>e.id OR r.generation<>e.observed OR r.status<>'ready';
```

The last two queries should return no rows. Do not force a release to ready with SQL. Trace the job ID through the outbox, worker, controller and served revision.

| Incident | First action and recovery |
| --- | --- |
| Redis unavailable | Keep the current route. Restore Redis and dispatcher readiness. Verify queued outbox rows reappear by job ID. Load-shed if admission is at the configured maximum. |
| Worker lost | Inspect leases. A 12-second lease is renewed by the worker. The dispatcher retries up to three acquisitions. A dead worker cannot commit with an expired token. |
| Health failure | Inspect sanitized logs. Verify /health and X-Release at the live URL. Fix the dependency, submit a new approved SHA or restore a compatible image. |
| Interrupted switch | Compare intent and active to X-Release. Restore controller connectivity and let the lock holder reconcile. Stop promotion if a mismatch persists. |
| Capacity pressure | Pause new work and identify owners. Remove expired previews and build caches. Preserve live and rollback digests, backed-up data and redacted evidence. |
| Suspected integrity issue | Stop the affected worker and controller, isolate execution, preserve sanitized trace IDs, invalidate sessions and rotate affected keys. Verify the approved source and signed artifacts independently before restoring a healthy target. Record cause, owner and regression test. |

## Backup and hosted trial

The default Compose backup service runs on startup if a new snapshot is due and checks every 15 minutes. Each successful run streams a custom-format `pg_dump` through AES-256-GCM, uses a fresh nonce, then atomically renames the sealed file. It retains the newest seven successful snapshots. Sessions, IDE grants, login flows and throttle counters are excluded. The health check fails if no snapshot is newer than 26 hours. The dedicated database role can read all data in this private cluster. Keep other applications on separate clusters.

Check status and export a copy to a private, ignored folder. Run the final command only during an authorized restore drill on a trusted machine. It creates an unencrypted dump and refuses to overwrite a file.

```powershell
docker compose ps backups
docker compose logs --tail 10 backups
New-Item -ItemType Directory -Force .state/snapshots
docker compose cp backups:/backups/. .state/snapshots/
$copy = Get-ChildItem .state/snapshots/*.dfb | Sort-Object Name | Select-Object -Last 1
node scripts/backup.mjs open $copy.FullName .state/verified.dump
```

Retain an independent off-machine copy of the sealed data, registry and keys. Keep `BACKUP_KEY` separate from the exported snapshot. Database snapshots alone cannot reconstruct the registry, recover a lost vault key or undo a data migration. A local volume shares the host failure domain and the reset command removes it. For a recovery drill provision fresh PostgreSQL 17 with the same service roles, restore into an empty database using `pg_restore --no-owner --exit-on-error --dbname <isolated_database> .state/verified.dump`, verify the counts and image signatures, then dispose of plaintext securely. Never direct a drill at the serving database.


The local drill encrypts the database dump in a temporary directory and verifies its authentication tag before pg_restore. It checks all baseline release IDs, pulls retained signed images from the original local registry and compares restored routes to public health. It reports any legitimate state changes after the snapshot separately. The key exists only in process memory. The drill deliberately discards its encrypted file and test database.

A hosted design needs separate disposable execution hosts, private TLS between services, private ECR, encrypted S3 backups and a KMS policy. Preserve the signing public keys and sealed secret-key versions separately. Enable continuous PostgreSQL WAL archiving and test a point-in-time restore into an isolated network. While writes are paused, verify restored outbox, active IDs and registry digests. Reconcile candidate and served health before enabling routing. Measure missed transactions and elapsed time. Targets are a five-minute RPO and a one-hour RTO. The local drill cannot establish those targets.

### AWS planning estimate

This is a planning calculation for a small private US East (N. Virginia) Linux trial with no outside workloads. Prices must be rechecked in the AWS calculator before approval. No cloud account was used.

| Inventory | Monthly assumption | USD |
| --- | --- | ---: |
| EC2 control machine and separate trusted execution machine | 2 × t3.medium × 730 hours × $0.0416 | 60.74 |
| gp3 volumes | 2 × 30 GB × $0.08 | 4.80 |
| Private ECR | 10 GB × assumed $0.10 | 1.00 |
| Encrypted S3 | 20 GB × assumed $0.023 | 0.46 |
| Estimated subtotal | Before networking, monitoring and operations | **67.00** |

A 24-hour pro-rated subtotal at the same assumptions is about $2.20. Neither subtotal includes NAT, private service endpoints, IPv4, load balancers, database high availability, burst credits, requests, backups beyond the allowance, traffic, keys, log ingestion or taxes. Use a tagged inventory and budget alerts before provisioning. Get explicit cost and publication approval. This layout is for a trial only.

Teardown order is to disable ingress and jobs, export authorized evidence, revoke temporary roles, terminate instances, remove orphaned volumes and snapshots, remove ECR test images, expire S3 versions and incomplete uploads according to retention policy, then release endpoints, NAT resources, IP addresses, logs, test keys and networking. Verify every tagged resource and check billing after charges settle.

[EC2 Linux price example](https://docs.aws.amazon.com/prescriptive-guidance/latest/optimize-costs-microsoft-workloads/right-size-selection.html) · [EBS prices](https://aws.amazon.com/ebs/pricing/) · [ECR pricing](https://aws.amazon.com/ecr/pricing/) · [S3 pricing](https://aws.amazon.com/s3/pricing/) · [AWS calculator](https://calculator.aws/)
