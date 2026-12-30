#!/usr/bin/env bash
set -euo pipefail
mkdir -p .reports
keys="$(mktemp -d)"
trap 'rm -rf -- "$keys"' EXIT
export COSIGN_PASSWORD="$(openssl rand -hex 32)"
cosign generate-key-pair --output-key-prefix "$keys/demo"
cp "$keys/demo.pub" .reports/
for name in api worker controller runner dispatcher logs web backups; do
 ref="deployforge-$name:latest"
 id="$(docker image inspect --format '{{.Id}}' "$ref")"
 test -n "$id"
 trivy image --format cyclonedx --output ".reports/$name.sbom.json" "$ref"
 trivy image --scanners vuln,secret --exit-code 1 --severity HIGH,CRITICAL --format json --output ".reports/$name.scan.json" "$ref"
 # Offline local test of the exact image ID and reports. No registry or public log writes.
 (cd .reports; printf '%s %s\n' "$name" "$id"; sha256sum "$name.sbom.json" "$name.scan.json") >".reports/$name.proof"
 cosign sign-blob --key "$keys/demo.key" --yes --tlog-upload=false --output-signature ".reports/$name.sig" ".reports/$name.proof"
 cosign verify-blob --key "$keys/demo.pub" --insecure-ignore-tlog --signature ".reports/$name.sig" ".reports/$name.proof"
 test "$id" = "$(docker image inspect --format '{{.Id}}' "$ref")"
done
trivy --version > .reports/trivy-version.txt
cosign version > .reports/cosign-version.txt
