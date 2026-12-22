import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import {
  createDockerBackend,
  createDockerBackendFromEnv,
  isContainerLabeledForProject,
  planComposeStop,
  parseImageReference,
} from "./client";
import { inferComposeProjectFromName } from "../../../src/lib/compose-project";
import { BackendError } from "../types";

/**
 * A minimal in-memory stand-in for the Docker Engine, just rich enough to
 * exercise the real (non-mock) backend: it records every call it receives so
 * tests can assert on ordering, and lets a test arm a specific failure.
 *
 * `vi.hoisted` is required because the `vi.mock("dockerode")` factory below is
 * hoisted above the imports and has to close over this state.
 */
const engine = vi.hoisted(() => {
  type FakeInspect = {
    Id: string;
    Name: string;
    Created: string;
    State: { Status: string; Running: boolean; StartedAt: string; ExitCode?: number; Health?: { Status: string } };
    Config: {
      Image: string;
      Hostname: string;
      Domainname: string;
      User: string;
      AttachStdin: boolean;
      AttachStdout: boolean;
      AttachStderr: boolean;
      Tty: boolean;
      OpenStdin: boolean;
      StdinOnce: boolean;
      Env: string[];
      Cmd: string[];
      Entrypoint?: string[];
      Labels: Record<string, string>;
      Volumes: Record<string, object>;
      WorkingDir: string;
      ExposedPorts: Record<string, object>;
      // Real Docker API fields that @types/dockerode does not declare.
      StopSignal?: string;
      StopTimeout?: number;
      Shell?: string[];
      OnBuild?: string[];
      MacAddress?: string;
    };
    HostConfig: Record<string, unknown>;
    NetworkSettings: {
      Ports: Record<string, Array<{ HostIp: string; HostPort: string }>>;
      Networks: Record<string, Record<string, unknown>>;
    };
  };

  type ListedContainer = {
    Id: string;
    Names: string[];
    Image: string;
    Labels: Record<string, string>;
    State: string;
    Status: string;
    Ports: Array<{ PrivatePort: number; Type: string }>;
    Created: number;
  };

  function logStreamHolder(): { stream: import("node:stream").PassThrough | null } {
    return { stream: null };
  }

  return {
    logStream: logStreamHolder(),
    containers: new Map<string, FakeInspect>(),
    listed: [] as ListedContainer[],
    images: new Map<string, { Id: string; RepoTags: string[]; Size: number; Created: string }>(),
    volumes: [] as Array<Record<string, unknown>>,
    networks: [] as Array<{ Id: string; Name: string }>,
    listFails: false,
    createdOptions: [] as Array<Record<string, unknown>>,
    calls: [] as string[],
    statsCalls: [] as string[],
    statsMemory: 1024 * 1024,
    statsFailure: false,
    statsGate: null as Promise<void> | null,
    /** Replaces the default full (two-sample) stats reply, to act as a daemon that honours one-shot. */
    statsReply: null as ((id: string, options: { stream?: boolean; "one-shot"?: boolean }) => object | Promise<object>) | null,
    stopHook: null as ((id: string) => Promise<void>) | null,
    startHook: null as ((info: FakeInspect) => void | Promise<void>) | null,
    failures: { pull: false, create: false, start: false },
    execFailure: null as Error | null,
    nextId: 0,
    reset() {
      this.execFailure = null;
      this.logStream.stream = null;
      this.containers.clear();
      this.listed = [];
      this.images.clear();
      this.volumes = [];
      this.networks = [];
      this.listFails = false;
      this.createdOptions = [];
      this.calls = [];
      this.statsCalls = [];
      this.statsMemory = 1024 * 1024;
      this.statsFailure = false;
      this.statsGate = null;
      this.statsReply = null;
      this.stopHook = null;
      this.startHook = null;
      this.failures = { pull: false, create: false, start: false };
      this.nextId = 0;
    },
  };
});

vi.mock("dockerode", () => {
  const notFound = (what: string) => Object.assign(new Error(`no such ${what}`), { statusCode: 404 });

  class FakeContainer {
    constructor(public id: string) {}

    private record() {
      const info = engine.containers.get(this.id);

      if (!info) {
        throw notFound(`container ${this.id}`);
      }

      return info;
    }

    async inspect() {
      return structuredClone(this.record());
    }

    async update(options: Record<string, unknown>) {
      Object.assign(this.record().HostConfig, options);
    }

    async stop() {
      engine.calls.push(`stop:${this.record().Name}`);
      await engine.stopHook?.(this.id);
      this.record().State = { Status: "exited", Running: false, StartedAt: "" };
    }

    async start() {
      const info = this.record();
      engine.calls.push(`start:${info.Name}`);

      // Only the replacement refuses to start — the original must still be
      // startable, which is exactly what a rollback depends on.
      if (engine.failures.start && this.id.startsWith("replacement")) {
        throw new Error("replacement refused to start");
      }

      info.State = { Status: "running", Running: true, StartedAt: new Date().toISOString() };
      await engine.startHook?.(info);
    }

    async restart() {
      engine.calls.push(`restart:${this.record().Name}`);
    }

    async rename(options: { name: string }) {
      const info = this.record();
      engine.calls.push(`rename:${info.Name}->${options.name}`);
      info.Name = `/${options.name}`;
    }

    async remove() {
      engine.calls.push(`remove:${this.record().Name}`);
      engine.containers.delete(this.id);
    }

    async logs() {
      if (!engine.logStream.stream) throw new Error("missing log stream");
      return engine.logStream.stream;
    }

    async exec() {
      if (engine.execFailure) {
        throw engine.execFailure;
      }
      throw new Error("exec not stubbed");
    }

    async stats(options: { stream?: boolean; "one-shot"?: boolean }) {
      engine.statsCalls.push(this.id);
      const memory = engine.statsMemory;
      if (engine.statsGate) {
        await engine.statsGate;
      }
      if (engine.statsFailure) {
        throw new Error("stats unavailable");
      }
      if (engine.statsReply) return engine.statsReply(this.id, options);
      return {
        cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
        precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
        memory_stats: { usage: memory, limit: 4 * 1024 * 1024, stats: { cache: 0 } },
        networks: { eth0: { rx_bytes: 1024, tx_bytes: 2048 } },
      };
    }
  }

  class FakeDocker {
    modem = {
      followProgress(_stream: unknown, callback: (error: Error | null, output: unknown[]) => void) {
        callback(null, []);
      },
      /** Test frames: the first byte says which stream the rest of the chunk belongs to. */
      demuxStream(stream: NodeJS.ReadableStream, out: NodeJS.WritableStream, err: NodeJS.WritableStream) {
        stream.on("data", (frame: Buffer) => (frame[0] === 2 ? err : out).write(frame.subarray(1)));
      },
    };

    getContainer(id: string) {
      return new FakeContainer(id);
    }

    getImage(reference: string) {
      return {
        async inspect() {
          const image = engine.images.get(reference);

          if (!image) {
            throw notFound(`image ${reference}`);
          }

          return image;
        },
      };
    }

    getNetwork(name: string) {
      return {
        async connect(options: { Container?: string }) {
          engine.calls.push(`connect:${name}:${options.Container ?? ""}`);
        },
      };
    }

    async pull(reference: string) {
      engine.calls.push(`pull:${reference}`);

      if (engine.failures.pull) {
        throw new Error("pull access denied");
      }

      return {};
    }

    async createContainer(options: Record<string, unknown>) {
      engine.calls.push(`create:${String(options.name)}`);

      if (engine.failures.create) {
        throw new Error("port is already allocated");
      }

      engine.createdOptions.push(options);
      const id = `replacement${++engine.nextId}`;
      engine.containers.set(id, {
        Id: id,
        Name: `/${String(options.name)}`,
        Created: new Date().toISOString(),
        State: { Status: "created", Running: false, StartedAt: "" },
        Config: {
          Image: String(options.Image),
          Hostname: "",
          Domainname: "",
          User: "",
          AttachStdin: false,
          AttachStdout: false,
          AttachStderr: false,
          Tty: false,
          OpenStdin: false,
          StdinOnce: false,
          Env: [],
          Cmd: [],
          Labels: {},
          Volumes: {},
          WorkingDir: "",
          ExposedPorts: {},
        },
        HostConfig: {},
        NetworkSettings: { Ports: {}, Networks: {} },
      });
      return new FakeContainer(id);
    }

    async listContainers() {
      if (engine.listFails) throw new Error("containers unavailable");
      return structuredClone(engine.listed);
    }

    async listNetworks() {
      return structuredClone(engine.networks);
    }

    async listImages() {
      return [...engine.images.values()];
    }

    async listVolumes() {
      return { Volumes: structuredClone(engine.volumes) };
    }

    getVolume(name: string) {
      return {
        name,
        async inspect() {
          const volume = engine.volumes.find((candidate) => candidate.Name === name);

          if (!volume) {
            throw notFound(`volume ${name}`);
          }

          return structuredClone(volume);
        },
      };
    }

    // Like real dockerode, resolves to a handle (lowercase `name`), not the inspect body.
    async createVolume(options: { Name: string; Driver: string }) {
      engine.volumes.push({ Name: options.Name, Driver: options.Driver, Mountpoint: `/v/${options.Name}` });
      return this.getVolume(options.Name);
    }
  }

  return { default: FakeDocker };
});

