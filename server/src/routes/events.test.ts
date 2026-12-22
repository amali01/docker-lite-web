import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceKind } from "../../../src/lib/api/types";
import { AuthConfigStore } from "../auth/config";
import { DockLiteAuth } from "../auth/middleware";
import { createMockBackend } from "../docker/client";
import { createEventsRouter } from "./events";

describe("GET /events", () => {
  let dir: string;
  let server: Server;
  let change: (kinds: ResourceKind[]) => void;
  let end: () => void;
  let signal: AbortSignal;
  const unsubscribe = vi.fn();

  async function start(allowAuthBypass: boolean) {
    const auth = new DockLiteAuth({
      configStore: new AuthConfigStore({ filePath: join(dir, "auth.json"), env: {} }),
      allowAuthBypass,
    });
    const backend = {
      ...createMockBackend(),
      subscribeToChanges: async (onChange: typeof change, onEnd: typeof end, listening: AbortSignal) => {
        signal = listening;
        change = onChange;
        end = onEnd;
        return unsubscribe;
      },
    };
    const app = express();
    app.use(createEventsRouter(async () => backend, auth));
    app.use(((error, _request, response, _next) => {
      response.status(error.status ?? 500).end();
    }) satisfies express.ErrorRequestHandler);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/events`);
  }

  beforeEach(async () => {
    unsubscribe.mockReset();
    dir = await mkdtemp(join(tmpdir(), "docklite-events-test-"));
  });
  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("says when it is listening, groups a burst into one message, and lets go of the engine at the end", async () => {
    const response = await start(true);
    if (!response.body) throw new Error("no body");
    let text = "";
    const reading = (async () => {
      for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) text += chunk;
    })();
    await vi.waitFor(() => expect(text).toBe("event: ready\ndata: null\n\n"));

    change(["containers"]);
    change(["containers", "images"]);
    await vi.waitFor(() => expect(text).toContain('event: change\ndata: ["containers","images"]\n\n'));
    expect(text.match(/event: change/g)).toHaveLength(1);

    end();
    await reading;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("tells the engine side to give up when the browser goes away", async () => {
    const response = await start(true);
    await vi.waitFor(() => expect(signal.aborted).toBe(false));
    await response.body?.cancel();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
  });

  it("refuses a caller who is not signed in", async () => {
    expect((await start(false)).status).toBe(401);
  });
});
