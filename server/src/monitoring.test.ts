import { createServer } from "node:http";
import { once } from "node:events";
import { createDockerBackend } from "./docker/client";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockBackend } from "./docker/client";
import { ContainerMonitors } from "./monitoring";

const folders: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "docklite-monitor-"));
  folders.push(dir);
  const backend = createMockBackend();
  const path = join(dir, "targets.json");
  return { backend, dir, path };
}
it("counts matching lines once, persists only rules, and reconnects once after stream loss", async () => {
  vi.useFakeTimers();
  const { backend, dir, path } = setup();
  const { id } = (await backend.listContainers())[0];
  const close = vi.fn();
  const subscribe = vi.spyOn(backend, "subscribeToContainerLogs").mockResolvedValue(close);
  const monitors = new ContainerMonitors(backend, path, "A");
  monitors.configure(id, ["panic", "exception"]);
  await vi.advanceTimersByTimeAsync(0);
  const [, receive, live] = subscribe.mock.calls[0];
  receive({
    containerId: id,
    lines: [
      { time: "t", msg: "PANIC private exception" },
      { time: "u", msg: "healthy" },
    ],
  });
  expect(monitors.status(id)).toMatchObject({ matches: 1, lastMatch: { pattern: "panic", time: "t" } });
  expect(readFileSync(join(dir, readdirSync(dir)[0]), "utf8")).not.toContain("private");
  live!.onEnd();
  live!.onEnd();
  await vi.advanceTimersByTimeAsync(15000);
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(1);
  monitors.close();
  expect(new ContainerMonitors(backend, path, "B").status(id)).toBeUndefined();
  const restored = new ContainerMonitors(backend, path, "A");
  expect(restored.settings(id).patterns).toEqual(["panic", "exception"]);
  restored.configure(id, []);
  await vi.advanceTimersByTimeAsync(30000);
  expect(subscribe).toHaveBeenCalledTimes(2);
});
it("closes a late stream immediately when its engine is no longer active", async () => {
  const { backend, path } = setup();
  const { id } = (await backend.listContainers())[0];
  let complete!: (fn: () => void) => void;
  const close = vi.fn();
  const stream = new Promise<() => void>((resolve) => {
    complete = resolve;
  });
  const subscribe = vi.spyOn(backend, "subscribeToContainerLogs").mockReturnValue(stream);
  const monitors = new ContainerMonitors(backend, path, "A");
  monitors.configure(id, ["panic"]);
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
  monitors.close();
  complete(close);
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});

it("sends only the requested Docker restart policy and follows new log lines through dockerode", async () => {
  const id = "ab".repeat(32);
  let written: unknown;
  let tail: string | null = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const prefix = "/containers/" + id;
    if (req.method === "GET" && url.pathname === prefix + "/json") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          Id: id,
          State: { Running: true },
          Config: { Tty: true },
          HostConfig: written ?? { RestartPolicy: { Name: "no", MaximumRetryCount: 0 } },
        }),
      );
    } else if (req.method === "POST" && url.pathname === prefix + "/update") {
      let body = "";
      for await (const data of req) body += data;
      written = JSON.parse(body);
      res.end("{}");
    } else if (url.pathname === prefix + "/logs") {
      tail = url.searchParams.get("tail");
      res.writeHead(200, { "Content-Type": "application/vnd.docker.raw-stream" });
      res.write("2026-01-01T01:00:00Z FATAL disk full\n");
    } else {
      res.writeHead(404);
      res.end("{}");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Test port unavailable");
  const { path } = setup();
  const backend = await createDockerBackend(
    { host: "127.0.0.1", port: addr.port, protocol: "http", socketPath: undefined },
    "http://127.0.0.1:" + addr.port,
  );
  const monitors = new ContainerMonitors(backend, path, "test");
  try {
    await backend.updatePolicy(id, { name: "on-failure", retries: 7 });
    expect(written).toEqual({ RestartPolicy: { Name: "on-failure", MaximumRetryCount: 7 } });
    expect((await backend.readPolicy(id)).policy).toEqual({ name: "on-failure", retries: 7 });
    monitors.configure(id, ["fatal"]);
    await vi.waitFor(() => expect(monitors.status(id)?.matches).toBe(1));
    expect(tail).toBe("0");
    expect(monitors.status(id)?.lastMatch?.pattern).toBe("fatal");
  } finally {
    monitors.close();
    server.closeAllConnections();
    server.close();
  }
});

it("saves a watch for every mock container, whatever its id looks like", async () => {
  const { backend, path } = setup();
  vi.spyOn(backend, "subscribeToContainerLogs").mockResolvedValue(vi.fn());
  const monitors = new ContainerMonitors(backend, path, "A");
  const rows = await backend.listContainers();
  for (const { id } of rows) monitors.configure(id, ["heartbeat"]);
  expect(rows.map(({ id }) => monitors.settings(id).patterns)).toEqual(rows.map(() => ["heartbeat"]));
  monitors.close();
});