function runningContainerFixture() {
  engine.containers.set("original1", {
    Id: "original1234567",
    Name: "/web",
    Created: "2024-01-02T03:04:05Z",
    State: { Status: "running", Running: true, StartedAt: "2024-01-02T03:04:05Z" },
    Config: {
      Image: "ghcr.io/acme/web:1.4",
      Hostname: "original1234",
      Domainname: "",
      User: "app",
      AttachStdin: false,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      OpenStdin: false,
      StdinOnce: false,
      Env: ["NODE_ENV=production", "PORT=8080"],
      Cmd: ["node", "server.js"],
      Entrypoint: ["/entrypoint.sh"],
      Labels: { "com.docker.compose.project": "acme", owner: "platform" },
      Volumes: { "/data": {} },
      WorkingDir: "/srv",
      ExposedPorts: { "8080/tcp": {} },
      StopSignal: "SIGQUIT",
      StopTimeout: 45,
      Shell: ["/bin/bash", "-c"],
      OnBuild: ["RUN echo hi"],
      MacAddress: "02:42:ac:11:00:99",
    },
    HostConfig: {
      PortBindings: { "8080/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }] },
      RestartPolicy: { Name: "unless-stopped", MaximumRetryCount: 0 },
      Binds: ["web-data:/data"],
      Mounts: [{ Type: "volume", Source: "web-data", Target: "/data" }],
      NetworkMode: "frontend",
      Memory: 512 * 1024 * 1024,
    },
    NetworkSettings: {
      Ports: { "8080/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }] },
      Networks: {
        frontend: {
          NetworkID: "net-front",
          EndpointID: "endpoint-front",
          Gateway: "172.18.0.1",
          IPAddress: "172.18.0.7",
          IPPrefixLen: 16,
          IPv6Gateway: "",
          GlobalIPv6Address: "",
          GlobalIPv6PrefixLen: 0,
          MacAddress: "02:42:ac:12:00:07",
          Aliases: ["web", "original1234"],
          IPAMConfig: { IPv4Address: "172.18.0.7" },
        },
        backend: {
          NetworkID: "net-back",
          EndpointID: "endpoint-back",
          Gateway: "172.19.0.1",
          IPAddress: "172.19.0.4",
          IPPrefixLen: 16,
          IPv6Gateway: "",
          GlobalIPv6Address: "",
          GlobalIPv6PrefixLen: 0,
          MacAddress: "02:42:ac:13:00:04",
          Aliases: ["web"],
        },
      },
    },
  });

  return engine.containers.get("original1");
}

beforeEach(() => {
  engine.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createDockerBackendFromEnv", () => {
  it("creates the mock adapter when configured", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";

    const backend = await createDockerBackendFromEnv();
    const engine = await backend.getEngineInfo();

    expect(engine.connected).toBe(true);
    expect(engine.endpoint).toContain("/var/run/docker.sock");
  });

  it("returns deterministic container detail data in mock mode", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";

    const backend = await createDockerBackendFromEnv();
    const details = await backend.getContainerDetails("a1b2c3d4e5f6");
    const stats = await backend.getContainerStats("a1b2c3d4e5f6");

    expect(details.summary.id).toBe("a1b2c3d4e5f6");
    expect(details.mounts.length).toBeGreaterThan(0);
    expect(details.labels.some((entry) => entry.key === "com.docker.compose.project")).toBe(true);
    expect(details.inspect.raw).toEqual(expect.objectContaining({ Id: "a1b2c3d4e5f6" }));
    expect(stats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sampledAt: expect.any(String),
          cpuPercent: expect.any(Number),
          memoryUsageBytes: expect.any(Number),
        }),
      ]),
    );
  });
});

describe("execContainer error mapping", () => {
  it("maps a 409 from Docker (container stopped or paused) to container_not_running", async () => {
    engine.execFailure = Object.assign(new Error("(HTTP code 409) container stopped/paused"), { statusCode: 409 });
    const backend = await createDockerBackend({}, "tcp://test");

    const error = await backend.execContainer("original1", 80, 24).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ status: 409, code: "container_not_running", message: "Container is not running" });
  });

  it("still maps other exec errors to internal_error", async () => {
    engine.execFailure = new Error("exec refused by daemon");
    const backend = await createDockerBackend({}, "tcp://test");

    const error = await backend.execContainer("original1", 80, 24).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ status: 500, code: "internal_error", message: "exec refused by daemon" });
  });
});

