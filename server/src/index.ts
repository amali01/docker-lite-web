import { WebSocketServer } from "ws";
import { createServer as createHttpServer } from "node:http";
import { config as loadEnv } from "dotenv";
import type { Duplex } from "node:stream";
import { createApp } from "./app";
import { EngineManager } from "./engine-manager";
import { AuthConfigStore, DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME } from "./auth/config";
import { DockLiteAuth } from "./auth/middleware";
import { assertBindIsServable, getRuntimeConfig } from "./runtime/config";
import { isTrustedOrigin } from "./http/origin";
import { BackendError } from "./types";
import { bridgeExec } from "./exec-bridge";

loadEnv({ path: "server/.env", quiet: true });

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown error";
}

function exitWithReason(error: unknown): never {
  console.error(error);
  // The launchers show this line. The format above depends on Node and on minifying.
  console.error(`DockLite cannot start: ${getErrorMessage(error)}`);
  // Not exitCode: a log stream that is already open would keep a server alive that never listens.
  process.exit(1);
}

function rejectUpgrade(socket: Duplex, statusCode: number, message: string) {
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusCode === 400 ? "Bad Request" : statusCode === 401 ? "Unauthorized" : "Forbidden"}\r\n` +
      "Connection: close\r\n" +
      "Content-Type: text/plain\r\n\r\n" +
      `${message}`,
  );
  socket.destroy();
}

async function main() {
  const engine = new EngineManager();
  const authConfigStore = new AuthConfigStore();
  const authConfig = await authConfigStore.read();
  const runtimeConfig = getRuntimeConfig();
  // Fail fast, before a socket is ever opened: never serve the Docker socket
  // off-loopback on the built-in password.
  assertBindIsServable(runtimeConfig.host, authConfig.defaultCredentialsActive);
  const auth = new DockLiteAuth({
    configStore: authConfigStore,
    // Only a loopback-bound instance may honor a disabled-login setting.
    allowAuthBypass: runtimeConfig.allowAuthBypass,
  });
  // Assigned once server/wss exist below; onShutdown defers to it so the app can
  // be created before them. Invoked only at request time, well after assignment.
  let shutdown = () => {};

  const app = createApp(engine, {
    auth,
    sameOriginMode: runtimeConfig.sameOriginMode,
    staticDir: runtimeConfig.staticDir,
    onShutdown: () => shutdown(),
  });
  const server = createHttpServer(app);
  const wss = new WebSocketServer({ noServer: true });

  shutdown = () => {
    console.log("Shutdown requested via API; stopping DockLite");
    // Terminate live terminals so the HTTP server can close promptly; SSE log
    // streams are held-open HTTP connections that the timed fallback reaps.
    for (const client of wss.clients) {
      client.terminate();
    }
    wss.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800).unref();
  };

  server.on("upgrade", async (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url || "", `http://${request.headers.host}`);
    } catch (error) {
      console.warn("Invalid WebSocket upgrade URL", getErrorMessage(error));
      rejectUpgrade(socket, 400, "Invalid WebSocket upgrade URL");
      return;
    }
    const match = url.pathname.match(/^\/api\/containers\/([^/]+)\/exec$/);

    if (!match) {
      socket.destroy();
      return;
    }

    // WebSockets are exempt from CORS, so this is the only thing standing
    // between a random web page and a root shell inside a container.
    if (!isTrustedOrigin(request.headers.origin, request.headers.host)) {
      rejectUpgrade(socket, 403, "WebSocket origin is not allowed by DockLite");
      return;
    }

    try {
      const resolved = await auth.resolveNodeRequest(request);
      auth.assertResolvedRequest(resolved);

      const containerId = match[1];
      const cols = parseInt(url.searchParams.get("cols") || "80", 10);
      const rows = parseInt(url.searchParams.get("rows") || "24", 10);

      wss.handleUpgrade(request, socket, head, async (ws) => {
        // Until the bridge owns the socket, an 'error' with no listener would crash Node.
        const logSetupError = (error: Error) => console.error("Exec WebSocket error", error);
        ws.on("error", logSetupError);
        try {
          const backend = await engine.getActiveBackend(url.searchParams.get("engine") ?? undefined);
          const { stream, exec } = await backend.execContainer(containerId, cols, rows);

          ws.off("error", logSetupError);
          if (ws.readyState !== ws.OPEN) {
            stream.on("error", (error: Error) => console.error("Exec stream error after the client left", error));
            stream.end();
            return;
          }
          bridgeExec(ws, { stream, exec });
        } catch (error) {
          if (error instanceof BackendError && error.status < 500) {
            console.warn("Exec refused:", error.message);
          } else {
            console.error("Exec error", error);
          }
          if (ws.readyState === ws.OPEN) {
            ws.send(`\r\n\x1b[31m[ERROR] Failed to start terminal: ${getErrorMessage(error)}\x1b[0m\r\n`);
          }
          ws.close();
        }
      });
    } catch (error) {
      const message = error instanceof BackendError ? error.message : "WebSocket upgrade rejected";
      const statusCode = error instanceof BackendError ? error.status : 403;
      rejectUpgrade(socket, statusCode, message);
    }
  });

  server.listen(runtimeConfig.port, runtimeConfig.host, async () => {
    const engineInfo = await engine.getEngineInfo().catch(exitWithReason);
    const connection = engineInfo.connected
      ? "connected"
      : `disconnected (${engineInfo.errorMessage ?? "unknown error"})`;
    console.log(
      `DockLite backend listening on http://${runtimeConfig.host}:${runtimeConfig.port} - Docker ${connection}`,
    );
    // Reachable on a loopback bind only — assertBindIsServable above refuses to
    // start otherwise, so this never prints the built-in password into the logs
    // of a network-exposed instance.
    if (authConfig.defaultCredentialsActive) {
      console.log(`Default admin credentials are active: ${DEFAULT_ADMIN_USERNAME} / ${DEFAULT_ADMIN_PASSWORD}`);
    }
  });
}

main().catch(exitWithReason);
