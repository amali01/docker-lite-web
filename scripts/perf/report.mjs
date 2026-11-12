// Prints a results file as a table, next to the previous run when one exists.
// Usage: node report.mjs <results.json> [previous-results.json]
import fs from "node:fs";

const [currentPath, previousPath] = process.argv.slice(2);
const current = JSON.parse(fs.readFileSync(currentPath, "utf8"));
const previous = previousPath ? JSON.parse(fs.readFileSync(previousPath, "utf8")) : null;

const ms = (value) => (value === undefined ? "-" : value >= 100 ? `${Math.round(value)} ms` : `${value} ms`);
const pad = (text, width) => String(text).padEnd(width);

console.log(`\nDockLite performance — ${current.label} (${current.date})`);
console.log(`startup ${current.startupMs} ms · idle memory ${current.idleRssMb} MB`);
if (previous) console.log(`compared with ${previous.label} (${previous.date}): startup ${previous.startupMs} ms · idle memory ${previous.idleRssMb} MB`);

for (const run of current.runs) {
  const before = previous?.runs.find((candidate) => candidate.running === run.running);
  console.log(`\n${run.running} running containers (${run.containers} total)`);
  console.log(
    `  ${pad("endpoint", 30)}${pad("first", 12)}${pad("repeat", 12)}${pad("docker calls", 14)}${previous ? "previous first / repeat" : ""}`,
  );
  for (const row of run.rows) {
    const old = before?.rows.find((candidate) => candidate.endpoint === row.endpoint);
    const calls = `${row.dockerCallsFirst} / ${row.dockerCallsPerRepeat}`;
    const comparison = old ? `${ms(old.firstMs)} / ${ms(old.repeatMs)}` : "";
    console.log(`  ${pad(row.endpoint, 30)}${pad(ms(row.firstMs), 12)}${pad(ms(row.repeatMs), 12)}${pad(calls, 14)}${comparison}`);
  }
}
console.log("\nfirst = a call after every cache went stale; repeat = average of 5 back-to-back calls;");
console.log("docker calls = daemon requests on the first call / per repeat call.\n");
