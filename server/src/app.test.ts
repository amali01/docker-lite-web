import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app";
import { AuthConfigStore } from "./auth/config";
import { DockLiteAuth } from "./auth/middleware";
import { EngineManager, getDefaultEngineTargets } from "./engine-manager";
import { EngineTargetStore } from "./engine-targets/store";
import type { EngineTargetProfileInput } from "./engine-targets/types";

function createBuiltInTargetInputs(): EngineTargetProfileInput[] {
  const timestamp = "2026-03-31T12:00:00.000Z";

  return getDefaultEngineTargets().map((target) => ({
    id: target.id,
    label: target.label,
    kind: "local" as const,
    enabled: true,
    lastHealth: {
      status: target.adapter === "mock" ? ("healthy" as const) : ("unknown" as const),
      message: target.adapter === "mock" ? "Connected" : "Built-in target not tested yet",
      checkedAt: timestamp,
    },
    connection: {
      socketPath: target.socketPath,
    },
  }));
}

// An EngineManager's constructor kicks off a background engine-target store
// load-and-persist. A test that never touches the engine (an auth rejection,
// say) finishes with that write still in flight, and deleting the temp dir out
// from under it fails with ENOTEMPTY. Every manager a test builds is registered
// here so cleanup can await it settling first.
const liveBackends: EngineManager[] = [];

function trackBackend(backend: EngineManager): EngineManager {
  liveBackends.push(backend);
  return backend;
}

async function drainBackends() {
  // A backend that failed to come up is fine — we only need its pending store
  // write to have settled before the directory goes away.
  await Promise.all(liveBackends.map((backend) => backend.getActiveBackend().catch(() => {})));
  liveBackends.length = 0;
}

interface CreateTestAppOptions {
  onShutdown?: () => void;
  allowAuthBypass?: boolean;
  sameOriginMode?: boolean;
  staticDir?: string;
}

async function createTestApp(options: CreateTestAppOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), "docklite-app-test-"));
  const targets = getDefaultEngineTargets();
  const backend = trackBackend(new EngineManager(
    targets,
    undefined,
    new EngineTargetStore({
      filePath: join(dir, "engine-targets.json"),
      builtInTargets: createBuiltInTargetInputs(),
    }),
  ));

  const authConfigStore = new AuthConfigStore({
    filePath: join(dir, "auth-config.json"),
    env: {
      DOCKLITE_ADMIN_USERNAME: "admin",
      DOCKLITE_ADMIN_PASSWORD: "admin",
      DOCKLITE_AUTH_JWT_SECRET: "test-secret-at-least-16-chars",
    },
  });
  const auth = new DockLiteAuth({
    configStore: authConfigStore,
    allowAuthBypass: options.allowAuthBypass,
  });

  return {
    dir,
    backend,
    auth,
    authConfigStore,
    app: createApp(backend, {
      auth,
      onShutdown: options.onShutdown,
      sameOriginMode: options.sameOriginMode,
      staticDir: options.staticDir,
    }),
  };
}

async function createAuthenticatedApi(app: ReturnType<typeof createApp>) {
  const loginResponse = await request(app)
    .post("/api/auth/login")
    .send({
      username: "admin",
      password: "admin",
    });

  expect(loginResponse.status).toBe(200);

  const authHeader = {
    Authorization: `Bearer ${loginResponse.body.token as string}`,
  };

  return {
    get: (path: string) => request(app).get(path).set(authHeader),
    post: (path: string) => request(app).post(path).set(authHeader),
    put: (path: string) => request(app).put(path).set(authHeader),
    patch: (path: string) => request(app).patch(path).set(authHeader),
    delete: (path: string) => request(app).delete(path).set(authHeader),
  };
}

