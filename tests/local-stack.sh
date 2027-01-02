#!/usr/bin/env bash
# One disposable Unix test process group. Run in an isolated checkout with a free loopback stack.
set -eu
for bin in node redis-server initdb pg_ctl createdb pg_restore pg_dump caddy docker-registry; do
  command -v "$bin" >/dev/null || { echo "Missing $bin"; exit 1; }
done
for port in 5432 6379 5000 3000 8080 8181 4100 4101 4102 4103 9108 9109 8182 9090; do
  if (: >/dev/tcp/127.0.0.1/"$port") 2>/dev/null; then echo "Port $port in use"; exit 1; fi
done
node scripts/setup.mjs
work="$(mktemp -d)"
chmod 700 "$work"
# Load generated credential values as data. Do not execute shell text from an env file.
while IFS='=' read -r k v; do
 case "$k" in REDIS_PASSWORD|POSTGRES_PASSWORD) export "$k=$v";; esac
done < .env
export AUTH_MODE=fixture PGHOST=127.0.0.1 PGPORT=5432 PGUSER=forge PGPASSWORD="$POSTGRES_PASSWORD"
export REDISCLI_AUTH="$REDIS_PASSWORD" LOAD_FIXTURES=1 NEXT_TELEMETRY_DISABLED=1 NO_PROXY=127.0.0.1,localhost,.localhost
finish(){
  if [[ -n "${demo_pid:-}" ]]; then
    kill "$demo_pid" 2>/dev/null || true
    wait "$demo_pid" 2>/dev/null || true
  fi
  for pid in ${redis_pid:-} ${registry_pid:-}; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  pg_ctl -D "$work/db" -m fast stop >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap finish EXIT
printf '%s\n' "$PGPASSWORD" > "$work/pass"
initdb -D "$work/db" -U forge -A scram-sha-256 --pwfile="$work/pass" --no-locale --encoding=UTF8 > "$work/init.log"
pg_ctl -D "$work/db" -o "-c unix_socket_directories='' -h 127.0.0.1" -l "$work/postgres.log" start
printf 'bind 127.0.0.1\nrequirepass %s\nsave ""\n' "$REDIS_PASSWORD" > "$work/redis.conf"
redis-server "$work/redis.conf" >"$work/redis.log" 2>&1 & redis_pid=$!
printf 'version: 0.1\nstorage:\n  filesystem:\n    rootdirectory: %s/images\nhttp:\n  addr: 127.0.0.1:5000\n  relativeurls: true\n' "$work" > "$work/registry.yml"
docker-registry serve "$work/registry.yml" > "$work/registry.log" 2>&1 & registry_pid=$!
export PGDATABASE=forge_drill
createdb forge_drill
node tests/drills.mjs
export PGDATABASE=forge
createdb forge
node scripts/dev.mjs & demo_pid=$!
for ((i=0;i<150;i++)); do
 if curl -sf http://127.0.0.1:4100/ready >/dev/null && curl -sf http://localhost:8080/api/ready >/dev/null && curl -sf -H 'Host: orbit-api-production.localhost' http://127.0.0.1:8181/health >/dev/null; then break; fi
 sleep 1
done
node scripts/smoke.mjs
node tests/integration.mjs
node tests/pressure.mjs
node tests/restore.mjs
DF_TEST_STACK=1 node tests/platform.mjs
if [[ "${E2E:-0}" == "1" ]]; then npm run e2e; fi

if [[ "${VIEWER_TRIAL:-0}" == "1" ]]; then
  K6_NO_USAGE_REPORT=true k6 run -q --summary-export=read.json --out csv=read.csv.gz tests/viewers.js
fi
