# DeployForge implementation checklist

Use [the quick start](../README.md) for a password-protected local workspace. Use the separate demo only for synthetic identities. See the [verification record](REPORT.md) for measured results, skipped checks and earlier evidence.

## Performance

| # | Request | Implementation and verification |
| --- | --- | --- |
| 1 | Redis caching | The API caches only usage aggregates for four seconds. Keys include database, organization, project, environment and generation. Authorization precedes the read. A separate Compose Redis cache uses LRU eviction. The native integration drill verifies hits and fallback when the cache is unreachable. |
| 2 | Debounce search | Release and log inputs wait 260 ms after typing. Clearing applies immediately. The browser test checks the number of search requests. |
| 3 | Lazy images | Profile photos use native lazy loading, asynchronous decoding and fixed dimensions. The dashboard illustration remains an inline vector. |
| 4 | WebP | Settings accepts optional JPEG, PNG and WebP photos up to 5 MB. The browser crops and downsizes before upload. Sharp validates the raster, removes metadata and produces 96 × 96 WebP. The API tests check format, dimensions, removal and access. There were no bundled photos to convert. |
| 5 | Pagination | Deployment history and owner audit events accept a descending `before` cursor and a limit of 1–50. Pass the response’s `next` value to continue. History searches the whole environment. Usage remains unfiltered. Workspace bootstrap still returns the user’s full project list. |
| 6 | N+1 queries | The workspace query groups domain and secret metadata for all visible environments in two sets. The number of SQL calls stays fixed as projects are added. An index supports each environment lookup. |
| 7 | Brotli | Production builds precompress JavaScript and CSS over 1 KiB when it saves bytes. The static server matches known assets, honors encoding negotiation and serves ordinary assets otherwise. Dynamic API responses and event streams stay uncompressed. |

## Dashboard

| # | Request | Implementation and verification |
| --- | --- | --- |
| 8 | Skeletons | The shell and table show placeholders during startup, filtering and pagination. Refreshes retain visible data. |
| 9 | Optimistic UI | Settings checkboxes reflect pending changes immediately, block duplicate saves and revert on error. The browser test delays and rejects a save. Deployment successes always require server confirmation. |
| 10 | Layout stability | Reserved image, hero and row dimensions plus a stable scrollbar gutter reduce movement. No numerical CLS target was measured. |
| 11 | Responsive layout | The sidebar collapses, controls wrap and narrow search controls stack. Browser tests check horizontal overflow at 390 and 360 pixels. |
| 12 | Empty states | Users can clear a filter, start an eligible first release or see why no audit, log, secret or domain records are available. |
| 13 | Transitions | Views enter over 160 ms. The reduced-motion preference disables animation. |

## Security

| # | Request | Implementation and verification |
| --- | --- | --- |
| 14 | Argon2id | `npm run password -- owner` generates a unique local password. Only its salted hash goes to PostgreSQL. Rotation revokes outstanding sessions and IDE tokens. See [security boundaries](SECURITY.md). |
| 15 | Server-side keys | Service-specific keys stay outside the frontend and executable fixture. The preview IDE credential is a deliberate short-lived, scoped user credential. |
| 16 | RBAC | Owner, maintainer and viewer checks run on the server. Only the release owner can change production settings. Cross-organization API and stream tests cover denials. |
| 17 | SQL safety | Request values are bound as parameters. Numeric page sizes and cursors are validated. Literal substring search handles quotes, percent and underscore without wildcard expansion. |
| 18 | Rate limits | Atomic PostgreSQL counters enforce windows across API replicas. Tests alternate failed sign-ins between two servers and verify HTTP 429. |
| 19 | Cookies | Default sign-in sets Secure, HttpOnly, SameSite Strict, one-hour expiry and a restricted API path. The synthetic HTTP fixture relaxes Secure for test clients. |

## Scaling

| # | Request | Implementation and verification |
| --- | --- | --- |
| 20 | Horizontal scaling | `npm run scale` configures two APIs, workers and controllers. Native tests exercised two APIs and competing worker processes. Docker replica behavior still needs a host test. |
| 21 | Job queue | BullMQ workers compile, scan and publish away from HTTP requests. The transactional outbox restores a lost queue entry. |
| 22 | Stateless servers | Sessions, throttling, history, deduplication and release state live outside API and web processes. No sticky session is required. Runtime child processes, the registry and data stores remain stateful. |
| 23 | Load balancing | Caddy discovers API addresses through DNS and uses round-robin balancing with passive failure suppression and timeouts. The native route and configuration passed checks. Multi-address Docker DNS was not exercised. |
| 24 | Circuit breakers | Cache and registry clients open independently after three consecutive failures, wait five seconds and permit a single recovery probe. Cache failure falls back to the database. Registry failure blocks unverified promotion. |
| 25 | Idempotency | Deployment, retry and rollback requests bind a key to a scoped request fingerprint. Duplicate webhook delivery and conflicting key tests are included. Clients retrying the same operation should retain the original key. |

## Reliability

| # | Request | Implementation and verification |
| --- | --- | --- |
| 26 | Automated backups | The Compose backup service creates encrypted PostgreSQL dumps and keeps seven snapshots. The drill exercises the same dump and decryption code and rejects modified data. The 24-hour schedule, off-host copies and registry recovery need separate checks. |
| 27 | Structured logs | JSON access records contain normalized route, method, duration, status and trace ID. Workers and controllers emit correlated job events. Request bodies, raw queries and tokens are excluded. |
| 28 | OpenTelemetry | Supply `OTEL_EXPORTER_OTLP_ENDPOINT` pointing to a trusted collector reachable on private service networks. API spans link to worker and promotion spans via persisted trace and span IDs. A local HTTP receiver verified API export. No external exporter is enabled by default. |
| 29 | Timeouts | SQL and pool waits are bounded. The API has a nine-second response deadline, browser requests have a ten-second timeout and the edge has an eleven-second header deadline. A timed-out write may have committed. Check history and retry with its original key. SSE has a separate reconnect window. |
| 30 | Integration tests | `tests/local-stack.sh` runs two-worker fault tests, API checks, queue pressure, restore and `tests/platform.mjs` on disposable local stores. Set `E2E=1` to include Chromium. |
| 31 | Automatic rollback | Settings enables recovery for a selected environment. After three spaced failed app checks, a compatible, previously verified release can be promoted without rebuilding. The integration drill injects observations and verifies the actual public route. See [controller rules](ARCHITECTURE.md). |
| 32 | API p95 | Prometheus collects a bounded route histogram across replicas. The Grafana dashboard shows five-minute p95 by route. The alert threshold is 400 ms sustained for five minutes. The native test verified metric emission. The dashboard and alert evaluation require the optional monitoring stack. |

### Find a slow route

Start monitoring as described in the README. Open **DeployForge release health** in Grafana and inspect **API p95 by route (5 min)**. Compare slow periods with the usage-cache chart and queue age. A trace ID from the response header can be matched with API and worker events. An idle route may have no samples. The client-side k6 read trend covers a narrower operation than the service histogram.

```promql
histogram_quantile(0.95, sum by (le, route) (rate(forge_api_request_duration_seconds_bucket[5m])))
```