describe("DockLite backend app", () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    await drainBackends();
    await Promise.all(tmpDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tmpDirs.length = 0;
  });

  it("opens the live log stream with a single-use ticket when login is required", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);
    const [{ id }] = (await api.get("/api/containers")).body;
    const { ticket } = (await api.post("/api/auth/stream-ticket")).body;
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    const stream = new AbortController();
    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/containers/${id}/logs/stream?ticket=${encodeURIComponent(ticket)}`,
        { signal: stream.signal },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
    } finally {
      stream.abort();
      server.closeAllConnections();
      server.close();
    }
  });

  it("refuses an image removal with an unknown field instead of deleting the whole image", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);
    const [{ id }] = (await api.get("/api/images")).body;
    const response = await api.delete("/api/images/" + encodeURIComponent(id)).send({ tagName: "one:v1" });
    expect(response.status).toBe(400);
    const after = (await api.get("/api/images")).body.map((image: { id: string }) => image.id);
    expect(after).toContain(id);
  });

  it("requires auth for client error reports, then accepts one", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const report = { kind: "error", message: "boom" };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await request(app).post("/api/client-errors").send(report)).status).toBe(401);
    expect(error).not.toHaveBeenCalled();

    const api = await createAuthenticatedApi(app);
    expect((await api.post("/api/client-errors").send(report)).status).toBe(204);
    expect(error).toHaveBeenCalledWith("[client-error] error boom @ unknown");
    error.mockRestore();
  });

  it("rejects an unauthenticated shutdown request", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);

    const response = await request(app).post("/api/shutdown");

    expect(response.status).toBe(401);
  });

  it("accepts an authenticated shutdown and invokes onShutdown after responding", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    let shutdownCalls = 0;
    const { app, dir } = await createTestApp({
      onShutdown: () => {
        shutdownCalls += 1;
      },
    });
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const response = await api.post("/api/shutdown");

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ stopping: true });
    // onShutdown runs on the response 'finish' event, just after the body flushes.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shutdownCalls).toBe(1);
  });

  it("bypasses auth on a loopback instance when login is disabled", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir, authConfigStore } = await createTestApp({ allowAuthBypass: true });
    tmpDirs.push(dir);
    await authConfigStore.write({ ...(await authConfigStore.read()), loginRequired: false });

    const engine = await request(app).get("/api/engine");
    expect(engine.status).toBe(200);

    const session = await request(app).get("/api/auth/session");
    expect(session.body.authenticated).toBe(true);
  });

  it("still requires auth when login is disabled but bypass is not allowed (remote bind)", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir, authConfigStore } = await createTestApp({ allowAuthBypass: false });
    tmpDirs.push(dir);
    await authConfigStore.write({ ...(await authConfigStore.read()), loginRequired: false });

    expect((await request(app).get("/api/engine")).status).toBe(401);
    // And the toggle refuses to (re-)disable while bypass is not allowed.
    const api = await createAuthenticatedApi(app);
    const rejected = await api.post("/api/auth/login-required").send({ required: false });
    expect(rejected.status).toBe(400);
  });

  it("still requires auth for a fresh login-off config when bypass is not allowed", async () => {
    // The fresh install default is loginRequired:false. On a non-loopback bind
    // (allowAuthBypass:false) that default must NOT open the instance — this
    // exercises the real createInitialConfig path, not a hand-written flag.
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir, authConfigStore } = await createTestApp({ allowAuthBypass: false });
    tmpDirs.push(dir);

    expect((await authConfigStore.read()).loginRequired).toBe(false);
    expect((await request(app).get("/api/engine")).status).toBe(401);
  });

  it("requires auth for a pre-feature config with no loginRequired key (fail-closed migration)", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const dir = await mkdtemp(join(tmpdir(), "docklite-app-test-"));
    tmpDirs.push(dir);
    // A config file written before this feature existed — no loginRequired field.
    await writeFile(
      join(dir, "auth-config.json"),
      JSON.stringify({
        adminUsername: "admin",
        adminPasswordHash: "x",
        authVersion: 1,
        jwtSecret: "test-secret-at-least-16-chars",
        defaultCredentialsActive: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const backend = trackBackend(
      new EngineManager(
        getDefaultEngineTargets(),
        undefined,
        new EngineTargetStore({
          filePath: join(dir, "engine-targets.json"),
          builtInTargets: createBuiltInTargetInputs(),
        }),
      ),
    );
    const auth = new DockLiteAuth({
      configStore: new AuthConfigStore({ filePath: join(dir, "auth-config.json") }),
      allowAuthBypass: true,
    });
    const app = createApp(backend, { auth });

    expect((await request(app).get("/api/engine")).status).toBe(401);
  });

  it("revokes existing tokens when login is re-enabled", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp({ allowAuthBypass: true });
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    // Disable, then re-enable — the second call bumps authVersion.
    expect((await api.post("/api/auth/login-required").send({ required: false })).status).toBe(200);
    expect((await api.post("/api/auth/login-required").send({ required: true })).status).toBe(200);

    // The token minted before re-enabling is now rejected.
    expect((await api.get("/api/engine")).status).toBe(401);
  });

  it("returns engine info", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const response = await api.get("/api/engine");

    expect(response.status).toBe(200);
    expect(response.body.connected).toBe(true);
    expect(response.body.dockerVersion).toBeTruthy();
  });

  it("validates container run payloads", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const response = await api.post("/api/containers/run").send({
      image: "",
      ports: [],
      envVars: [],
      volumes: [],
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("invalid_request");
  });

  it("binds policy changes to the current engine, container and last read policy", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir, backend } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);
    const { engineRevision } = await backend.getEngineInfo();
    const { id } = (await api.get("/api/containers")).body[0];
    const path = "/api/containers/" + id + "/monitoring";
    const { body: before } = await api.get(path).expect(200);
    const put = () => api.put(path).set("X-DockLite-Engine", engineRevision);
    const change = { kind: "policy", id, expected: before.policy, policy: { name: "on-failure", retries: 3 } };
    await api.put(path).send(change).expect(409);
    await put()
      .send({ ...change, id: "changed" })
      .expect(409);
    await put()
      .send({ ...change, policy: { name: "always", retries: 4 } })
      .expect(400);
    await put().send(change).expect(200);
    await put().send(change).expect(409);
    expect((await api.get(path)).body.policy).toEqual(change.policy);
    await put()
      .send({ kind: "logs", id, expected: [], patterns: [" "] })
      .expect(400);
    await put()
      .send({ kind: "logs", id, expected: [], patterns: ["panic"] })
      .expect(200);
    const old = await backend.getActiveBackend();
    await backend.selectTarget((await backend.getEngineInfo()).selectedEngineId);
    expect(old.monitoring?.status(id)).toBeUndefined();
    await put().send(change).expect(409);
    expect((await api.get(path)).body.patterns).toEqual(["panic"]);
    (await backend.getActiveBackend()).monitoring?.close();
  });

  it("creates and lists mock resources", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const runResponse = await api.post("/api/containers/run").send({
      image: "busybox:latest",
      name: "smoke-container",
      ports: [{ host: "8081", container: "80" }],
      envVars: [],
      volumes: [],
    });

    expect(runResponse.status).toBe(201);
    expect(runResponse.body.name).toBe("smoke-container");

    const listResponse = await api.get("/api/containers");

    expect(listResponse.status).toBe(200);
    expect(listResponse.body.some((container: { name: string }) => container.name === "smoke-container")).toBe(true);
  });

  it("reports disk usage, and clears the build cache only for the engine the caller confirmed", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);
    const clear = () => api.post("/api/disk-usage/clear-build-cache");
    const read = () => api.get("/api/disk-usage");

    expect((await request(app).get("/api/disk-usage")).status).toBe(401);
    expect((await request(app).post("/api/disk-usage/clear-build-cache")).status).toBe(401);
    const before = (await read()).body.buildCache.sizeBytes;
    expect(before).toBeGreaterThan(0);
    expect((await clear()).status).toBe(409);
    expect((await clear().set("X-DockLite-Engine", "another-engine")).status).toBe(409);
    expect((await read()).body.buildCache.sizeBytes).toBe(before);

    const { engineRevision } = (await api.get("/api/engine")).body;
    const cleared = await clear().set("X-DockLite-Engine", engineRevision);
    expect(cleared.body).toEqual({ freedBytes: before });
    expect((await read()).body.buildCache.sizeBytes).toBe(0);
  });

  it("returns available engine targets", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const response = await api.get("/api/engine/targets");

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body[0]).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        label: expect.any(String),
        endpoint: expect.any(String),
        active: expect.any(Boolean),
      }),
    );
  });

  it("creates, tests, updates, and deletes a saved engine target", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const createResponse = await api.post("/api/engine/targets").send({
      kind: "local",
      label: "Remote Mock Docker",
      socketPath: "/tmp/mock-docker.sock",
    });

    expect(createResponse.status).toBe(201);
    expect(createResponse.body).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        label: "Remote Mock Docker",
        endpoint: "unix:///tmp/mock-docker.sock",
        kind: "local",
        source: "saved",
      }),
    );

    const createdTargetId = createResponse.body.id as string;

    const testResponse = await api.post("/api/engine/targets/test").send({
      kind: "local",
      label: "Test Mock Docker",
      socketPath: "/tmp/test-mock-docker.sock",
    });

    expect(testResponse.status).toBe(200);
    expect(testResponse.body).toEqual(
      expect.objectContaining({
        status: "healthy",
        message: expect.any(String),
      }),
    );

    const retestResponse = await api.post(`/api/engine/targets/${createdTargetId}/test`);

    expect(retestResponse.status).toBe(200);
    expect(retestResponse.body).toEqual(
      expect.objectContaining({
        status: "healthy",
      }),
    );

    const updateResponse = await api.patch(`/api/engine/targets/${createdTargetId}`).send({
      kind: "local",
      label: "Updated Mock Docker",
      socketPath: "/tmp/updated-mock-docker.sock",
    });

    expect(updateResponse.status).toBe(200);
    expect(updateResponse.body).toEqual(
      expect.objectContaining({
        id: createdTargetId,
        label: "Updated Mock Docker",
        endpoint: "unix:///tmp/updated-mock-docker.sock",
      }),
    );

    const listResponse = await api.get("/api/engine/targets");
    expect(listResponse.status).toBe(200);
    expect(listResponse.body.some((target: { id: string }) => target.id === createdTargetId)).toBe(true);

    const deleteResponse = await api.delete(`/api/engine/targets/${createdTargetId}`);
    expect(deleteResponse.status).toBe(204);

    const afterDeleteResponse = await api.get("/api/engine/targets");
    expect(afterDeleteResponse.status).toBe(200);
    expect(afterDeleteResponse.body.some((target: { id: string }) => target.id === createdTargetId)).toBe(false);
  });

  it("switches the active engine target", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    process.env.DOCKLITE_DOCKER_SOCKET = "/var/run/docker.sock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const targetsResponse = await api.get("/api/engine/targets");
    expect(targetsResponse.status).toBe(200);
    expect(targetsResponse.body.length).toBeGreaterThan(1);

    const nextTarget = targetsResponse.body.find((target: { active: boolean }) => !target.active);
    expect(nextTarget).toBeTruthy();

    const switchResponse = await api
      .post("/api/engine/select")
      .send({ targetId: nextTarget.id });

    expect(switchResponse.status).toBe(200);
    expect(switchResponse.body.endpoint).toBe(nextTarget.endpoint);

    const selectedResponse = await api.get("/api/engine");
    expect(selectedResponse.status).toBe(200);
    expect(selectedResponse.body.endpoint).toBe(nextTarget.endpoint);
  });

  it("selects a saved engine target by id", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const createResponse = await api.post("/api/engine/targets").send({
      kind: "local",
      label: "Selectable Mock Docker",
      socketPath: "/tmp/selectable-mock-docker.sock",
    });

    expect(createResponse.status).toBe(201);

    const targetId = createResponse.body.id as string;
    const switchResponse = await api.post("/api/engine/select").send({ targetId });

    expect(switchResponse.status).toBe(200);
    expect(switchResponse.body.selectedEngineId).toBe(targetId);
    expect(switchResponse.body.endpoint).toBe("unix:///tmp/selectable-mock-docker.sock");

    const targetsResponse = await api.get("/api/engine/targets");
    expect(targetsResponse.status).toBe(200);
    expect(targetsResponse.body.find((target: { id: string }) => target.id === targetId)?.active).toBe(true);
  });

  it("selects a saved tcp tls engine target by id", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const createResponse = await api.post("/api/engine/targets").send({
      kind: "tcpTls",
      label: "Prod TLS Docker",
      host: "prod.example.internal",
      port: 2376,
      tlsMode: "serverOnly",
      // Credential paths are constrained to the allowlisted credential
      // directories (CODE-AUDIT.md M19), so this names one instead of /tmp.
      caPath: join(process.cwd(), "server", "data", "credentials", "prod-ca.pem"),
      certPath: null,
      keyPath: null,
    });

    expect(createResponse.status).toBe(201);

    const targetId = createResponse.body.id as string;
    const switchResponse = await api.post("/api/engine/select").send({ targetId });

    expect(switchResponse.status).toBe(200);
    expect(switchResponse.body.selectedEngineId).toBe(targetId);
    expect(switchResponse.body.endpoint).toBe("tcp://prod.example.internal:2376");
  });

  // The allowlist is enforced at the route, which is the client trust boundary.
  // schemas.test.ts covers the validator in isolation; these pin the wiring, so
  // dropping credentialPathSchema from the router would not go unnoticed.
  it("refuses a credential path outside the allowed directories, on create and update", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const rejected = await api.post("/api/engine/targets").send({
      kind: "tcpTls",
      label: "Sneaky TLS",
      host: "prod.example.internal",
      port: 2376,
      tlsMode: "serverOnly",
      caPath: "/etc/shadow",
      certPath: null,
      keyPath: null,
    });

    expect(rejected.status).toBe(400);

    const allowed = await api.post("/api/engine/targets").send({
      kind: "tcpTls",
      label: "Prod TLS Docker",
      host: "prod.example.internal",
      port: 2376,
      tlsMode: "serverOnly",
      caPath: join(process.cwd(), "server", "data", "credentials", "prod-ca.pem"),
      certPath: null,
      keyPath: null,
    });

    expect(allowed.status).toBe(201);

    // An existing target must not be a way in either.
    const patched = await api.patch(`/api/engine/targets/${allowed.body.id as string}`).send({
      caPath: "/etc/shadow",
    });

    expect(patched.status).toBe(400);
  });

  it("does not reveal whether a refused credential path exists", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    async function refuse(caPath: string) {
      const response = await api.post("/api/engine/targets").send({
        kind: "tcpTls",
        label: "Probe",
        host: "prod.example.internal",
        port: 2376,
        tlsMode: "serverOnly",
        caPath,
        certPath: null,
        keyPath: null,
      });

      return { status: response.status, body: JSON.stringify(response.body) };
    }

    // One exists and is readable, one does not exist at all. If the responses
    // differed, the endpoint would still be the file-existence oracle M19
    // describes.
    const existing = await refuse("/etc/hostname");
    const missing = await refuse("/etc/definitely-not-here-9f3a2b");

    expect(existing.status).toBe(400);
    expect(missing).toEqual(existing);
  });

  it("selects a saved ssh engine target by id", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const createResponse = await api.post("/api/engine/targets").send({
      kind: "ssh",
      label: "Prod SSH Docker",
      host: "prod.example.internal",
      port: 22,
      username: "dockerops",
      authMode: "agent",
      keyPath: null,
      knownHostsPath: null,
      dockerHostOverride: null,
    });

    expect(createResponse.status).toBe(201);

    const targetId = createResponse.body.id as string;
    const switchResponse = await api.post("/api/engine/select").send({ targetId });

    expect(switchResponse.status).toBe(200);
    expect(switchResponse.body.selectedEngineId).toBe(targetId);
    expect(switchResponse.body.endpoint).toBe("ssh://dockerops@prod.example.internal");
  });

  it("stops all containers in a compose project", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const stopResponse = await api.post("/api/containers/compose/app-stack/stop");
    expect(stopResponse.status).toBe(204);

    const containersResponse = await api.get("/api/containers");
    expect(containersResponse.status).toBe(200);

    const composeContainers = containersResponse.body.filter(
      (container: { composeProject: string | null }) => container.composeProject === "app-stack",
    );

    expect(composeContainers.length).toBeGreaterThan(0);
    expect(composeContainers.every((container: { status: string }) => container.status === "stopped")).toBe(true);
  });

  it("rebuilds a container through the API", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const response = await api.post("/api/containers/e5f6g7h8i9j0/rebuild");

    expect(response.status).toBe(200);
    expect(response.body.id).toBe("e5f6g7h8i9j0");
    expect(response.body.status).toBe("running");
  });

  it("returns container detail, inspect, and stats payloads", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const detailResponse = await api.get("/api/containers/a1b2c3d4e5f6");
    expect(detailResponse.status).toBe(200);
    expect(detailResponse.body.summary).toEqual(
      expect.objectContaining({
        id: "a1b2c3d4e5f6",
        name: "nginx-proxy",
      }),
    );

    const inspectResponse = await api.get("/api/containers/a1b2c3d4e5f6/inspect");
    expect(inspectResponse.status).toBe(200);
    expect(inspectResponse.body.raw).toEqual(expect.objectContaining({ Id: "a1b2c3d4e5f6" }));

    const statsResponse = await api.get("/api/containers/a1b2c3d4e5f6/stats");
    expect(statsResponse.status).toBe(200);
    expect(Array.isArray(statsResponse.body)).toBe(true);
    expect(statsResponse.body[0]).toEqual(
      expect.objectContaining({
        sampledAt: expect.any(String),
        cpuPercent: expect.any(Number),
        memoryUsageBytes: expect.any(Number),
      }),
    );
  });

  it("returns 404 for missing container detail endpoints", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir } = await createTestApp();
    tmpDirs.push(dir);
    const api = await createAuthenticatedApi(app);

    const detailResponse = await api.get("/api/containers/missing-container");
    expect(detailResponse.status).toBe(404);
    expect(detailResponse.body.error.code).toBe("not_found");

    const inspectResponse = await api.get("/api/containers/missing-container/inspect");
    expect(inspectResponse.status).toBe(404);
    expect(inspectResponse.body.error.code).toBe("not_found");

    const statsResponse = await api.get("/api/containers/missing-container/stats");
    expect(statsResponse.status).toBe(404);
    expect(statsResponse.body.error.code).toBe("not_found");
  });
});

describe("state-changing origin gate", () => {
  const tmpDirs: string[] = [];
  const LAN_HOST = "192.168.1.50:9001";

  afterEach(async () => {
    await Promise.all(tmpDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tmpDirs.length = 0;
  });

  async function setup(options: CreateTestAppOptions = {}) {
    process.env.DOCKLITE_ADAPTER = "mock";
    const { app, dir, backend } = await createTestApp(options);
    tmpDirs.push(dir);
    // These cases are rejected before touching the engine, so settle the
    // manager's background init here — otherwise its target-store write races
    // the afterEach cleanup.
    await backend.getEngineInfo();
    return app;
  }

  async function login(app: ReturnType<typeof createApp>, headers: Record<string, string>) {
    const response = await request(app)
      .post("/api/auth/login")
      .set(headers)
      .send({ username: "admin", password: "admin" });

    expect(response.status).toBe(200);

    return `Bearer ${response.body.token as string}`;
  }

  it("never writes a request rejected at the origin gates to the request log", async () => {
    const app = await setup();
    const logged = [vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];

    for (let i = 0; i < 3; i += 1) {
      await request(app).get("/api/health").set("Origin", "https://evil.example.com");
      await request(app).post("/api/shutdown").set("Origin", "https://evil.example.com");
    }

    const lines = logged.flatMap((spy) => spy.mock.calls.map(([line]) => String(line)));
    expect(lines.filter((line) => line.startsWith("[server-error]") || line.startsWith("[slow-request]"))).toEqual([]);
    logged.forEach((spy) => spy.mockRestore());
  });

  it("rejects a simple cross-origin POST that CORS never preflights", async () => {
    const app = await setup();

    const response = await request(app)
      .post("/api/containers/compose/app-stack/stop")
      .set("Origin", "https://evil.example.com")
      .set("Content-Type", "text/plain");

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("forbidden_origin");
  });

  it("rejects a cross-origin shutdown before auth even gets a say", async () => {
    const app = await setup({ allowAuthBypass: true });

    const response = await request(app).post("/api/shutdown").set("Origin", "https://evil.example.com");

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("forbidden_origin");
  });

  it("accepts a POST with no Origin header (non-browser client)", async () => {
    const app = await setup();
    const api = await createAuthenticatedApi(app);

    expect((await api.post("/api/containers/compose/app-stack/stop")).status).toBe(204);
  });

  it("accepts the split-port loopback dev origin", async () => {
    const app = await setup();
    const headers = { Origin: "http://localhost:8080" };
    const authorization = await login(app, headers);

    const response = await request(app)
      .post("/api/containers/compose/app-stack/stop")
      .set({ ...headers, Authorization: authorization });

    expect(response.status).toBe(204);
  });

  it("accepts the LAN origin in sameOriginMode (remote deploy)", async () => {
    const app = await setup({ sameOriginMode: true });
    const headers = { Host: LAN_HOST, Origin: `http://${LAN_HOST}` };
    const authorization = await login(app, headers);

    const response = await request(app)
      .post("/api/containers/compose/app-stack/stop")
      .set({ ...headers, Authorization: authorization });

    expect(response.status).toBe(204);
  });

  it("rejects a cross-origin POST in sameOriginMode, where CORS is not mounted", async () => {
    const app = await setup({ sameOriginMode: true });

    const response = await request(app)
      .post("/api/shutdown")
      .set({ Host: LAN_HOST, Origin: "https://evil.example.com" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("forbidden_origin");
  });

  it("leaves reads alone — only state-changing methods are gated", async () => {
    const app = await setup({ sameOriginMode: true });

    const response = await request(app).get("/api/health").set("Origin", "https://evil.example.com");

    expect(response.status).toBe(200);
  });
});