describe("stopping a compose stack", () => {
  const member = (service: string, dependsOn?: string, id = service) => ({
    Id: id,
    Labels: {
      "com.docker.compose.project": "shop",
      "com.docker.compose.service": service,
      ...(dependsOn === undefined ? {} : { "com.docker.compose.depends_on": dependsOn }),
    },
  });
  const plan = (...members: Array<ReturnType<typeof member>>) =>
    planComposeStop(members)?.map((wave) => wave.map((container) => container.Id));

  it("stops dependents before what they depend on, and independent services together", () => {
    expect(
      plan(
        member("db", ""),
        member("cache", ""),
        member("web", "api:service_started:false"),
        member("api", "db:service_healthy:false,cache:service_started:true"),
      ),
    ).toEqual([["web"], ["api"], ["db", "cache"]]);
  });

  it("waits for every replica of a dependent, and reads the older two-field label", () => {
    expect(plan(member("db", ""), member("web", "db:service_started", "web1"), member("web", "db:service_started", "web2"))).toEqual([
      ["web1", "web2"],
      ["db"],
    ]);
  });

  it("has no plan without labels or with a cycle", () => {
    expect(plan(member("db"), member("web", "db:service_started:false"))).toBeUndefined();
    const unnamed = { Id: "unnamed", Labels: { "com.docker.compose.depends_on": "x:service_started" } };
    expect(planComposeStop([unnamed, member("web", "x:service_started")])).toBeNull();
    expect(plan(member("a", "b"), member("solo", ""), member("b", "a"))).toBeUndefined();
  });

  function runningStack(...members: Array<ReturnType<typeof member>>) {
    engine.listed = members.map(({ Id, Labels }) => ({
      Id,
      Labels,
      Names: [`/${Id}`],
      Image: "nginx",
      State: "running",
      Status: "Up",
      Ports: [],
      Created: 1_700_000_000,
    }));
    runningContainerFixture();
    const fixture = engine.containers.get("original1");
    if (!fixture) throw new Error("missing fixture");
    for (const { Id } of members) engine.containers.set(Id, { ...structuredClone(fixture), Id, Name: `/${Id}` });
  }

  it("lets a wave finish, then skips later waves when one container failed to stop", async () => {
    runningStack(member("db", ""), member("web", "db:service_started:false"), member("job", "db:service_started:false"));
    const finished: string[] = [];
    engine.stopHook = async (id) => {
      if (id === "web") throw new Error("web will not stop");
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished.push(id);
    };
    const backend = await createDockerBackend({}, "tcp://test");

    await expect(backend.stopComposeProject("shop")).rejects.toThrow("web will not stop");
    expect(engine.calls).toEqual(["stop:/web", "stop:/job"]);
    expect(finished).toEqual(["job"]);
  });

  it("stops at most eight containers at once", async () => {
    runningStack(...Array.from({ length: 20 }, (_, n) => member(`s${n}`, "")));
    let active = 0;
    let peak = 0;
    engine.stopHook = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
    };
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.stopComposeProject("shop");
    expect(engine.calls).toHaveLength(20);
    expect(peak).toBe(8);
  });

  it("starts a stack the other way round: what others depend on comes first", async () => {
    runningStack(member("web", "db:service_started:false"), member("db", ""));
    const backend = await createDockerBackend({}, "tcp://test");
    await backend.startComposeProject("shop");
    expect(engine.calls).toEqual(["start:/db", "start:/web"]);
  });

  it("waits for a dependency to be healthy, or finished, before starting what needs it", async () => {
    vi.useFakeTimers();
    runningStack(
      member("web", "migrate:service_completed_successfully:false"),
      member("migrate", "db:service_healthy:false"),
      member("db", ""),
    );
    const state = (name: string) => engine.containers.get(name)?.State;
    engine.startHook = (info) => {
      if (info.Name === "/db") info.State.Health = { Status: "starting" };
    };
    const backend = await createDockerBackend({}, "tcp://test");
    const started = backend.startComposeProject("shop");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(engine.calls).toEqual(["start:/db"]);

    Object.assign(state("db") ?? {}, { Health: { Status: "healthy" } });
    await vi.advanceTimersByTimeAsync(500);
    expect(engine.calls).toEqual(["start:/db", "start:/migrate"]);

    Object.assign(state("migrate") ?? {}, { Status: "exited", Running: false, ExitCode: 0 });
    await vi.advanceTimersByTimeAsync(500);
    await started;
    expect(engine.calls).toEqual(["start:/db", "start:/migrate", "start:/web"]);
  });

  it("says which dependency failed, and still starts what does not need it", async () => {
    runningStack(
      member("page", "web:service_started:false"),
      member("web", "db:service_healthy:false"),
      member("worker", "cache:service_started:false"),
      member("db", ""),
      member("cache", ""),
    );
    engine.startHook = (info) => {
      if (info.Name === "/db") info.State.Health = { Status: "unhealthy" };
    };
    const backend = await createDockerBackend({}, "tcp://test");
    await expect(backend.startComposeProject("shop")).rejects.toThrow("db is unhealthy, so what depends on it was not started.");
    expect(engine.calls).toEqual(["start:/db", "start:/cache", "start:/worker"]);
  });

  it("removes dependents before what they depend on", async () => {
    runningStack(member("db", ""), member("web", "db:service_started:false"));
    const backend = await createDockerBackend({}, "tcp://test");
    await backend.removeComposeProject("shop");
    expect(engine.calls).toEqual(["remove:/web", "remove:/db"]);
  });

  it("goes on to the next wave when a container had already stopped", async () => {
    runningStack(member("db", ""), member("web", "db:service_started:false"));
    engine.stopHook = async (id) => {
      if (id === "web") throw Object.assign(new Error("not modified"), { statusCode: 304 });
    };
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.stopComposeProject("shop");
    expect(engine.calls).toEqual(["stop:/web", "stop:/db"]);
  });
});

