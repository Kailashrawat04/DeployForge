# Verification record

The reproducible release uses the local test profile. Test evidence is stored under [evidence](evidence). The measured results cover the reviewed fixture only. A task recorded as blocked, partial or designed has no passing proof.

## Current build · 28 December 2026

The code and deployment configurations at bd5687c were installed from a clean source archive. Only documentation, contract descriptions and test evidence changed afterward. The [32 control checklist](UPGRADE.md) explains which items were implemented, retained or limited to configuration. See the [test extracts](evidence/upgrade-tests.txt), [k6 summary](evidence/upgrade-k6.json) and [npm audit](evidence/upgrade-npm-audit.json).

| Check | Observed result |
| --- | --- |
| Install and build | 621 installed packages. ESLint, TypeScript, Next production build and eight unit tests passed. One Docker-dependent test skipped. npm audit reported zero advisories at the time of the run. npm also reported deprecations for ESLint 9, prom-client and node-abort-controller. |
| Native stack | PostgreSQL, Redis, local OCI registry, Caddy, Node services and Chromium ran as Linux processes. All 19 API, fault, backup and upgrade assertions reported PASS. All three Playwright scenarios passed. A separate browser check confirmed owner sign-in and revocation on password rotation. |
| Release controls | B returned 503 and A stayed active. C went live. Manual rollback to A reused its digest in 543 ms. In the preview drill, injected bad observations triggered one automatic rollback. The controller completed a real switch to A without a build. The drill exercised the threshold and switch using synthetic observations, without a prolonged physical outage. |
| Capacity | The queue admitted 100 of 100 jobs across ten projects. The newest ten became ready. Ninety earlier requests were superseded. None were dropped. Admission p95 was 81 ms. |
| Short viewer trial | k6 ran 100 virtual users for 35 seconds. Of 2,916 HTTP requests, zero failed. Deployment status reads measured 17.96 ms p95 and 60.11 ms p99. This short check does not establish sustained capacity or the p95 of every API endpoint. |
| Recovery | The backup service code sealed a PostgreSQL dump using the backup role, refused altered data and restored 111 of 111 release records in a drill lasting 1,936 ms. Thirteen images were verified against the existing registry and twelve active route IDs matched. The drill did not wait a day for the timer. |
| Infrastructure | Four Compose configurations and Caddy syntax validated. Two native APIs shared a session and rate limits, including with a cache outage. A local OTLP receiver got API spans. A Docker engine, Windows, collector UI, Docker DNS balancing, live dashboards and alert delivery were not exercised. |

The measurements below are historical, including a failed latency trial. They describe earlier builds and are retained for comparison.

## Earlier release checks from a fresh ZIP extraction

The application snapshot at commit 84aa2c2 passed the clean npm install, lint, TypeScript check, Next.js build, six Jest tests and the native PostgreSQL, Redis, registry and Caddy test sequence. The two browser tests ran with Playwright and Chromium 158. The Testcontainers case requires a Docker engine and was skipped.

| Check | Observed in the extracted project |
| --- | --- |
| [Release and rollback](evidence/archive-smoke.json) | All 60 one-second samples returned A. Direct checks also confirmed C at the same URL during the brief interval before rollback. The B candidate returned 503 and never served a sample. Rollback took **823 ms**, reused A’s digest and made zero build attempts. |
| [Two-worker faults, integration and browser](evidence/archive-tests.txt) | Fourteen fault and API assertions passed. Both browser scenarios passed, including mandatory owner approval, a failed B, filtering 503 logs, a viewer with no deploy action, publishing C and restoring A. |
| [Queue](evidence/archive-pressure.json) | 100 admitted, 90 superseded, 10 ready across all ten projects. Zero lost, timed out or rejected. Admission p95 was 129 ms. |
| [Restore](evidence/archive-restore.json) | 111 of 111 baseline records restored. All 14 retained images verified, 12 active routes matched and no route changed after the snapshot. The isolated drill took 1,135 ms. |
| [Full dependency audit](evidence/npm-audit-all.json) | An initial audit including development tools found moderate issues through Jest. Commit 7da959d pins updated glob and minimatch in that test dependency tree. The subsequent npm audit reported zero known advisories, including dev dependencies. The service code is identical to the browser-tested build. |

## Earlier release demonstration

| Test | Evidence and result |
| --- | --- |
| A, broken B, C, rollback A | [60-second probes](evidence/probes-60s.jsonl) recorded no B sample and no unavailable sample. B returned HTTP 503 during candidate checks. C served after the switch. A returned with its original digest and zero new build attempts in 1,222 ms. |
| Worker and controller failures | [Drills](evidence/drills.txt) cover out-of-order completion, cancellation, lease replacement, lost queue entry, two controller stop points, incompatible rollback and scanner unavailability. The stop-after-switch case changes the public route before the PostgreSQL update. Recovery finished from existing evidence. |
| Authorization | [Live API checks](evidence/integration.txt) include twenty identical webhook deliveries, one semantically identical second delivery, changed-body conflicts, cross-tenant denial, fork rejection, closed preview, log revocation and cursor recovery. |
| Backup | [Restore log](evidence/restore.json) shows 360 baseline rows and 360 restored, zero missing, 15 images verified and 12 matching active routes. One route changed after the snapshot during concurrent deployments. The drill took 1,293 ms. |
| Browser | [Desktop](evidence/dashboard.png), [failed B](evidence/failed-b.png) and [mobile](evidence/mobile.png) show real state. Captures include only synthetic account and release records. |
| Packages | [npm production audit](evidence/npm-audit-production.json) found zero known advisories after updates. This is a point-in-time dependency result. It provides no antivirus or image-scan assurance. |

