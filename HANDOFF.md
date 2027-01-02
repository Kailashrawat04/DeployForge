# DeployForge handoff

The source archive is a standalone Git-ready snapshot. The compiled fixture has its own local Git history. Initialize project version control separately if required. Never add .env or data volumes.

Start with [README.md](README.md), the [upgrade matrix](docs/UPGRADE.md) and the [verification record](docs/REPORT.md). Password login is the default. The demo and automated checkouts deliberately opt into synthetic identities. Older measurement artifacts remain for comparison.

## Remaining deployment checks

1. Run a clean source verification with npm ci --ignore-scripts, npm run lint, npm run build and npm test.
2. On a Docker host use node scripts/setup.mjs, npm run check:compose, TESTCONTAINERS=1 npm test, npm run up, npm run password -- owner and npm run smoke. Stop the default stack and use npm run demo before npm run test:integration and npm run e2e. Windows environment-variable syntax is in README.md. Capture actual resource limits and verify the guest cannot reach control services before expanding the execution policy.
3. On native Linux use E2E=1 FULL_PROBE=1 bash tests/local-stack.sh. This starts disposable stores and runs the fault suite. Run pressure only on the bench fixtures. Repeat k6 on a named machine with the exact commit and independent capacity.
4. The known missed threshold is API read p95 below 400 ms under simultaneous compilation and viewer traffic. Investigate database waits and CPU saturation. Preserve failed sample evidence when reporting repeated tests.
5. Validate ClamAV with updated definitions and unavailable-scanner behavior, execute CI, verify image signatures and review all findings. Inspect the threat model before any hosting. No external action is authorized by this file.
