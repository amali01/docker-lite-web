// Times each endpoint the UI polls and counts the Docker API calls it triggers.
// Usage: node bench.mjs <base-url> <docker-log> <running-count>
// Prints one JSON object on stdout; scripts/perf/run.sh collects them.
import fs from "node:fs";

const [base, dockerLog, running] = process.argv.slice(2);
const dockerCalls = () => fs.readFileSync(dockerLog, "utf8").split("\n").filter(Boolean).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

async function timed(path) {
  const started = performance.now();
  const response = await fetch(base + path);
  const body = await response.text();
  return { ms: performance.now() - started, status: response.status, body };
}

const containers = JSON.parse((await timed("/api/containers")).body);
const target = containers.find((container) => container.status === "running") ?? containers[0];
// Let every server-side cache go stale, so "first" is the cost a poll pays after a quiet spell.
await new Promise((resolve) => setTimeout(resolve, 9000));

const endpoints = ["/api/containers", "/api/engine", "/api/images", "/api/volumes", "/api/networks"];
if (target) {
  endpoints.push(`/api/containers/${target.id}`, `/api/containers/${target.id}/inspect`, `/api/containers/${target.id}/stats`);
}

const rows = [];
for (const endpoint of endpoints) {
  const before = dockerCalls();
  const first = await timed(endpoint);
  await settle();
  const firstCalls = dockerCalls() - before;

  const repeatStart = dockerCalls();
  const repeats = [];
  for (let i = 0; i < 5; i += 1) repeats.push((await timed(endpoint)).ms);
  await settle();

  rows.push({
    endpoint: target ? endpoint.replace(target.id, ":id") : endpoint,
    status: first.status,
    firstMs: Math.round(first.ms * 10) / 10,
    repeatMs: Math.round((repeats.reduce((a, b) => a + b, 0) / repeats.length) * 10) / 10,
    dockerCallsFirst: firstCalls,
    dockerCallsPerRepeat: Math.round(((dockerCalls() - repeatStart) / repeats.length) * 10) / 10,
  });
}

console.log(JSON.stringify({ running: Number(running), containers: containers.length, rows }));
