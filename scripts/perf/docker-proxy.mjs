// Unix-socket proxy in front of the Docker socket that logs one line per
// Docker API request it forwards, so scripts/perf/run.sh can count how many
// daemon calls each DockLite endpoint triggers.
// Usage: node docker-proxy.mjs <listen-socket> <log-file> [upstream-socket]
import fs from "node:fs";
import net from "node:net";

const [listenPath, logPath, upstreamPath = "/var/run/docker.sock"] = process.argv.slice(2);
if (!listenPath || !logPath) {
  console.error("usage: node docker-proxy.mjs <listen-socket> <log-file> [upstream-socket]");
  process.exit(2);
}

try {
  fs.unlinkSync(listenPath);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const log = fs.createWriteStream(logPath, { flags: "a" });
// shortcut: request lines are matched per chunk, so one split across two chunks is missed and
// body text shaped like a request line would count. Fine for the small GETs the harness sends;
// parse the HTTP stream if exact counts for large or fragmented requests ever matter.
const requestLine = /(?:^|\r\n)(GET|POST|PUT|DELETE|HEAD) (\S+) HTTP\/1\.[01]/g;

net
  .createServer((client) => {
    const upstream = net.connect(upstreamPath);
    client.on("data", (chunk) => {
      for (const [, method, url] of chunk.toString("latin1").matchAll(requestLine)) {
        // Collapse ids and the API version so calls group by endpoint.
        const path = url.split("?")[0].replace(/\/v\d+\.\d+/, "").replace(/[0-9a-f]{12,64}/g, ":id");
        log.write(`${method} ${path}\n`);
      }
    });
    client.pipe(upstream).pipe(client);
    const close = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", close);
    upstream.on("error", close);
  })
  .listen(listenPath, () => console.log("proxy ready"));
