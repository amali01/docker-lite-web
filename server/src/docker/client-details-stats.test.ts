import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDockerBackend } from "./client";

/**
 * First view of a running container's details: answered from one daemon sample (CPU unknown) while the full,
 * ~1-2 s two-sample call fills the cache in the background. Kept apart from client.test.ts on purpose — that
 * file's fixtures and call-count assertions pin the /stats endpoint, which this path must not change.
 */
const daemon = vi.hoisted(() => {
  let releaseFull: (() => void) | null = null;
  return {
    calls: [] as string[],
    running: true,
    fullFails: false,
    oneShotFails: false,
    /** While set, full (two-sample) stats calls wait until release() — the daemon's ~1-2 s CPU sampling. */
    gate: null as Promise<void> | null,
    hold() {
      this.gate = new Promise<void>((resolve) => {
        releaseFull = resolve;
      });
    },
    release() {
      releaseFull?.();
      this.gate = null;
    },
    reset() {
      this.calls = [];
      this.running = true;
      this.fullFails = false;
      this.oneShotFails = false;
      this.gate = null;
    },
  };
});

vi.mock("dockerode", () => {
  class FakeContainer {
    constructor(public id: string) {}

    async inspect() {
      return {
        Id: "c1",
        Name: "/web",
        Created: "2024-01-01T00:00:00Z",
        Config: { Image: "busybox", Labels: {} },
        State: daemon.running
          ? { Status: "running", Running: true, StartedAt: "2024-01-01T00:00:00Z" }
          : { Status: "exited", Running: false, StartedAt: "2024-01-01T00:00:00Z" },
        NetworkSettings: { Ports: {} },
        Mounts: [],
      };
    }

    async stats(options: { stream?: boolean; "one-shot"?: boolean }) {
      const oneShot = options["one-shot"] === true;
      daemon.calls.push(oneShot ? "one-shot" : "full");
      if (oneShot && daemon.oneShotFails) throw new Error("one-shot unavailable");
      if (!oneShot) {
        if (daemon.gate) await daemon.gate;
        if (daemon.fullFails) throw new Error("stats unavailable");
      }
      return {
        cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
        // A one-shot reply has no previous sample: zero usage and no system total (as Docker 29 sends it).
        precpu_stats: oneShot ? { cpu_usage: { total_usage: 0 } } : { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
        memory_stats: { usage: 1024 * 1024, limit: 4 * 1024 * 1024, stats: { cache: 0 } },
      };
    }
  }

  return {
    default: class FakeDocker {
      getContainer(id: string) {
        return new FakeContainer(id);
      }
    },
  };
});

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  daemon.reset();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  daemon.release();
  consoleError.mockRestore();
});

describe("first container details view", () => {
  it("answers from one sample without waiting for the full one, with CPU unknown and no made-up stats sample", async () => {
    daemon.hold();
    const backend = await createDockerBackend({}, "tcp://test");

    const details = await backend.getContainerDetails("c1");

    expect(details.summary.cpuPercent).toBeNull();
    expect(details.summary.memUsage).toBe("1.0 MB");
    expect(details.stats).toEqual([]);
    expect(daemon.calls.sort()).toEqual(["full", "one-shot"]);
  });

  it("serves CPU from the cache once the background sample has landed", async () => {
    const backend = await createDockerBackend({}, "tcp://test");
    await backend.getContainerDetails("c1");
    await vi.waitFor(() => expect(daemon.calls).toContain("full"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const details = await backend.getContainerDetails("c1");

    expect(details.summary.cpuPercent).toBe(20);
    expect(details.stats).toHaveLength(1);
    expect(daemon.calls.filter((call) => call === "one-shot")).toHaveLength(1);
    expect(daemon.calls.filter((call) => call === "full")).toHaveLength(1);
  });

  it.each([["details first"], ["stats first"]])("shares one full sample with a concurrent /stats call (%s)", async (order) => {
    daemon.hold();
    const backend = await createDockerBackend({}, "tcp://test");

    let details: ReturnType<typeof backend.getContainerDetails>;
    let stats: ReturnType<typeof backend.getContainerStats>;
    if (order === "details first") {
      details = backend.getContainerDetails("c1");
      stats = backend.getContainerStats("c1");
    } else {
      stats = backend.getContainerStats("c1");
      details = backend.getContainerDetails("c1");
    }
    await details;
    daemon.release();
    const [statsSample] = await stats;

    expect(daemon.calls.filter((call) => call === "full")).toHaveLength(1);
    expect(statsSample).toMatchObject({ cpuPercent: 20 });
  });

  it("still answers, and logs instead of leaking a rejection, when the background sample fails", async () => {
    daemon.fullFails = true;
    const backend = await createDockerBackend({}, "tcp://test");

    const details = await backend.getContainerDetails("c1");
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());

    expect(details.summary.cpuPercent).toBeNull();
    await expect(backend.getContainerStats("c1")).rejects.toThrow();
  });

  it("logs a failed background sample once when two first views share it", async () => {
    daemon.hold();
    daemon.fullFails = true;
    const backend = await createDockerBackend({}, "tcp://test");

    const both = Promise.all([backend.getContainerDetails("c1"), backend.getContainerDetails("c1")]);
    await vi.waitFor(() => expect(daemon.calls.filter((call) => call === "one-shot")).toHaveLength(2));
    daemon.release();
    await both;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(daemon.calls.filter((call) => call === "full")).toHaveLength(1);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("falls back to the full sample, with CPU, when the one-shot call fails", async () => {
    daemon.oneShotFails = true;
    const backend = await createDockerBackend({}, "tcp://test");

    const details = await backend.getContainerDetails("c1");

    expect(details.summary.cpuPercent).toBe(20);
    expect(daemon.calls.filter((call) => call === "full")).toHaveLength(1);
  });

  it("reports the one-shot error when the full sample fails too", async () => {
    daemon.oneShotFails = true;
    daemon.fullFails = true;
    const backend = await createDockerBackend({}, "tcp://test");

    await expect(backend.getContainerDetails("c1")).rejects.toThrow("one-shot unavailable");
  });

  it("tags the details and every stats sample with the run they belong to", async () => {
    daemon.oneShotFails = true;
    const backend = await createDockerBackend({}, "tcp://test");

    const details = await backend.getContainerDetails("c1");
    const [statsSample] = await backend.getContainerStats("c1");

    expect(details.summary.startedAt).toBe("2024-01-01T00:00:00Z");
    expect(details.stats[0]?.startedAt).toBe("2024-01-01T00:00:00Z");
    expect(statsSample?.startedAt).toBe("2024-01-01T00:00:00Z");
  });

  it("shows no readings for a stopped container, and does not ask for any", async () => {
    daemon.running = false;
    const backend = await createDockerBackend({}, "tcp://test");

    const details = await backend.getContainerDetails("c1");

    expect(daemon.calls).toEqual([]);
    expect(details.summary).toMatchObject({ status: "stopped", cpuPercent: null, memUsage: null, blockIO: null });
    expect(details.stats).toEqual([]);
  });
});