## Queue pressure

Runs used Linux x86-64, Intel Xeon Platinum 8573C, PostgreSQL 17.12, Redis 8.0.2 and a single worker. Each run creates 100 operations over ten projects. The latest generation in each project should win. Times measure admission in milliseconds.

| Raw result | Admitted | Ready | Superseded | Dropped | Rejected / deferred / timed out | p50 | p95 | p99 | Peak building |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [1](evidence/pressure-1.json) | 100 | 10 | 90 | 0 | 0 / 0 / 0 | 130 | 447 | 492 | 1 |
| [2](evidence/pressure-2.json) | 100 | 10 | 90 | 0 | 0 / 0 / 0 | 93 | 284 | 336 | 1 |
| [3](evidence/pressure-3.json) | 100 | 10 | 90 | 0 | 0 / 0 / 0 | 104 | 135 | 185 | 1 |

All accepted jobs reached a terminal status. The workload intentionally supersedes older generations. It does not measure 100 fully compiled applications.

## Viewer runs

Each full k6 run creates 100 synthetic users for 10 minutes. The read metric times status GETs only. A separate assertion checks authorization and ordered SSE reconnects. No invalid cursor order appeared in the completed trials. Files include raw compressed k6 samples and summary JSON. The machine is shared with other build and test processes. Treat the readings as local observations.

| Result | HTTP requests | Unexpected failures | Read p50 | Read p95 | Read p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Initial, target missed](evidence/k6-1.json) | 43,400 | 19 timeouts | 44.68 ms | 622.96 ms | 1,380 ms |
| [Repeat, passed](evidence/k6-3.json) | 47,686 | 0 | 5.17 ms | 29.90 ms | 100.04 ms |

Trials 2 and 4 and the additional viewer run from the extracted archive were interrupted before k6 finalized their summaries. They are excluded from totals. The two complete viewer trials used earlier dependencies. Run three uninterrupted trials on the final lockfile before citing an SLO. The first run shared CPU with installation, TypeScript compilation and service restarts. The first soak recorded three unsuccessful candidates, three client timeouts with later server completion and one 401 after a membership change revoked the test user's session. See [the retained failures](evidence/soak-interrupted.jsonl). The build child deadline increased to 12 seconds, app startup to eight seconds and the soak client's timeout to 45 seconds. The controller records verification reasons and parallelizes two verified reads. [A second short record](evidence/soak-repeat-interrupted.jsonl) ends at the workspace restart. The [longest subsequent run](evidence/soak-longest-partial.jsonl) recorded 37 successful half-minute cycles over about 18 minutes before the execution environment stopped. The 30-minute stability target and post-run memory baseline remain unverified.

## Coverage and limitations

| Area | Status | Boundary |
| --- | --- | --- |
| Git history, compiler, registry, Ed25519, health gating, edge and rollback | Implemented locally | OCI application layers are executed by the bundled Node host. There is no general-purpose container runtime. |
| Next.js dashboard, NestJS, PostgreSQL, BullMQ and Redis, logs | Implemented locally | The API pages release history in batches of 1–50. Session auth, event streaming and app routes run on loopback. |
| Fixture identity, GitHub App repository discovery, DNS and certificates | Simulated | Synthetic identities, main-only approved Node fixture, .test TXT round trip and certificate label. No external installation, binding, publishing or ACME. |
| Framework detection | Implemented and limited | Node, static React, Next.js and Python are detected. Only the exact reviewed Node fixture executes. |
| PR routes and signed automation | Implemented against signed fixture events | PRs are isolated by hostname and stage. Forks are denied. Same environment and commit webhook submissions deduplicate across deliveries. |
| Secrets and IDE | Implemented with limits | Sealed values are write-only. The trusted app does not consume secrets. Tokens can only submit preview actions. |
| CPU, memory, budgets, logs | Implemented with limits | Linux runtime RSS and cumulative CPU sampling, service metrics, storage and build references. Budget bars warn. The API enforces admission quotas and the build worker limits concurrent work. Chart budgets are advisory. |
| OIDC, Prometheus, Grafana, OpenTelemetry | Configured, external validation pending | OIDC requires secret configuration and MFA. The trace exporter is optional. A local test receiver verified API span delivery. API spans and trace IDs are available. No hosted IdP, collector or paging recipient was tested. |
| Docker, scale Compose and Testcontainers | Configuration validated, engine checks blocked | No Docker daemon or socket in this workspace. Container cgroups, Docker Desktop, Windows, database volumes and CI remain unverified. Native tests use real processes and two worker slots for fault injection. |
| Antivirus, SBOM, Trivy and Cosign | Partial | Deterministic fixture checks and signature rejection tested. Live ClamAV definitions were unavailable. CI tooling has not run here. |
| Disaster recovery and security | Partial | Local encrypted database round trip verified. External backups, WAL recovery, independent registry restore, full disk, RAM exhaustion, multi-host partition fencing and hostile code isolation remain unverified. |
| AI help and remote infrastructure | Offline or planned | Local rule-based explanations only. No LLM, cloud trial, spending, public site or GitHub push. |

See [OPERATIONS.md](OPERATIONS.md) for commands, prerequisites, hosted cost assumptions and teardown.
