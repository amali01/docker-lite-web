import type Docker from "dockerode";
import type { DiskUsage, DiskUsageEntry } from "../../../src/lib/api/types";

/** API 1.52+ sends totals; with `verbose` it also sends the items, and leaves out the older arrays. */
type Totals<Item> = { TotalCount?: number; TotalSize?: number; Reclaimable?: number; Items?: Item[] | null };
type ContainerItem = { Id: string; State?: string; SizeRw?: number };
type VolumeItem = { Name: string; UsageData?: { Size: number; RefCount: number } | null };

export type DiskUsageResponse = {
  ImageUsage?: Totals<unknown>;
  ContainerUsage?: Totals<ContainerItem>;
  VolumeUsage?: Totals<VolumeItem>;
  BuildCacheUsage?: Totals<unknown>;
  LayersSize?: number;
  Images?: Array<{ Containers: number; Size: number; SharedSize: number }> | null;
  Containers?: ContainerItem[] | null;
  Volumes?: VolumeItem[] | null;
  BuildCache?: Array<{ InUse: boolean; Shared: boolean; Size: number }> | null;
};

/** dockerode's own df() and pruneBuilder() drop their query options, so both calls go through the modem. */
function request(docker: Docker, method: "GET" | "POST", path: string, query: object) {
  return new Promise<unknown>((resolve, reject) => {
    docker.modem.dial(
      { path: `${path}?`, method, options: { _query: query, _body: {} }, statusCodes: { 200: true, 500: "server error" } },
      (error, data) => (error ? reject(error) : resolve(data)),
    );
  });
}

/** Docker reports -1 for a size it does not know. */
const known = (size?: number) => Math.max(0, size ?? 0);
const sum = (sizes: Array<number | undefined>) => sizes.reduce<number>((total, size) => total + known(size), 0);

const fromTotals = (usage: Totals<unknown>): DiskUsageEntry => ({
  count: usage.TotalCount ?? 0,
  sizeBytes: known(usage.TotalSize),
  reclaimableBytes: known(usage.Reclaimable),
});

/** The engine's own totals when it sends them; otherwise the same figures worked out from the items. */
export function summarizeDiskUsage(response: DiskUsageResponse): DiskUsage {
  const images = response.Images ?? [];
  const containers = response.ContainerUsage?.Items ?? response.Containers ?? [];
  const volumes = response.VolumeUsage?.Items ?? response.Volumes ?? [];
  const cache = (response.BuildCache ?? []).filter((entry) => !entry.Shared);
  const live = ["running", "paused", "restarting"];

  return {
    images: response.ImageUsage
      ? fromTotals(response.ImageUsage)
      : {
          count: images.length,
          sizeBytes: known(response.LayersSize),
          // Only what no other image shares: the rest stays as long as one of them does.
          reclaimableBytes: sum(
            images
              .filter((image) => image.Containers === 0 && image.Size >= 0 && image.SharedSize >= 0)
              .map((image) => image.Size - image.SharedSize),
          ),
        },
    containers: response.ContainerUsage
      ? fromTotals(response.ContainerUsage)
      : {
          count: containers.length,
          sizeBytes: sum(containers.map((container) => container.SizeRw)),
          reclaimableBytes: sum(
            containers.filter((container) => !live.includes(container.State ?? "")).map((container) => container.SizeRw),
          ),
        },
    volumes: response.VolumeUsage
      ? fromTotals(response.VolumeUsage)
      : {
          count: volumes.length,
          sizeBytes: sum(volumes.map((volume) => volume.UsageData?.Size)),
          reclaimableBytes: sum(
            volumes.filter((volume) => volume.UsageData?.RefCount === 0).map((volume) => volume.UsageData?.Size),
          ),
        },
    buildCache: response.BuildCacheUsage
      ? fromTotals(response.BuildCacheUsage)
      : {
          count: response.BuildCache?.length ?? 0,
          sizeBytes: sum(cache.map((entry) => entry.Size)),
          reclaimableBytes: sum(cache.filter((entry) => !entry.InUse).map((entry) => entry.Size)),
        },
    volumeSizes: Object.fromEntries(
      volumes.flatMap(({ Name, UsageData }) => (UsageData && UsageData.Size >= 0 ? [[Name, UsageData.Size]] : [])),
    ),
    // Docker leaves SizeRw out for a container that wrote nothing.
    containerSizes: Object.fromEntries(containers.map(({ Id, SizeRw }) => [Id.slice(0, 12), known(SizeRw)])),
  };
}

export async function readDiskUsage(docker: Docker) {
  return summarizeDiskUsage((await request(docker, "GET", "/system/df", { verbose: 1 })) as DiskUsageResponse);
}

/** Everything no running build uses, like `docker builder prune --all`. */
export async function clearBuildCache(docker: Docker) {
  const result = (await request(docker, "POST", "/build/prune", { all: 1 })) as { SpaceReclaimed?: number };
  return { freedBytes: known(result.SpaceReclaimed) };
}
