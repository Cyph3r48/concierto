#!/usr/bin/env bash
# Runs the offline end-to-end in a fresh network namespace: `unshare -rn` gives the process a
# private network stack with only a down loopback device, so the kernel has no route out. If any
# step tried to reach the network it would fail there, and the run fails with it.
# No sudo: -r maps the caller to root inside a new user namespace.
set -euo pipefail
cd "$(dirname "$0")/.."
unset $(env | grep -oE '^(VIDLAB|APIFY|ELEVENLABS)[A-Z_]*' || true)
exec unshare -rn bash -c 'ip link set lo up && exec bun run scripts/offline-e2e.ts --probe-network "$@"' _ "$@"
