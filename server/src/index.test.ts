import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

function spawnServer(dir: string, port: number, env: NodeJS.ProcessEnv = {}) {
  return spawn("node_modules/.bin/tsx", ["server/src/index.ts"], { env: {
    ...process.env, DOCKLITE_ADAPTER: "mock", DOCKLITE_PORT: String(port), DOCKLITE_HOST: "127.0.0.1",
    DOCKLITE_AUTH_CONFIG_PATH: join(dir, "auth.json"), DOCKLITE_ENGINE_TARGETS_PATH: join(dir, "targets.json"),
    ...env,
  }, stdio: ["ignore", "pipe", "pipe"] });
}

// The launchers show users this line.
it.each([
  ["damaged login settings", "{}", {}, /^DockLite cannot start: The login settings in .*change the password in Settings\.$/m],
  [
    "no access to Docker",
    null,
    { DOCKLITE_ADAPTER: "", DOCKLITE_SYSTEM_DOCKER_SOCKET: "/nonexistent" },
    /^DockLite cannot start: Docker socket is not accessible at \/nonexistent$/m,
  ],
])("says on one line why it cannot start: %s", async (_label, config, env, reason) => {
  const dir = await mkdtemp(join(tmpdir(), "docklite-refusal-"));
  try {
    if (config) await writeFile(join(dir, "auth.json"), config, { mode: 0o600 });
    const server = spawnServer(dir, 0, env);
    let errors = "";
    server.stderr.on("data", (data: Buffer) => { errors += data.toString(); });
    const [code] = await once(server, "close");
    expect(code).toBe(1);
    expect(errors).toMatch(reason);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

// Against the real server process: index.ts starts one on import, so its upgrade handler cannot be tested in here.
describe("upgrade handling", () => {
  let port: number;
  let dir: string;
  let child: ChildProcess;

  beforeAll(async () => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("missing test port");
    port = address.port;
    await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
    dir = await mkdtemp(join(tmpdir(), "docklite-upgrade-"));
    const server = spawnServer(dir, port);
    child = server;
    await new Promise<void>((resolve, reject) => {
      server.stdout.on("data", (data: Buffer) => { if (data.toString().includes("listening on")) resolve(); });
      server.once("exit", (code) => reject(new Error(`server exited before listening: ${code}`)));
      server.once("error", reject);
    });
  }, 30_000);

  afterAll(async () => {
    if (child?.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  function openTerminal(origin?: string) {
    return new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/containers/a1b2c3d4e5f6/exec`, { origin });
      ws.on("open", () => {
        ws.close();
        resolve("open");
      });
      ws.on("error", (error: Error) => resolve(error.message));
    });
  }

  it("refuses a terminal to a page on another site", async () => {
    expect(await openTerminal("https://evil.example.com")).toContain("403");
  });

  it("opens a terminal for the app itself and for clients that send no origin", async () => {
    expect(await openTerminal(`http://127.0.0.1:${port}`)).toBe("open");
    // The Vite dev server: another port on this machine.
    expect(await openTerminal("http://localhost:8080")).toBe("open");
    expect(await openTerminal()).toBe("open");
  });

  it("rejects a malformed Host and continues serving requests", async () => {
    const socket = connect(port, "127.0.0.1");
    let response = "";
    socket.on("data", (data: Buffer) => { response += data.toString(); });
    await once(socket, "connect");
    socket.write("GET /api/containers/test/exec HTTP/1.1\r\nHost: a b\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    await once(socket, "close");
    expect(response).toContain("400 Bad Request");
    const result = await fetch(`http://127.0.0.1:${port}/api/auth/session`);
    expect(result.status).toBe(200);
  });

  // Last: it leaves login on for the shared server.
  it("refuses a terminal without a sign-in once login is required", async () => {
    const result = await fetch(`http://127.0.0.1:${port}/api/auth/login-required`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ required: true }),
    });
    expect(result.status).toBe(200);
    expect(await openTerminal()).toContain("401");
  });
});