// H3 regression guard: an unrelated standalone container that merely shares
// a compose project's name prefix must never be treated as project member by
// a destructive action.
describe("compose project matching (H3, M24)", () => {
  const labeledProjectMember = { composeProject: "redis", name: "redis-1" };
  const unlabeledStandaloneContainer = { composeProject: null, name: "redis-cache" };

  it("infers the standalone container's name into the same project (the trap H3 warns about)", () => {
    expect(inferComposeProjectFromName(unlabeledStandaloneContainer.name)).toBe("redis");
  });

  it("label-only match (used by remove) excludes the unlabeled standalone container", () => {
    expect(isContainerLabeledForProject(labeledProjectMember, "redis")).toBe(true);
    expect(isContainerLabeledForProject(unlabeledStandaloneContainer, "redis")).toBe(false);
  });

  it("rejects changed project membership before any action", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const backend = await createDockerBackendFromEnv();
    const snapshot = structuredClone(await backend.listContainers());
    const ids = snapshot.filter((c) => c.composeProject === "app-stack").map((c) => c.id);
    expect(ids.length).toBeGreaterThan(1);
    for (const action of ["startComposeProject", "stopComposeProject", "removeComposeProject"] as const) {
      await expect(backend[action]("app-stack", ids.slice(1))).rejects.toMatchObject({ status: 409 });
    }
    expect(await backend.listContainers()).toEqual(snapshot);
  });

  it("removeComposeProject only removes labeled members, never a name-alike standalone container", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const backend = await createDockerBackendFromEnv();

    // None of the built-in mock containers collide with "app-stack" by name
    // heuristic alone, so this exercises the real label-only removal path
    // against the shared mock fixture without needing to add a colliding one.
    const before = await backend.listContainers();
    const labeledForAppStack = before.filter((c) => c.composeProject === "app-stack");
    expect(labeledForAppStack.length).toBeGreaterThan(0);

    await backend.removeComposeProject("app-stack");

    const after = await backend.listContainers();
    expect(after.some((c) => c.composeProject === "app-stack")).toBe(false);
    // Every container that was NOT labeled for the project survives untouched.
    const survivingIds = new Set(after.map((c) => c.id));
    for (const container of before) {
      if (container.composeProject !== "app-stack") {
        expect(survivingIds.has(container.id)).toBe(true);
      }
    }
  });

  // The exact scenario H3 describes, end to end against the mock adapter:
  // the fixture's `nginx-proxy` carries NO compose label but its name infers
  // the project "nginx". Removing a stack called "nginx" must leave it alone.
  // Against the pre-fix code this test fails — `nginx-proxy` was force-removed.
  it("removing a stack does not touch an unlabeled container that only name-infers into it", async () => {
    process.env.DOCKLITE_ADAPTER = "mock";
    const backend = await createDockerBackendFromEnv();

    const before = await backend.listContainers();
    const decoy = before.find((container) => container.name === "nginx-proxy");

    // Guard the fixture itself: if this stops holding, the test below stops
    // testing anything and must be re-pointed at a real collision.
    expect(decoy).toBeDefined();
    expect(decoy?.composeProject).toBeNull();
    expect(inferComposeProjectFromName("nginx-proxy")).toBe("nginx");

    // Nothing carries the "nginx" label, so the stack genuinely does not exist
    // and the call reports that — rather than silently eating the name-alike.
    await expect(backend.removeComposeProject("nginx")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });

    const after = await backend.listContainers();
    expect(after.some((container) => container.name === "nginx-proxy")).toBe(true);
    expect(after).toHaveLength(before.length);
  });
});

// M5 regression guard: the tag separator is the last `:` *after* the last `/`.
// Against the old `image.split(":")` the registry-port and digest cases below
// produce repository "registry.example.com" / tag "5000/app", the lookup that
// follows a successful pull misses, and the route answers 500.
describe("parseImageReference (M5)", () => {
  it.each([
    ["nginx", "nginx", "latest"],
    ["nginx:1.25", "nginx", "1.25"],
    ["ghcr.io/acme/web:1.4", "ghcr.io/acme/web", "1.4"],
    ["registry.example.com:5000/app", "registry.example.com:5000/app", "latest"],
    ["registry.example.com:5000/ns/app:v2", "registry.example.com:5000/ns/app", "v2"],
    ["alpine@sha256:deadbeefcafe", "alpine", "sha256:deadbeefcafe"],
    ["registry.example.com:5000/app@sha256:deadbeefcafe", "registry.example.com:5000/app", "sha256:deadbeefcafe"],
  ])("splits %s", (reference, repository, tag) => {
    expect(parseImageReference(reference)).toEqual({ repository, tag });
  });
});

describe("pullImage against the engine (M5)", () => {
  it("returns the image for a registry-with-port reference instead of failing the pull", async () => {
    engine.images.set("registry.example.com:5000/app", {
      Id: "sha256:aaa",
      RepoTags: ["registry.example.com:5000/app:latest"],
      Size: 1024,
      Created: "2024-05-06T07:08:09Z",
    });
    const backend = await createDockerBackend({}, "tcp://test");

    const pulled = await backend.pullImage({ image: "registry.example.com:5000/app" });

    expect(engine.calls).toContain("pull:registry.example.com:5000/app");
    expect(pulled).toMatchObject({
      id: "sha256:aaa",
      repository: "registry.example.com:5000/app",
      tag: "latest",
      created: "2024-05-06",
    });
  });

  it("resolves a digest reference, which never carries a matching repo tag", async () => {
    engine.images.set("alpine@sha256:deadbeefcafe", {
      Id: "sha256:bbb",
      RepoTags: [],
      Size: 2048,
      Created: "2023-01-01T00:00:00Z",
    });
    const backend = await createDockerBackend({}, "tcp://test");

    const pulled = await backend.pullImage({ image: "alpine@sha256:deadbeefcafe" });

    expect(pulled).toMatchObject({ id: "sha256:bbb", repository: "alpine", tag: "sha256:deadbeefcafe" });
  });

  it("still rejects a blank image name", async () => {
    const backend = await createDockerBackend({}, "tcp://test");
    await expect(backend.pullImage({ image: "   " })).rejects.toMatchObject({ status: 400 });
  });
});

// M6 regression guard: the volume list used to stamp `new Date()` on every row,
// so a volume created years ago reported today's date.
describe("listVolumes created date (M6)", () => {
  it("calls a size unknown when Docker did not work it out, not zero", async () => {
    engine.volumes = [
      { Name: "a", Driver: "local", Mountpoint: "/a", UsageData: { Size: -1, RefCount: -1 } },
      { Name: "b", Driver: "local", Mountpoint: "/b", UsageData: { Size: 0, RefCount: 0 } },
    ];
    const backend = await createDockerBackend({}, "tcp://test");
    expect((await backend.listVolumes()).map((volume) => volume.size)).toEqual(["Unknown", "0 B"]);
  });

  it("reports the engine's CreatedAt, not today", async () => {
    engine.volumes = [
      {
        Name: "web-data",
        Driver: "local",
        Mountpoint: "/var/lib/docker/volumes/web-data/_data",
        CreatedAt: "2019-03-04T12:00:00Z",
        UsageData: { Size: 4096, RefCount: 1 },
      },
    ];
    const backend = await createDockerBackend({}, "tcp://test");

    const [volume] = await backend.listVolumes();

    expect(volume.created).toBe("2019-03-04");
    expect(volume.created).not.toBe(new Date().toISOString().slice(0, 10));
  });

  it("falls back to now when the engine omits CreatedAt", async () => {
    engine.volumes = [{ Name: "legacy", Driver: "local", Mountpoint: "/tmp/legacy" }];
    const backend = await createDockerBackend({}, "tcp://test");

    const [volume] = await backend.listVolumes();

    expect(volume.created).toBe(new Date().toISOString().slice(0, 10));
  });
});

