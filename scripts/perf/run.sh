#!/usr/bin/env bash
# Measure DockLite's server against the real local Docker daemon.
#
# Builds the server the way the install/portable scripts do (esbuild CJS),
# puts a counting proxy in front of the Docker socket, starts throwaway
# busybox containers named perf-<n>, and times every endpoint the UI polls
# with 0, 10 and 30 of them running. Results go to $PERF_OUT (default
# ~/.cache/docklite-perf) and are printed next to the previous run.
#
#   pnpm perf:measure                  # default counts 0 10 30
#   PERF_COUNTS="0 50" pnpm perf:measure
#
# Only containers this run creates are removed (tracked by id), and everything
# it starts is stopped on exit, even on failure. Linux only (/proc, GNU date).
# Takes ~2 minutes.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PERF_DIR="$REPO_ROOT/scripts/perf"
OUT_DIR="${PERF_OUT:-$HOME/.cache/docklite-perf}"
COUNTS="${PERF_COUNTS:-0 10 30}"
PORT="${PERF_PORT:-9301}"
IMAGE="busybox:1.37.0-musl"
# Unix socket paths are limited to ~108 bytes, so keep the work dir short.
WORK="$(mktemp -d /tmp/dl-perf.XXXXXX)"
SOCK="$WORK/docker.sock"
SERVER_PID="" PROXY_PID=""
CREATED=()   # ids of the containers this run started; the only ones cleanup removes

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null || true
  [ "${#CREATED[@]}" -gt 0 ] && docker rm -f "${CREATED[@]}" > /dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

command -v docker > /dev/null || { echo "docker not found" >&2; exit 1; }
if [ -n "$(docker ps -aq --filter "name=^perf-")" ]; then
  echo "containers named perf-* already exist; remove them first so the names are free" >&2
  exit 1
fi
# The proxy and the docker CLI must reach the same daemon: use the CLI's endpoint.
DOCKER_ENDPOINT="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
case "$DOCKER_ENDPOINT" in
  unix://*) DOCKER_SOCKET="${DOCKER_ENDPOINT#unix://}" ;;
  *) echo "unsupported Docker endpoint '$DOCKER_ENDPOINT' (needs a local unix socket)" >&2; exit 1 ;;
esac
docker image inspect "$IMAGE" > /dev/null 2>&1 || docker pull -q "$IMAGE" > /dev/null
mkdir -p "$OUT_DIR"

echo "==> Bundling server"
ESBUILD="$(find "$REPO_ROOT/node_modules/.pnpm" -path '*esbuild@*/node_modules/esbuild/bin/esbuild' | head -1)"
(cd "$WORK" && "$ESBUILD" "$REPO_ROOT/server/src/index.ts" --bundle --platform=node --format=cjs --minify \
  --outfile="$WORK/server.cjs" --log-level=error \
  --external:argon2 --external:dockerode --external:ssh2 --external:cpu-features \
  --external:bufferutil --external:utf-8-validate)

touch "$WORK/docker.log"
node "$PERF_DIR/docker-proxy.mjs" "$SOCK" "$WORK/docker.log" "$DOCKER_SOCKET" > "$WORK/proxy.out" 2>&1 &
PROXY_PID=$!
until grep -q ready "$WORK/proxy.out" 2>/dev/null; do
  kill -0 "$PROXY_PID" 2>/dev/null || { cat "$WORK/proxy.out" >&2; exit 1; }
  sleep 0.1
done

echo "==> Starting server"
START_NS=$(date +%s%N)
DOCKLITE_SYSTEM_DOCKER_SOCKET="$SOCK" DOCKLITE_HOST=127.0.0.1 DOCKLITE_PORT="$PORT" \
  DOCKLITE_AUTH_CONFIG_PATH="$WORK/auth.json" DOCKLITE_ENGINE_TARGETS_PATH="$WORK/targets.json" \
  NODE_PATH="$REPO_ROOT/node_modules" node "$WORK/server.cjs" > "$WORK/server.out" 2>&1 &
SERVER_PID=$!
until grep -q "listening on" "$WORK/server.out" 2>/dev/null; do
  kill -0 "$SERVER_PID" 2>/dev/null || { cat "$WORK/server.out" >&2; exit 1; }
  sleep 0.05
done
STARTUP_MS=$(( ($(date +%s%N) - START_NS) / 1000000 ))
sleep 3
IDLE_RSS_MB=$(( $(awk '/VmRSS/{print $2}' "/proc/$SERVER_PID/status") / 1024 ))

: > "$WORK/runs.jsonl"
for count in $COUNTS; do
  have=${#CREATED[@]}
  if [ "$count" -lt "$have" ]; then
    echo "PERF_COUNTS must be ascending" >&2
    exit 1
  fi
  echo "==> Measuring with $count running containers"
  for i in $(seq $((have + 1)) "$count"); do
    # Create, record, then start: a container that fails to start is still cleaned up.
    CREATED+=("$(docker create --name "perf-$i" "$IMAGE" sleep 3600)")
    docker start "${CREATED[-1]}" > /dev/null
  done
  sleep 2
  node "$PERF_DIR/bench.mjs" "http://127.0.0.1:$PORT" "$WORK/docker.log" "$count" >> "$WORK/runs.jsonl"
done

LABEL="$(git -C "$REPO_ROOT" describe --always --dirty 2>/dev/null || echo unknown)"
RESULT="$OUT_DIR/$(date +%Y%m%d-%H%M%S)-$LABEL.json"
PREVIOUS="$(ls -1t "$OUT_DIR"/*.json 2>/dev/null | head -1 || true)"
node -e '
  const fs = require("node:fs");
  const [runs, label, startupMs, idleRssMb, out] = process.argv.slice(1);
  const parsed = fs.readFileSync(runs, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  fs.writeFileSync(out, JSON.stringify({ label, date: new Date().toISOString(), startupMs: +startupMs, idleRssMb: +idleRssMb, runs: parsed }, null, 2));
' "$WORK/runs.jsonl" "$LABEL" "$STARTUP_MS" "$IDLE_RSS_MB" "$RESULT"

node "$PERF_DIR/report.mjs" "$RESULT" ${PREVIOUS:+"$PREVIOUS"}
echo "Saved $RESULT"
