# DeployForge handoff

The source archive is a standalone Git-ready snapshot. The compiled fixture has its own local Git history. Initialize project version control separately if required. Never add .env or data volumes.

Read README.md, docs/REPORT.md and the current working tree before changes. The measured commits precede the final evidence-only edits. Revision 9b3b728 supplied the original API, queue and smoke baseline. Revision 29e0e36 added the dashboard. The first interval used the older worker deadline. Subsequent runs included service timeouts, a native supervisor and fault tests. Revision 0a5cfb3 contains the upgraded dependencies, Linux runtime samples, aggregated metrics and a disposable native driver.

## Packaged revision

The archive verification used 84aa2c2. See docs/evidence/archive-tests.txt and archive-smoke.json. The application code and configuration remain unchanged after that run. The last dependency update, 7da959d, patches Jest’s development-only glob matchers. The final documentation commit includes the new audit, actual browser captures and the interrupted soak log. All release credentials and generated state are excluded.

The native suite and rollback flow are reproducible. A Docker daemon was absent. Live antivirus definitions, the hosted identity flow, Docker runtime constraints and the full-duration scale checks are still open. Two completed viewer runs gave different p95 results. The longest recent soak was interrupted after 37 successful cycles. Do not infer a 30-minute pass from the partial runs.

## Where to resume

1. Run a clean source verification with npm ci --ignore-scripts, npm run lint, npm run build and npm test.
2. On a Docker host use node scripts/setup.mjs, npm run check:compose, TESTCONTAINERS=1 npm test, npm run up, npm run password -- owner and npm run smoke. Stop the default stack and use npm run demo before npm run test:integration and npm run e2e. Windows environment-variable syntax is in README.md. Capture actual resource limits and verify the guest cannot reach control services before expanding the execution policy.
3. On native Linux use E2E=1 FULL_PROBE=1 bash tests/local-stack.sh. This starts disposable stores and runs the fault suite. Run pressure only on the bench fixtures. Repeat k6 on a named machine with the exact commit and independent capacity.
4. The known missed threshold is API read p95 below 400 ms under simultaneous compilation and viewer traffic. Investigate database waits and CPU saturation. Preserve failed sample evidence when reporting repeated tests.
5. Validate ClamAV with updated definitions and unavailable-scanner behavior, execute CI, verify image signatures and review all findings. Inspect the threat model before any hosting. No external action is authorized by this file.