// createVolume used to read `.Name` off the handle dockerode returns (which only
// has `.name`), so it inspected a volume called "undefined" and 404'd after
// the volume had already been created.
describe("createVolume", () => {
  it("returns the created volume's details", async () => {
    const backend = await createDockerBackend({}, "tcp://test");

    const volume = await backend.createVolume({ name: "app-data" });

    expect(volume.name).toBe("app-data");
    expect(volume.mountpoint).toBe("/v/app-data");
  });
});

// M7 regression guard: `rebuildContainer` used to only restart. It must now do
// a real recreate, and — because that is destructive — it must never remove the
// original before a replacement has actually started.
describe("rebuildContainer recreates the container (M7)", () => {
  it("pulls, renames the original, creates and starts the replacement, then removes the original", async () => {
    runningContainerFixture();
    const backend = await createDockerBackend({}, "tcp://test");

    const summary = await backend.rebuildContainer("original1");

    expect(engine.calls).toEqual([
      "pull:ghcr.io/acme/web:1.4",
      "stop:/web",
      "rename:/web->web-docklite-superseded-" + engine.calls[2].split("superseded-")[1],
      "create:web",
      "connect:backend:replacement1",
      "start:/web",
      "remove:/web-docklite-superseded-" + engine.calls[2].split("superseded-")[1],
    ]);

    // The original is only disposable once the replacement is proven startable.
    const startedAt = engine.calls.indexOf("start:/web");
    const removedAt = engine.calls.findIndex((call) => call.startsWith("remove:"));
    expect(startedAt).toBeLessThan(removedAt);
    expect(summary.name).toBe("web");
  });

  it("leaves a stopped replacement stopped", async () => {
    runningContainerFixture();
    const original = engine.containers.get("original1");
    if (!original) throw new Error("missing fixture");
    original.State.Running = false;
    original.State.Status = "exited";
    const backend = await createDockerBackend({}, "tcp://test");
    await backend.rebuildContainer("original1");
    expect(engine.calls).not.toContain("start:/web");
    expect(engine.containers.get("replacement1")?.State.Running).toBe(false);
  });

  it("preserves name, host config, env, labels and every network attachment", async () => {
    runningContainerFixture();
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.rebuildContainer("original1");

    const [options] = engine.createdOptions;
    expect(options).toMatchObject({
      name: "web",
      Image: "ghcr.io/acme/web:1.4",
      Env: ["NODE_ENV=production", "PORT=8080"],
      Cmd: ["node", "server.js"],
      Entrypoint: ["/entrypoint.sh"],
      Labels: { "com.docker.compose.project": "acme", owner: "platform" },
      WorkingDir: "/srv",
      User: "app",
      ExposedPorts: { "8080/tcp": {} },
      HostConfig: {
        PortBindings: { "8080/tcp": [{ HostIp: "0.0.0.0", HostPort: "8080" }] },
        RestartPolicy: { Name: "unless-stopped", MaximumRetryCount: 0 },
        Binds: ["web-data:/data"],
        Mounts: [{ Type: "volume", Source: "web-data", Target: "/data" }],
        Memory: 512 * 1024 * 1024,
      },
    });

    // Only one endpoint may be declared at create time; the rest are attached
    // before the replacement starts.
    expect(options.NetworkingConfig).toEqual({
      EndpointsConfig: { frontend: { IPAMConfig: { IPv4Address: "172.18.0.7" }, Aliases: ["web"] } },
    });
    expect(engine.calls).toContain("connect:backend:replacement1");

    // The old container's runtime identity must not be re-declared.
    expect(options.Hostname).toBeUndefined();
  });

  // Before the recreate a "rebuild" was only a restart, so these survived
  // trivially. A container that silently lost its StopSignal would be killed
  // with the default signal on its next stop — a behaviour change the user
  // never asked for and would not notice until it mattered.
  it("preserves config fields that @types/dockerode does not declare", async () => {
    runningContainerFixture();
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.rebuildContainer("original1");

    const [options] = engine.createdOptions;
    expect(options).toMatchObject({
      StopSignal: "SIGQUIT",
      StopTimeout: 45,
      Shell: ["/bin/bash", "-c"],
      OnBuild: ["RUN echo hi"],
      MacAddress: "02:42:ac:11:00:99",
    });
  });

  it("omits undeclared config fields the engine did not report", async () => {
    const fixture = runningContainerFixture();
    delete fixture?.Config.StopSignal;
    delete fixture?.Config.StopTimeout;
    delete fixture?.Config.Shell;
    delete fixture?.Config.OnBuild;
    delete fixture?.Config.MacAddress;
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.rebuildContainer("original1");

    const [options] = engine.createdOptions;
    expect(options).not.toHaveProperty("StopSignal");
    expect(options).not.toHaveProperty("StopTimeout");
    expect(options).not.toHaveProperty("MacAddress");
  });

  it("rolls back: a failed create leaves the original under its own name, running", async () => {
    runningContainerFixture();
    engine.failures.create = true;
    const backend = await createDockerBackend({}, "tcp://test");

    await expect(backend.rebuildContainer("original1")).rejects.toMatchObject({
      message: expect.stringContaining("port is already allocated"),
    });

    const original = engine.containers.get("original1");
    expect(original).toBeDefined();
    expect(original?.Name).toBe("/web");
    expect(original?.State.Running).toBe(true);
    expect(engine.calls.some((call) => call.startsWith("remove:"))).toBe(false);
  });

  it("rolls back: a replacement that will not start is removed and the original restored", async () => {
    runningContainerFixture();
    engine.failures.start = true;
    const backend = await createDockerBackend({}, "tcp://test");

    await expect(backend.rebuildContainer("original1")).rejects.toMatchObject({
      message: expect.stringContaining("replacement refused to start"),
    });

    const original = engine.containers.get("original1");
    expect(original?.Name).toBe("/web");
    expect(original?.State.Running).toBe(true);
    // The half-built replacement is gone; the original never was.
    expect(engine.containers.has("replacement1")).toBe(false);
    expect(engine.calls.filter((call) => call.startsWith("remove:"))).toEqual(["remove:/web"]);
  });

  it("recreates from the local image when the registry has nothing to pull", async () => {
    runningContainerFixture();
    engine.failures.pull = true;
    const backend = await createDockerBackend({}, "tcp://test");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await backend.rebuildContainer("original1");

    expect(warn).toHaveBeenCalled();
    expect(engine.calls).toContain("create:web");
    warn.mockRestore();
  });

  it("reports a missing container as 404 without touching anything", async () => {
    const backend = await createDockerBackend({}, "tcp://test");

    await expect(backend.rebuildContainer("ghost")).rejects.toMatchObject({ status: 404 });
    expect(engine.calls).toEqual([]);
  });
});

