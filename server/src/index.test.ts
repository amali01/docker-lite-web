import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { describe, expect, it } from "vitest";

describe("upgrade handling", () => {
  it("rejects a malformed Host and continues serving requests", async () => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("missing test port");
    const port = address.port;
    await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
    const dir = await mkdtemp(join(tmpdir(), "docklite-upgrade-"));
    const child = spawn("node_modules/.bin/tsx", ["server/src/index.ts"], { env: {
      ...process.env, DOCKLITE_ADAPTER: "mock", DOCKLITE_PORT: String(port), DOCKLITE_HOST: "127.0.0.1",
      DOCKLITE_AUTH_CONFIG_PATH: join(dir, "auth.json"), DOCKLITE_ENGINE_TARGETS_PATH: join(dir, "targets.json"),
    }, stdio: ["ignore", "pipe", "pipe"] });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.on("data", (data: Buffer) => { if (data.toString().includes("listening on")) resolve(); });
        child.once("exit", (code) => reject(new Error(`server exited before listening: ${code}`)));
        child.once("error", reject);
      });
      const socket = connect(port, "127.0.0.1");
      let response = "";
      socket.on("data", (data: Buffer) => { response += data.toString(); });
      await once(socket, "connect");
      socket.write("GET /api/containers/test/exec HTTP/1.1\r\nHost: a b\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      await once(socket, "close");
      expect(response).toContain("400 Bad Request");
      const result = await fetch(`http://127.0.0.1:${port}/api/auth/session`);
      expect(result.status).toBe(200);
    } finally {
      child.kill();
      await once(child, "exit").catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