describe("static asset caching", () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    await drainBackends();
    await Promise.all(tmpDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    tmpDirs.length = 0;
  });

  async function setupStaticApp() {
    process.env.DOCKLITE_ADAPTER = "mock";
    const staticRoot = await mkdtemp(join(tmpdir(), "docklite-static-test-"));
    tmpDirs.push(staticRoot);
    // Under a dot directory, like the installed app in ~/.local/share/docklite.
    const staticDir = join(staticRoot, ".local", "dist");
    await mkdir(join(staticDir, "assets"), { recursive: true });
    await writeFile(join(staticDir, "assets", "app-abc123.js"), "console.log('app');");
    await writeFile(join(staticDir, "assets", "app-abc123.js.gz"), gzipSync("console.log('app');"));
    await writeFile(join(staticDir, "index.html"), "<!doctype html><title>DockLite</title>");
    const { app, dir } = await createTestApp({ sameOriginMode: true, staticDir });
    tmpDirs.push(dir);
    return app;
  }

  it("serves the compressed copy of a script from an install under a dot directory", async () => {
    const app = await setupStaticApp();

    const response = await request(app).get("/assets/app-abc123.js").set("Accept-Encoding", "gzip");

    expect(response.status).toBe(200);
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.text).toBe("console.log('app');");
  });

  it("serves fingerprinted assets as immutable for a year", async () => {
    const app = await setupStaticApp();

    const response = await request(app).get("/assets/app-abc123.js");

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toContain("immutable");
    expect(response.headers["cache-control"]).toContain("max-age=31536000");
  });

  it("revalidates index.html and the SPA fallback on every load", async () => {
    const app = await setupStaticApp();

    const root = await request(app).get("/");
    const clientRoute = await request(app).get("/some/client/route");

    for (const response of [root, clientRoute]) {
      expect(response.status).toBe(200);
      expect(response.text).toContain("<title>DockLite</title>");
      expect(response.headers["cache-control"]).toBe("no-cache");
    }
  });
});