// M8 regression guard: `listContainers` fanned out one blocking ~1s
// `stats({ stream: false })` per running container on EVERY call, so each open
// browser tab multiplied the load on the daemon. Concurrent and closely-spaced
// callers must now share a single fan-out.
describe("listContainers stats fan-out (M8)", () => {
  function listedRunningContainers(count: number) {
    engine.listed = Array.from({ length: count }, (_, index) => ({
      Id: `container${index}`,
      Names: [`/app-${index}`],
      Image: "nginx:1.25",
      Labels: {},
      State: "running",
      Status: "Up 2 hours",
      Ports: [{ PrivatePort: 80, Type: "tcp" }],
      Created: 1_700_000_000,
    }));
  }

  it("refreshes early, in the background, when a running container is missing from the cache", async () => {
    listedRunningContainers(1);
    const backend = await createDockerBackend({}, "tcp://test");
    await backend.listContainers();
    expect(engine.statsCalls).toHaveLength(1);

    listedRunningContainers(2); // a container started since the last fan-out, well inside the TTL
    await backend.listContainers();
    await vi.waitFor(() => expect(engine.statsCalls).toHaveLength(3));

    const rows = await backend.listContainers();
    expect(rows.every((row) => row.cpuPercent !== null)).toBe(true);
  });

  it("keeps a container's previous sample when its stats call fails during a refresh", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    listedRunningContainers(1);
    const backend = await createDockerBackend({}, "tcp://test");
    const [first] = await backend.listContainers();
    expect(first.cpuPercent).not.toBeNull();

    engine.statsFailure = true;
    vi.setSystemTime(new Date("2024-01-01T00:00:20Z"));
    await backend.listContainers(); // serves cache, refreshes in the background, and that refresh's sample fails
    await vi.advanceTimersByTimeAsync(1);
    const [afterFailedRefresh] = await backend.listContainers();

    expect(afterFailedRefresh.cpuPercent).toBe(first.cpuPercent);
  });

  describe("on a daemon that honours one-shot", () => {
    /** One reading per call and container: CPU total goes up by `cpuStep`, the system total by 1000. */
    function oneShotDaemon(cpuStep = 100) {
      const reads = new Map<string, number>();
      const daemon = { cpuStep, sendsEmptyPrevious: true };
      engine.statsReply = (id, options) => {
        expect(options).toEqual({ stream: false, "one-shot": true, abortSignal: expect.any(AbortSignal) });
        const n = (reads.get(id) ?? 0) + 1;
        reads.set(id, n);
        return {
          cpu_stats: { cpu_usage: { total_usage: 5000 + n * daemon.cpuStep }, system_cpu_usage: n * 1000, online_cpus: 2 },
          ...(daemon.sendsEmptyPrevious ? { precpu_stats: { cpu_usage: { total_usage: 0 } } } : {}),
          memory_stats: { usage: engine.statsMemory, limit: 4 * 1024 * 1024, stats: { cache: 0 } },
        };
      };
      return daemon;
    }

    /** The first list waits up to 35 ms for samples, which fake timers have to be told about. */
    async function coldList(backend: Awaited<ReturnType<typeof createDockerBackend>>) {
      const pending = backend.listContainers();
      await vi.advanceTimersByTimeAsync(35);
      return pending;
    }

    it("shows memory at once and CPU from two samples one second apart, however many containers run", async () => {
      vi.useFakeTimers();
      oneShotDaemon();
      listedRunningContainers(30);
      const backend = await createDockerBackend({}, "tcp://test");

      const first = await coldList(backend);
      expect(first.every((row) => row.memPercent === 25 && row.cpuPercent === null)).toBe(true);
      expect(engine.statsCalls).toHaveLength(30);

      const duringGap = backend.listContainers(); // a second tab joins the same sweep
      await vi.advanceTimersByTimeAsync(1_000);
      await duringGap;
      const second = await backend.listContainers();
      expect(second.every((row) => row.cpuPercent === 20)).toBe(true);
      expect(engine.statsCalls).toHaveLength(60);
    });

    it("keeps the known CPU figure on screen while a refresh waits for its second sample", async () => {
      vi.useFakeTimers();
      const daemon = oneShotDaemon();
      listedRunningContainers(1);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      await vi.advanceTimersByTimeAsync(10_000);

      daemon.cpuStep = 0; // idle from here on: a real 0 %, not an unknown
      await backend.listContainers();
      await vi.advanceTimersByTimeAsync(500);
      expect((await backend.listContainers())[0].cpuPercent).toBe(20);
    });

    it("retries on the next poll when the second sample fails", async () => {
      vi.useFakeTimers();
      oneShotDaemon();
      listedRunningContainers(1);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      engine.statsFailure = true;
      await vi.advanceTimersByTimeAsync(1_000);

      engine.statsFailure = false;
      expect((await backend.listContainers())[0]).toMatchObject({ cpuPercent: null, memPercent: 25 });
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await backend.listContainers())[0].cpuPercent).toBe(20);
    });

    it("works when the reply leaves the previous sample out altogether", async () => {
      vi.useFakeTimers();
      oneShotDaemon().sendsEmptyPrevious = false;
      listedRunningContainers(1);
      const backend = await createDockerBackend({}, "tcp://test");
      expect((await coldList(backend))[0].memPercent).toBe(25);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await backend.listContainers())[0].cpuPercent).toBe(20);
    });

    it("keeps the known CPU figure after a failed second sample, then picks up the next good one", async () => {
      vi.useFakeTimers();
      const daemon = oneShotDaemon();
      listedRunningContainers(1);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      await vi.advanceTimersByTimeAsync(10_000);

      daemon.cpuStep = 200;
      await backend.listContainers();
      engine.statsFailure = true;
      await vi.advanceTimersByTimeAsync(1_000);
      engine.statsFailure = false;
      expect((await backend.listContainers())[0].cpuPercent).toBe(20);

      await vi.advanceTimersByTimeAsync(10_000);
      await backend.listContainers();
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await backend.listContainers())[0].cpuPercent).toBe(40);
    });

    /** Makes one container's stats calls hang without ever settling, as dockerode can after an abort. */
    function hang(hungId: string) {
      const reply = engine.statsReply;
      engine.statsReply = (id, options) => (id === hungId ? new Promise(() => {}) : (reply?.(id, options) ?? {}));
      return () => {
        engine.statsReply = reply;
      };
    }

    it("drops the previous run's CPU figure as soon as the counter reset is seen, even beside a hung container", async () => {
      vi.useFakeTimers();
      const daemon = oneShotDaemon();
      listedRunningContainers(2);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      await vi.advanceTimersByTimeAsync(10_000);

      daemon.cpuStep = -100;
      hang("container1");
      expect((await backend.listContainers())[0].cpuPercent).toBe(20);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await backend.listContainers())[0]).toMatchObject({ cpuPercent: null, memPercent: 25 });
    });

    it("gives the others CPU on time beside a hung container, and gives up on it so later sweeps run", async () => {
      const giveUp = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(giveUp.signal);
      try {
        vi.useFakeTimers();
        oneShotDaemon();
        const recover = hang("container0");
        listedRunningContainers(2);
        const backend = await createDockerBackend({}, "tcp://test");
        await coldList(backend);
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await coldList(backend)).map((row) => row.cpuPercent)).toEqual([null, 20]);

        giveUp.abort(new Error("timed out"));
        await vi.advanceTimersByTimeAsync(1);
        expect(timeout).toHaveBeenCalledWith(10_000);
        timeout.mockRestore();
        recover();
        await backend.listContainers();
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await backend.listContainers()).map((row) => row.cpuPercent)).toEqual([20, 20]);
      } finally {
        timeout.mockRestore();
      }
    });

    it("asks for at most eight samples at once", async () => {
      vi.useFakeTimers();
      oneShotDaemon();
      const reply = engine.statsReply;
      let active = 0;
      let peak = 0;
      engine.statsReply = async (id, options) => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return reply?.(id, options) ?? {};
      };
      listedRunningContainers(30);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(engine.statsCalls).toHaveLength(60);
      expect(peak).toBe(8);
    });

    it("reports CPU as unknown when the container restarted between the samples", async () => {
      vi.useFakeTimers();
      oneShotDaemon(-100); // a restart resets the counter
      listedRunningContainers(1);
      const backend = await createDockerBackend({}, "tcp://test");
      await coldList(backend);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await backend.listContainers())[0].cpuPercent).toBeNull();
    });
  });

  it("collapses concurrent callers (two browser tabs) into one fan-out", async () => {
    listedRunningContainers(3);
    const backend = await createDockerBackend({}, "tcp://test");

    await Promise.all([backend.listContainers(), backend.listContainers()]);

    expect(engine.statsCalls).toHaveLength(3);
  });

  it("serves a second poll inside the TTL from cache and refreshes once it expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    listedRunningContainers(2);
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.listContainers();
    expect(engine.statsCalls).toHaveLength(2);

    vi.setSystemTime(new Date("2024-01-01T00:00:05Z"));
    const cached = await backend.listContainers();
    expect(engine.statsCalls).toHaveLength(2);
    expect(cached[0].cpuPercent).not.toBeNull();

    vi.setSystemTime(new Date("2024-01-01T00:00:09Z"));
    await backend.listContainers();
    expect(engine.statsCalls).toHaveLength(4);
  });

  it("never reports cached stats against a container that has since stopped", async () => {
    listedRunningContainers(1);
    const backend = await createDockerBackend({}, "tcp://test");

    const running = await backend.listContainers();
    expect(running[0].cpuPercent).not.toBeNull();

    engine.listed[0].State = "exited";
    engine.listed[0].Status = "Exited (0) 1 second ago";
    const stopped = await backend.listContainers();

    expect(stopped[0].cpuPercent).toBeNull();
    expect(stopped[0].memUsage).toBeNull();
  });

  it("first-ever list still awaits the fan-out and returns stats", async () => {
    listedRunningContainers(1);
    let release = () => {};
    engine.statsGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const backend = await createDockerBackend({}, "tcp://test");

    let settled = false;
    const pending = backend.listContainers().then((rows) => {
      settled = true;
      return rows;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);

    release();
    const rows = await pending;
    expect(rows[0].cpuPercent).not.toBeNull();
  });

  it("serves an expired cache at once and refreshes in the background, once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    listedRunningContainers(1);
    const backend = await createDockerBackend({}, "tcp://test");
    const first = await backend.listContainers();

    vi.setSystemTime(new Date("2024-01-01T00:00:20Z"));
    engine.statsMemory = 3 * 1024 * 1024;
    let release = () => {};
    engine.statsGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const stale = await backend.listContainers();
    await backend.listContainers();
    expect(stale[0].memUsage).toBe(first[0].memUsage);
    expect(engine.statsCalls).toHaveLength(2);

    release();
    await vi.advanceTimersByTimeAsync(1);
    const fresh = await backend.listContainers();
    expect(fresh[0].memUsage).not.toBe(first[0].memUsage);
  });

  it("keeps old values and raises no unhandled rejection when a background refresh fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      runningContainerFixture();
      const backend = await createDockerBackend({}, "tcp://test");
      const firstSnapshot = await backend.getContainerStats("original1");

      vi.setSystemTime(new Date("2024-01-01T00:00:20Z"));
      engine.statsFailure = true;
      const staleSnapshot = await backend.getContainerStats("original1");
      await vi.advanceTimersByTimeAsync(1);

      expect(staleSnapshot).toEqual(firstSnapshot);
      expect(unhandled).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      process.off("unhandledRejection", unhandled);
      errors.mockRestore();
    }
  });
});

