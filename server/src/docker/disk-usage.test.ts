import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Docker from "dockerode";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearBuildCache, readDiskUsage, summarizeDiskUsage } from "./disk-usage";

describe("summarizeDiskUsage", () => {
  it("takes a current engine's own totals and its volume sizes", () => {
    const totals = { TotalCount: 3, TotalSize: 100, Reclaimable: 40 };
    const usage = summarizeDiskUsage({
      ImageUsage: totals,
      ContainerUsage: { ...totals, Items: [{ Id: "0123456789abcdef", SizeRw: 9 }, { Id: "ffffffffffffffff" }] },
      VolumeUsage: {
        ...totals,
        Items: [
          { Name: "data", UsageData: { Size: 70, RefCount: 1 } },
          { Name: "remote", UsageData: { Size: -1, RefCount: -1 } },
        ],
      },
      BuildCacheUsage: totals,
    });
    expect(usage.images).toEqual({ count: 3, sizeBytes: 100, reclaimableBytes: 40 });
    expect(usage.volumeSizes).toEqual({ data: 70 });
    expect(usage.containerSizes).toEqual({ "0123456789ab": 9, ffffffffffff: 0 });
  });

  it("works the figures out for an engine that only sends the items", () => {
    const usage = summarizeDiskUsage({
      LayersSize: 1000,
      Images: [
        { Containers: 1, Size: 600, SharedSize: 200 },
        { Containers: 0, Size: 600, SharedSize: 200 },
        { Containers: 0, Size: 600, SharedSize: -1 },
      ],
      Containers: [
        { Id: "a", State: "running", SizeRw: 10 },
        { Id: "b", State: "paused", SizeRw: 5 },
        { Id: "c", State: "exited", SizeRw: 7 },
        { Id: "d", State: "created" },
      ],
      Volumes: [
        { Name: "used", UsageData: { Size: 50, RefCount: 1 } },
        { Name: "idle", UsageData: { Size: 30, RefCount: 0 } },
        { Name: "unknown", UsageData: { Size: -1, RefCount: 0 } },
      ],
      BuildCache: [
        { InUse: false, Shared: false, Size: 20 },
        { InUse: true, Shared: false, Size: 8 },
        { InUse: false, Shared: true, Size: 99 },
      ],
    });
    expect(usage.images).toEqual({ count: 3, sizeBytes: 1000, reclaimableBytes: 400 });
    expect(usage.containers).toEqual({ count: 4, sizeBytes: 22, reclaimableBytes: 7 });
    expect(usage.volumes).toEqual({ count: 3, sizeBytes: 80, reclaimableBytes: 30 });
    expect(usage.buildCache).toEqual({ count: 3, sizeBytes: 28, reclaimableBytes: 20 });
    expect(usage.volumeSizes).toEqual({ used: 50, idle: 30 });
  });

  it("reads an engine with nothing on it as zero", () => {
    const usage = summarizeDiskUsage({ LayersSize: 0, Images: null, Containers: null, Volumes: null, BuildCache: null });
    expect(usage.buildCache).toEqual({ count: 0, sizeBytes: 0, reclaimableBytes: 0 });
  });
});

describe("requests sent to the engine", () => {
  let server: Server;
  const seen: string[] = [];
  beforeEach(async () => {
    seen.length = 0;
    server = createServer((request, response) => {
      seen.push(`${request.method} ${request.url}`);
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ SpaceReclaimed: 5 }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  // dockerode's own df() and pruneBuilder() leave these options out, which would free less than the page promises.
  it("carry the options that make them complete", async () => {
    const { port } = server.address() as AddressInfo;
    const docker = new Docker({ host: "127.0.0.1", port, protocol: "http" });
    await readDiskUsage(docker);
    expect(await clearBuildCache(docker)).toEqual({ freedBytes: 5 });
    expect(seen).toEqual(["GET /system/df?verbose=1", "POST /build/prune?all=1"]);
  });
});