describe("per-container stats cache", () => {
  it("answers twice inside the TTL from one daemon call with the same sampledAt, then refreshes in the background", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    runningContainerFixture();
    const backend = await createDockerBackend({}, "tcp://test");

    const [first] = await backend.getContainerStats("original1");
    vi.setSystemTime(new Date("2024-01-01T00:00:05Z"));
    const [second] = await backend.getContainerStats("original1");
    expect(engine.statsCalls).toHaveLength(1);
    expect(second.sampledAt).toBe(first.sampledAt);

    vi.setSystemTime(new Date("2024-01-01T00:00:20Z"));
    engine.statsMemory = 3 * 1024 * 1024;
    const [stale] = await backend.getContainerStats("original1");
    expect(stale).toEqual(first);
    expect(engine.statsCalls).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    const [fresh] = await backend.getContainerStats("original1");
    expect(fresh.sampledAt).toBe("2024-01-01T00:00:20.000Z");
    expect(fresh.memoryUsageBytes).toBe(3 * 1024 * 1024);
    expect(engine.statsCalls).toHaveLength(2);
  });

  it("never reuses a sample across a restart: the start time is part of the key", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const original = runningContainerFixture();
    if (!original) throw new Error("missing fixture");
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.getContainerStats("original1");
    original.State = { ...original.State, StartedAt: "2024-01-01T00:00:03Z" };
    vi.setSystemTime(new Date("2024-01-01T00:00:04Z"));
    const [afterRestart] = await backend.getContainerStats("original1");

    expect(engine.statsCalls).toHaveLength(2);
    expect(afterRestart.sampledAt).toBe("2024-01-01T00:00:04.000Z");
  });

  it("caps the per-container cache at 200 entries, dropping the oldest", async () => {
    const original = runningContainerFixture();
    if (!original) throw new Error("missing fixture");
    const backend = await createDockerBackend({}, "tcp://test");
    const startedAt = (n: number) => new Date(Date.UTC(2024, 0, 1, 0, 0, n)).toISOString();
    const statsAfterStart = async (n: number) => {
      original.State = { ...original.State, StartedAt: startedAt(n) };
      await backend.getContainerStats("original1");
    };

    // Each restart is a new cache key; 201 of them push the first one out.
    for (let n = 0; n <= 200; n += 1) await statsAfterStart(n);
    expect(engine.statsCalls).toHaveLength(201);

    await statsAfterStart(200); // newest entry: still cached
    expect(engine.statsCalls).toHaveLength(201);
    await statsAfterStart(0); // oldest entry: evicted, so the daemon is asked again
    expect(engine.statsCalls).toHaveLength(202);
  });

  it("never serves a cached running sample once the container has stopped", async () => {
    const original = runningContainerFixture();
    if (!original) throw new Error("missing fixture");
    const backend = await createDockerBackend({}, "tcp://test");

    await backend.getContainerStats("original1");
    original.State = { Status: "exited", Running: false, StartedAt: original.State.StartedAt };
    await backend.getContainerStats("original1");
    await backend.getContainerStats("original1");

    // One cached call while running, then a direct call each time once stopped.
    expect(engine.statsCalls).toHaveLength(3);
  });

  it("getContainerDetails for a missing container still throws not found", async () => {
    const backend = await createDockerBackend({}, "tcp://test");
    await expect(backend.getContainerDetails("ghost")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("container log line buffering", () => {
  it("emits a truncated line when a partial line exceeds the cap", async () => {
    runningContainerFixture();
    const original = engine.containers.get("original1");
    if (!original) throw new Error("missing fixture");
    original.Config.Tty = true;
    const stream = new PassThrough();
    engine.logStream.stream = stream;
    const backend = await createDockerBackend({}, "tcp://test");
    const chunks: string[] = [];
    const unsubscribe = await backend.subscribeToContainerLogs("original1", (chunk) => {
      chunks.push(...chunk.lines.map((line) => line.msg));
    });
    stream.write("x".repeat(70_000));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain("[truncated]");
    expect(chunks[0].length).toBeLessThan(70_000);
    await unsubscribe();
  });
  it("caps a line that arrives complete, whether in one chunk or across two under the cap", async () => {
    runningContainerFixture();
    const original = engine.containers.get("original1");
    if (!original) throw new Error("missing fixture");
    original.Config.Tty = true;
    const stream = new PassThrough();
    engine.logStream.stream = stream;
    const backend = await createDockerBackend({}, "tcp://test");
    const chunks: string[] = [];
    const unsubscribe = await backend.subscribeToContainerLogs("original1", (chunk) => {
      chunks.push(...chunk.lines.map((line) => line.msg));
    });
    stream.write(`t ${"a".repeat(70_000)}\n`);
    stream.write(`t ${"b".repeat(60_000)}`);
    stream.write(`${"b".repeat(60_000)}\nt after\n`);
    expect(chunks).toHaveLength(3);
    expect(chunks.slice(0, 2).every((line) => line.endsWith("[truncated]") && line.length < 66_000)).toBe(true);
    expect(chunks[2]).toBe("after");
    await unsubscribe();
  });
});

describe("container log text", () => {
  async function follow(tty: boolean) {
    const fixture = runningContainerFixture();
    if (!fixture) throw new Error("missing fixture");
    fixture.Config.Tty = tty;
    const stream = new PassThrough();
    engine.logStream.stream = stream;
    const backend = await createDockerBackend({}, "tcp://test");
    const lines: string[] = [];
    await backend.subscribeToContainerLogs("original1", (chunk) => {
      lines.push(...chunk.lines.map((line) => line.msg));
    });
    return { stream, lines };
  }

  it("keeps a character whole when it is split between chunks", async () => {
    const { stream, lines } = await follow(true);
    const bytes = Buffer.from("t caf\u00e9 \u{1F433}\n");
    for (const byte of bytes) stream.write(Buffer.from([byte]));
    expect(lines).toEqual(["caf\u00e9 \u{1F433}"]);
  });

  it("does not mix stdout and stderr when a line of one is cut by the other", async () => {
    const { stream, lines } = await follow(false);
    const frame = (source: 1 | 2, text: string) => stream.write(Buffer.concat([Buffer.from([source]), Buffer.from(text)]));
    frame(1, "t out-");
    frame(2, "t error\n");
    frame(1, "put\n");
    expect(lines).toEqual(["error", "out-put"]);
  });

  it("shows a last line that has no newline", async () => {
    const { stream, lines } = await follow(true);
    stream.end("t first\nt last words");
    await vi.waitFor(() => expect(lines).toEqual(["first", "last words"]));
  });
});

describe("what is in use", () => {
  const container = (fields: object) =>
    engine.listed.push({ Id: "c1", Names: ["/c1"], Image: "x", Labels: {}, State: "exited", Status: "", Ports: [], Created: 1, ...fields });

  it("counts a network's containers, stopped ones included, which /networks itself leaves out", async () => {
    engine.networks = [{ Id: "n1", Name: "shop_default" }, { Id: "n2", Name: "idle" }, { Id: "n3", Name: "new" }];
    container({ NetworkSettings: { Networks: { shop_default: { NetworkID: "n1" }, new: { NetworkID: "" } } } });
    const backend = await createDockerBackend({}, "tcp://test");
    expect((await backend.listNetworks()).map((network) => network.containers)).toEqual([1, 0, 1]);
  });

  it("marks used images and names one that was pulled by digest", async () => {
    engine.images.set("a", { Id: "sha256:a", RepoTags: ["web:1"], Size: 1, Created: "1" });
    engine.images.set("b", Object.assign({ Id: "sha256:b", RepoTags: [], Size: 1, Created: "1" }, { RepoDigests: ["ghcr.io/x/y@sha256:1"] }));
    container({ ImageID: "sha256:b" });
    const backend = await createDockerBackend({}, "tcp://test");
    expect(await backend.listImages()).toMatchObject([
      { repository: "web", tag: "1", inUse: false },
      { repository: "ghcr.io/x/y", tag: "<none>", inUse: true },
    ]);
  });

  it("still lists both, with usage unknown, when the containers cannot be read", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    engine.networks = [{ Id: "n1", Name: "shop_default" }];
    engine.images.set("a", { Id: "sha256:a", RepoTags: ["web:1"], Size: 1, Created: "1" });
    engine.listFails = true;
    const backend = await createDockerBackend({}, "tcp://test");
    expect((await backend.listNetworks())[0].containers).toBeNull();
    expect((await backend.listImages())[0].inUse).toBeNull();
    errors.mockRestore();
  });
});

describe("container monitoring", () => {
  it("reads Docker's policy and only updates the restart setting", async () => {
    runningContainerFixture();
    const backend = await createDockerBackend({}, "tcp://test");
    const initial = await backend.readPolicy("original1");
    expect(initial.policy).toEqual({ name: "unless-stopped", retries: 0 });
    const original = structuredClone(engine.containers.get("original1")!.HostConfig);
    await backend.updatePolicy("original1", { name: "on-failure", retries: 3 });
    expect((await backend.readPolicy("original1")).policy).toEqual({ name: "on-failure", retries: 3 });
    expect(engine.containers.get("original1")!.HostConfig).toEqual({
      ...original,
      RestartPolicy: { Name: "on-failure", MaximumRetryCount: 3 },
    });
    expect(engine.calls).toEqual([]);
  });
});
