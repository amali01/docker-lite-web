import type { RestartPolicy } from "../../../src/lib/api/types";
import { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import Docker from "dockerode";
import {
  mockContainerDetails,
  mockContainers,
  mockDiskUsage,
  mockImages,
  mockNetworks,
  mockSystemInfo,
  mockVolumes,
} from "../../../src/lib/mock-data";
import {
  ContainerDetails,
  ContainerLabelEntry,
  ContainerMountSummary,
  ContainerPortBinding,
  ContainerSummary,
  DockerBackend,
  BackendError,
  ImageSummary,
  NetworkSummary,
  VolumeSummary,
} from "../types";
import {
  createDockerClient,
  createSshDockerConnectionConfig,
  createTcpTlsDockerConnectionConfig,
  type DockerConnectionOptions,
} from "../engine-targets/connection-test";
import { subscribeToChanges } from "./changes";
import { clearBuildCache, readDiskUsage } from "./disk-usage";
import { formatDiskBytes } from "../../../src/lib/format-bytes";
import { formatBytes, formatCreatedDate, formatPercentage, formatPorts, formatUnixDate } from "../format";

const DEFAULT_SOCKET_PATH = process.env.DOCKLITE_DOCKER_SOCKET ?? "/var/run/docker.sock";

type MutableMockState = {
  containers: ContainerSummary[];
  images: ImageSummary[];
  volumes: VolumeSummary[];
  networks: NetworkSummary[];
  buildCache: number[];
};

type DockerNetworkStats = {
  rx_bytes?: number;
  tx_bytes?: number;
};

type DockerStatsSnapshot = {
  cpu_stats: {
    cpu_usage: {
      total_usage: number;
      percpu_usage?: number[];
    };
    system_cpu_usage: number;
    online_cpus?: number;
  };
  precpu_stats: {
    cpu_usage: {
      total_usage: number;
    };
    system_cpu_usage: number;
  };
  memory_stats: {
    usage?: number;
    limit?: number;
    stats?: {
      cache?: number;
      inactive_file?: number;
    };
  };
  networks?: Record<string, DockerNetworkStats>;
  blkio_stats?: { io_service_bytes_recursive?: Array<{ op: string; value: number }> | null };
};

type DockerInspectPortBinding = {
  HostIp?: string;
  HostPort?: string;
} | null;

type DockerInspectInfo = {
  Id: string;
  Name: string;
  Config: {
    Image: string;
    Labels?: Record<string, string>;
  };
  State?: {
    Status?: string;
    StartedAt?: string;
  };
  NetworkSettings: {
    Ports?: Record<string, DockerInspectPortBinding[] | null>;
  };
  Mounts?: Array<{
    Source?: string;
    Destination?: string;
    Type?: string;
    RW?: boolean;
    Propagation?: string;
  }>;
  Created?: string;
};

type DestroyableStream = NodeJS.ReadWriteStream & {
  destroy?: () => void;
};

const ANSI_ESCAPE_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

function cloneMockState(): MutableMockState {
  return {
    containers: structuredClone(mockContainers),
    images: structuredClone(mockImages),
    volumes: structuredClone(mockVolumes),
    networks: structuredClone(mockNetworks),
    buildCache: [...mockDiskUsage.buildCache],
  };
}

function normalizeContainerName(name: string) {
  return name.replace(/^\//, "");
}

/**
 * The Docker API returns `CreatedAt` for volumes but `@types/dockerode`'s
 * `VolumeInspectInfo` does not declare it, so read it defensively rather than
 * stamping "now" on every volume (M6 in CODE-AUDIT.md). Engines that omit the
 * field fall back to the current time, which is what the old code always did.
 */
export function readVolumeCreatedAt(volume: object): string {
  if ("CreatedAt" in volume && typeof volume.CreatedAt === "string" && volume.CreatedAt.trim()) {
    return volume.CreatedAt;
  }

  return new Date().toISOString();
}

/**
 * Split an image reference into repository + tag.
 *
 * A naive `split(":")` breaks on the two references that legitimately contain
 * a colon inside the repository part (M5 in CODE-AUDIT.md):
 *   - a registry port:  `registry.example.com:5000/app`  (no tag at all)
 *   - a digest:         `alpine@sha256:abc…`
 * The tag separator is only the last `:` that appears *after* the last `/`.
 */
export function parseImageReference(reference: string): { repository: string; tag: string } {
  const trimmed = reference.trim();
  const digestSeparator = trimmed.indexOf("@");

  if (digestSeparator !== -1) {
    return { repository: trimmed.slice(0, digestSeparator), tag: trimmed.slice(digestSeparator + 1) };
  }

  const tagSeparator = trimmed.lastIndexOf(":");

  if (tagSeparator > trimmed.lastIndexOf("/")) {
    return { repository: trimmed.slice(0, tagSeparator), tag: trimmed.slice(tagSeparator + 1) };
  }

  return { repository: trimmed, tag: "latest" };
}

/**
 * Label-only project match: the ONLY match a destructive action may use.
 * `com.docker.compose.project` is set by Docker Compose itself and cannot be
 * spoofed by an unrelated container's name.
 */
function checkMembership(actual: string[], expected?: string[]) {
  if (!expected) return;
  const approved = new Set(expected);
  if (actual.length !== approved.size || actual.some((id) => !approved.has(id))) {
    throw new BackendError(
      409,
      "membership_changed",
      "Stack membership changed. Review the updated list and try again.",
    );
  }
}

export function isContainerLabeledForProject(container: { composeProject: string | null }, project: string) {
  return container.composeProject === project;
}

function getContainerStatus(state?: string, status?: string): ContainerSummary["status"] {
  if (state === "running") {
    return "running";
  }

  if (state === "paused") {
    return "paused";
  }

  if (state === "restarting") {
    return "restarting";
  }

  if (status?.toLowerCase().includes("up")) {
    return "running";
  }

  return "stopped";
}

function createBackendError(error: unknown) {
  if (error instanceof BackendError) {
    return error;
  }

  if (error instanceof Error) {
    return new BackendError(500, "internal_error", error.message);
  }

  return new BackendError(500, "internal_error", "Unexpected backend error");
}

function createContainerNotFoundError(error: unknown) {
  const statusCode = (error as { statusCode?: number })?.statusCode;
  if (statusCode === 404) {
    return new BackendError(404, "not_found", "Container not found");
  }

  return createBackendError(error);
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unexpected error";
}

function isAlreadyInDesiredStateError(error: unknown) {
  const statusCode = (error as { statusCode?: number })?.statusCode;
  return statusCode === 304;
}

function ensureName(value: string, resource: string) {
  if (!value.trim()) {
    throw new BackendError(400, "invalid_request", `${resource} name is required`);
  }
}

async function ensureSocketAccessible(socketPath: string) {
  try {
    await access(socketPath);
  } catch (error) {
    throw new BackendError(
      503,
      "docker_unavailable",
      `Docker socket is not accessible at ${socketPath}`,
      error instanceof Error ? error.message : undefined,
    );
  }
}

function mapInspectMounts(
  mounts:
    Array<{ Source?: string; Destination?: string; Type?: string; RW?: boolean; Propagation?: string }> | undefined,
): ContainerMountSummary[] {
  return (mounts ?? []).map((mount) => ({
    source: mount.Source ?? "",
    destination: mount.Destination ?? "",
    type: mount.Type ?? "volume",
    readOnly: mount.RW === false,
    propagation: mount.Propagation ? mount.Propagation : null,
  }));
}

function mapInspectPorts(ports: Record<string, DockerInspectPortBinding[] | null> | undefined): ContainerPortBinding[] {
  return Object.entries(ports ?? {}).flatMap(([containerPort, bindings]) => {
    const [privatePortText, protocolText = "tcp"] = containerPort.split("/");
    const privatePort = Number(privatePortText);
    const protocol = protocolText === "udp" ? "udp" : "tcp";

    if (!bindings || bindings.length === 0) {
      return [{ ip: null, privatePort, publicPort: null, protocol }];
    }

    return bindings.map((binding) => ({
      ip: binding?.HostIp ?? null,
      privatePort,
      publicPort: binding?.HostPort ? Number(binding.HostPort) : null,
      protocol,
    }));
  });
}

function mapInspectLabels(labels: Record<string, string> | undefined): ContainerLabelEntry[] {
  return Object.entries(labels ?? {}).map(([key, value]) => ({ key, value }));
}

function summarizeStats(stats: DockerStatsSnapshot) {
  let cpuPercent = 0;
  const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
  const systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;

  if (systemDelta > 0 && cpuDelta > 0) {
    const numCpus = stats.cpu_stats.online_cpus || stats.cpu_stats.cpu_usage.percpu_usage?.length || 1;
    cpuPercent = (cpuDelta / systemDelta) * numCpus * 100.0;
  }

  const usage = stats.memory_stats.usage || 0;
  const cache = stats.memory_stats.stats?.cache || stats.memory_stats.stats?.inactive_file || 0;
  const realUsage = Math.max(0, usage - cache);
  const limit = stats.memory_stats.limit || 0;
  const memoryUsage = formatBytes(realUsage) ?? "0 B";
  const memoryLimit = limit > 0 ? formatBytes(limit) : null;

  let netIO: string | null = null;
  if (stats.networks) {
    let totalRx = 0;
    let totalTx = 0;
    for (const [, networkData] of Object.entries(stats.networks) as Array<[string, DockerNetworkStats]>) {
      totalRx += networkData.rx_bytes || 0;
      totalTx += networkData.tx_bytes || 0;
    }
    const rxMB = totalRx / (1024 * 1024);
    const txMB = totalTx / (1024 * 1024);
    netIO = `↓${rxMB.toFixed(2)} MB ,↑${txMB.toFixed(2)} MB`;
  }

  return {
    cpuPercent: formatPercentage(cpuPercent) ?? 0,
    memoryUsage,
    memoryUsageBytes: realUsage,
    memoryLimit,
    memoryLimitBytes: limit > 0 ? limit : null,
    memPercent: limit > 0 ? (formatPercentage((realUsage / limit) * 100.0) ?? 0) : 0,
    netIO,
    blockIO: ["read", "write"]
      .map((op) =>
        formatDiskBytes(
          (stats.blkio_stats?.io_service_bytes_recursive ?? [])
            .filter((entry) => entry.op.toLowerCase() === op)
            .reduce((total, entry) => total + entry.value, 0),
        ),
      )
      .join(" / "),
  };
}

function mapInspectToSummary(details: DockerInspectInfo, stats?: DockerStatsSnapshot): ContainerSummary {
  const inspectDetails = details;
  const summary = mapContainerSummary({
    id: inspectDetails.Id.slice(0, 12),
    name: inspectDetails.Name,
    image: inspectDetails.Config.Image,
    composeProject: inspectDetails.Config.Labels?.["com.docker.compose.project"] ?? null,
    composeService: inspectDetails.Config.Labels?.["com.docker.compose.service"] ?? null,
    state: inspectDetails.State?.Status,
    status:
      inspectDetails.State?.Status === "running"
        ? `Up since ${inspectDetails.State.StartedAt}`
        : inspectDetails.State?.Status,
    ports: Object.entries(inspectDetails.NetworkSettings.Ports ?? {}).flatMap(([containerPort, bindings]) => {
      if (!bindings) {
        const [privatePort, protocol] = containerPort.split("/");
        return [{ PrivatePort: Number(privatePort), Type: protocol }];
      }

      return bindings.map((binding) => ({
        IP: binding?.HostIp,
        PublicPort: Number(binding?.HostPort),
        PrivatePort: Number(containerPort.split("/")[0]),
        Type: containerPort.split("/")[1],
      }));
    }),
    createdAt: inspectDetails.Created,
  });

  if (!stats) {
    return summary;
  }

  const statSummary = summarizeStats(stats);
  return {
    ...summary,
    cpuPercent: statSummary.cpuPercent,
    memUsage: statSummary.memoryUsage,
    memPercent: statSummary.memPercent,
    memLimit: statSummary.memoryLimit,
    netIO: statSummary.netIO,
    blockIO: statSummary.blockIO,
  };
}

/** No `stats` for a container that is not running: it has no readings, which is not the same as zero.
 * `cpuKnown: false` for a one-shot sample: CPU % needs two samples, so it is reported as unknown, never made up. */
function buildContainerDetailsFromInspect(
  details: DockerInspectInfo,
  stats?: DockerStatsSnapshot,
  cpuKnown = true,
): ContainerDetails {
  const inspectDetails = details;
  const statSummary = stats && summarizeStats(stats);
  const summary = { ...mapInspectToSummary(inspectDetails, stats), startedAt: inspectDetails.State?.StartedAt };

  return {
    summary: cpuKnown ? summary : { ...summary, cpuPercent: null },
    mounts: mapInspectMounts(inspectDetails.Mounts),
    ports: mapInspectPorts(inspectDetails.NetworkSettings.Ports),
    labels: mapInspectLabels(inspectDetails.Config.Labels),
    inspect: {
      raw: structuredClone(inspectDetails) as Record<string, unknown>,
    },
    stats: statSummary && cpuKnown
      ? [
          {
            sampledAt: new Date().toISOString(),
            cpuPercent: statSummary.cpuPercent,
            memoryUsageBytes: statSummary.memoryUsageBytes,
            memoryLimitBytes: statSummary.memoryLimitBytes,
            startedAt: inspectDetails.State?.StartedAt,
          },
        ]
      : [],
  };
}

export function createMockBackend(
  selectedEngineId = "mock",
  socketPath = DEFAULT_SOCKET_PATH,
  endpoint = `unix://${socketPath}`,
): DockerBackend {
  const state = cloneMockState();
  const policies = new Map<string, RestartPolicy>();

  return {
    async getEngineInfo() {
      return {
        ...mockSystemInfo,
        connected: true,
        endpoint,
        selectedEngineId,
        serverTime: new Date().toISOString(),
      };
    },
    async readPolicy(id) {
      const item = state.containers.find((c) => c.id === id);
      if (!item) throw new BackendError(404, "not_found", "Container not found");
      return {
        id,
        policy: policies.get(id) ?? { name: "no", retries: 0 },
        autoRemove: false,
        running: item.status === "running" || item.status === "paused",
      };
    },
    async updatePolicy(id, policy) {
      await this.readPolicy(id);
      policies.set(id, policy);
    },
    async listContainers() {
      return state.containers;
    },
    async getContainerDetails(id) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      const details = mockContainerDetails[id];

      if (!details) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      return {
        ...structuredClone(details),
        summary: { ...container },
      };
    },
    async getContainerInspect(id) {
      const details = mockContainerDetails[id];

      if (!details) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      return structuredClone(details.inspect);
    },
    async getContainerStats(id) {
      const details = mockContainerDetails[id];

      if (!details) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      return structuredClone(details.stats);
    },
    async runContainer(payload) {
      const image = payload.image.trim();

      if (!image) {
        throw new BackendError(400, "invalid_request", "Image name is required");
      }

      const newContainer: ContainerSummary = {
        id: randomUUID().slice(0, 12),
        name: payload.name?.trim() || `${image.split(":")[0].split("/").pop()}-${randomUUID().slice(0, 4)}`,
        image,
        composeProject: null,
        composeService: null,
        status: "running",
        state: "Up just now",
        ports: payload.ports
          .filter((port) => port.host && port.container)
          .map((port) => `0.0.0.0:${port.host}->${port.container}/${port.protocol ?? "tcp"}`)
          .join(", "),
        created: new Date().toISOString(),
        cpuPercent: 0,
        memUsage: "0 B",
        memPercent: 0,
        memLimit: "512 MiB",
        netIO: "0 B / 0 B",
        blockIO: "0 B / 0 B",
      };

      state.containers.unshift(newContainer);
      return newContainer;
    },
    async startContainer(id) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      container.status = "running";
      container.state = "Up just now";
      return container;
    },
    async stopContainer(id) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      container.status = "stopped";
      container.state = "Exited (0) just now";
      return container;
    },
    async restartContainer(id) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      container.status = "running";
      container.state = "Up just now";
      return container;
    },
    async rebuildContainer(id) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      container.status = "running";
      container.state = "Up just now";
      return container;
    },
    async removeContainer(id) {
      const index = state.containers.findIndex((item) => item.id === id);

      if (index === -1) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      state.containers.splice(index, 1);
    },
    async startComposeProject(project, ids) {
      checkMembership(
        state.containers.filter((c) => c.composeProject === project).map((c) => c.id),
        ids,
      );
      let hasMatch = false;

      for (const container of state.containers) {
        if (!isContainerLabeledForProject(container, project)) {
          continue;
        }

        container.status = "running";
        container.state = "Up just now";
        hasMatch = true;
      }

      if (!hasMatch) {
        throw new BackendError(404, "not_found", `Compose project '${project}' was not found`);
      }
    },
    async stopComposeProject(project, ids) {
      checkMembership(
        state.containers.filter((c) => c.composeProject === project).map((c) => c.id),
        ids,
      );
      let hasMatch = false;

      for (const container of state.containers) {
        if (!isContainerLabeledForProject(container, project)) {
          continue;
        }

        container.status = "stopped";
        container.state = "Exited (0) just now";
        hasMatch = true;
      }

      if (!hasMatch) {
        throw new BackendError(404, "not_found", `Compose project '${project}' was not found`);
      }
    },
    async removeComposeProject(project, ids) {
      checkMembership(
        state.containers.filter((c) => c.composeProject === project).map((c) => c.id),
        ids,
      );
      const beforeCount = state.containers.length;
      state.containers = state.containers.filter((container) => !isContainerLabeledForProject(container, project));

      if (beforeCount === state.containers.length) {
        throw new BackendError(404, "not_found", `Compose project '${project}' was not found`);
      }
    },
    async subscribeToContainerLogs(id, onChunk, live) {
      const container = state.containers.find((item) => item.id === id);

      if (!container) {
        throw new BackendError(404, "not_found", "Container not found");
      }

      const sendChunk = (msg: string) =>
        onChunk({
          containerId: container.id,
          lines: [{ time: new Date().toISOString(), msg }],
        });

      if (!live) {
        sendChunk("Starting application...");
        sendChunk("Listening on 0.0.0.0:3000");
      }

      const interval = setInterval(() => {
        if (live && (!state.containers.includes(container) || container.status === "stopped")) {
          clearInterval(interval);
          live.onEnd();
          return;
        }
        if (live && container.status !== "running") return;
        sendChunk(`[INFO] heartbeat ${new Date().toISOString()}`);
      }, 1500);
      interval.unref?.();

      return async () => {
        clearInterval(interval);
      };
    },
    async listImages() {
      return state.images;
    },
    async pullImage(payload) {
      const imageName = payload.image.trim();

      if (!imageName) {
        throw new BackendError(400, "invalid_request", "Image name is required");
      }

      const { repository, tag } = parseImageReference(imageName);
      const image: ImageSummary = {
        id: `sha256:${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        repository,
        tag,
        size: "0 B",
        created: formatCreatedDate(new Date().toISOString()),
      };
      state.images.unshift(image);
      return image;
    },
    async removeImage(id, tag) {
      const index = state.images.findIndex((item) => item.id === id);

      if (index === -1) {
        throw new BackendError(404, "not_found", "Image not found");
      }

      if (tag) {
        const image = state.images[index];
        if (!image.tags?.includes(tag) || image.tags.length < 2)
          throw new BackendError(409, "tags_changed", "Cannot remove this tag");
        image.tags = image.tags.filter((value) => value !== tag);
        Object.assign(image, parseImageReference(image.tags[0]));
      } else state.images.splice(index, 1);
    },
    async listVolumes() {
      return state.volumes;
    },
    async createVolume(payload) {
      ensureName(payload.name, "Volume");
      const volume: VolumeSummary = {
        name: payload.name.trim(),
        driver: "local",
        mountpoint: `/var/lib/docker/volumes/${payload.name.trim()}/_data`,
        created: formatCreatedDate(new Date().toISOString()),
        size: "0 B",
        inUse: false,
      };
      state.volumes.unshift(volume);
      return volume;
    },
    async removeVolume(name) {
      const volume = state.volumes.find((item) => item.name === name);

      if (!volume) {
        throw new BackendError(404, "not_found", "Volume not found");
      }

      if (volume.inUse) {
        throw new BackendError(409, "conflict", "Volume is in use");
      }

      state.volumes = state.volumes.filter((item) => item.name !== name);
    },
    async listNetworks() {
      return state.networks;
    },
    async createNetwork(payload) {
      ensureName(payload.name, "Network");
      const network: NetworkSummary = {
        id: randomUUID().slice(0, 8),
        name: payload.name.trim(),
        driver: payload.driver ?? "bridge",
        scope: "local",
        subnet: "",
        gateway: "",
        containers: 0,
      };
      state.networks.unshift(network);
      return network;
    },
    async execContainer(_id: string, _cols: number, _rows: number) {
      throw new Error("Exec not supported in mock adapter");
    },
    async removeNetwork(id) {
      const network = state.networks.find((item) => item.id === id);

      if (!network) {
        throw new BackendError(404, "not_found", "Network not found");
      }

      if (["bridge", "host", "none"].includes(network.name)) {
        throw new BackendError(409, "conflict", "Default networks cannot be removed");
      }

      state.networks = state.networks.filter((item) => item.id !== id);
    },
    // Worked out from the lists, so that deleting something shows here as it does on a real engine.
    async getDiskUsage() {
      const { volumeSizes, containerSizes } = mockDiskUsage;
      const sizeIn = (sizes: Record<string, number>, key: string) => (Object.hasOwn(sizes, key) ? sizes[key] : 0);
      const entry = (items: Array<{ size: number; unused: boolean }>) => ({
        count: items.length,
        sizeBytes: items.reduce((sum, item) => sum + item.size, 0),
        reclaimableBytes: items.reduce((sum, item) => sum + (item.unused ? item.size : 0), 0),
      });
      return {
        images: entry(state.images.map((image) => ({ size: image.sizeBytes ?? 0, unused: !image.inUse }))),
        volumes: entry(state.volumes.map((v) => ({ size: sizeIn(volumeSizes, v.name), unused: !v.inUse }))),
        containers: entry(
          state.containers.map((c) => ({ size: sizeIn(containerSizes, c.id), unused: c.status === "stopped" })),
        ),
        buildCache: entry(state.buildCache.map((size) => ({ size, unused: true }))),
        volumeSizes: Object.fromEntries(state.volumes.map(({ name }) => [name, sizeIn(volumeSizes, name)])),
        containerSizes: Object.fromEntries(state.containers.map(({ id }) => [id, sizeIn(containerSizes, id)])),
      };
    },
    async clearBuildCache() {
      const freedBytes = state.buildCache.reduce((sum, size) => sum + size, 0);
      state.buildCache = [];
      return { freedBytes };
    },
    // shortcut: the mock engine has no outside changes to report; its own lists refresh after each action anyway.
    async subscribeToChanges() {
      return () => {};
    },
  };
}

type ContainerStatsRow = {
  sampledAt: string;
  /** Null until a second sample exists: CPU % is a difference between two. */
  cpuPercent: number | null;
  memUsage: string | null;
  memPercent: number | null;
  netIO: string | null;
};

const CPU_SAMPLE_GAP_MS = 1_000;
/** A hung container must not block later sweeps. */
const STATS_CALL_TIMEOUT_MS = 10_000;

/** Runs `task` over every item, at most eight at once so the daemon is never flooded. */
async function forEachBounded<T>(items: T[], task: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: Math.min(8, items.length) }, async () => {
      for (const item of queue) await task(item);
    }),
  );
}

function toStatsRow(stats: DockerStatsSnapshot, previous?: Partial<DockerStatsSnapshot["precpu_stats"]>): ContainerStatsRow {
  let cpuPercent: number | null = null;
  const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - (previous?.cpu_usage?.total_usage ?? NaN);
  const systemDelta = stats.cpu_stats.system_cpu_usage - (previous?.system_cpu_usage || NaN);
  // A one-shot reply has no previous system total, and a restart between samples resets the counter: both mean unknown.
  if (systemDelta > 0 && cpuDelta >= 0) {
    const numCpus = stats.cpu_stats.online_cpus || stats.cpu_stats.cpu_usage.percpu_usage?.length || 1;
    cpuPercent = (cpuDelta / systemDelta) * numCpus * 100.0;
  }

  const usage = stats.memory_stats.usage || 0;
  const cache = stats.memory_stats.stats?.cache || stats.memory_stats.stats?.inactive_file || 0;
  const realUsage = Math.max(0, usage - cache);
  const limit = stats.memory_stats.limit || 0;
  const memUsage: string | null = limit ? `${formatBytes(realUsage)} / ${formatBytes(limit)}` : formatBytes(realUsage);

  let memPercent: number | null = null;
  if (limit > 0) {
    memPercent = (realUsage / limit) * 100.0;
  }

  let netIO: string | null = null;
  if (stats.networks) {
    let totalRx = 0;
    let totalTx = 0;
    for (const [, networkData] of Object.entries(stats.networks) as Array<[string, DockerNetworkStats]>) {
      totalRx += networkData.rx_bytes || 0;
      totalTx += networkData.tx_bytes || 0;
    }
    const rxMB = totalRx / (1024 * 1024);
    const txMB = totalTx / (1024 * 1024);
    netIO = `↓${rxMB.toFixed(2)} MB ,↑${txMB.toFixed(2)} MB`;
  }

  return { cpuPercent, memUsage, memPercent, netIO, sampledAt: new Date().toISOString() };
}

/**
 * Two quick samples per container, one second apart. The daemon's own two-sample call holds a slot for 1-2 s, so
 * eight at a time needed ~8 s for 30 containers; here only the requests take a slot, never the wait between them.
 */
async function getStatsMap(
  runningContainers: Array<{ Id: string }>,
  docker: Pick<Docker, "getContainer">,
  publish: (id: string, row: ContainerStatsRow, complete: boolean) => void,
) {
  const statsMap = new Map<string, ContainerStatsRow>();
  let active = 0;
  const waiting: Array<() => void> = [];

  async function sample(id: string) {
    if (active < 8) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      const abortSignal = AbortSignal.timeout(STATS_CALL_TIMEOUT_MS);
      // Aborting frees the socket, but dockerode can leave its promise pending, so the deadline is raced as well.
      const expired = new Promise<never>((_resolve, reject) => {
        abortSignal.addEventListener("abort", () => reject(abortSignal.reason), { once: true });
      });
      // A named object: dockerode honours abortSignal here, but its types leave it out of the literal.
      const options = { stream: false as const, "one-shot": true, abortSignal };
      return (await Promise.race([docker.getContainer(id).stats(options), expired])) as DockerStatsSnapshot;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  await Promise.all(
    runningContainers.map(async ({ Id: id }) => {
      try {
        const first = await sample(id);
        let row = toStatsRow(first, first.precpu_stats);
        // Engines before API 1.41 ignore one-shot and send both samples at once.
        if (row.cpuPercent === null) {
          publish(id, row, false);
          await new Promise<void>((resolve) => setTimeout(resolve, CPU_SAMPLE_GAP_MS));
          row = toStatsRow(await sample(id), first.cpu_stats);
        }
        statsMap.set(id, row);
        publish(id, row, true);
      } catch {
        // ignore errors for dead containers
      }
    }),
  );
  return statsMap;
}

function mapContainerSummary(details: {
  id: string;
  name: string;
  image: string;
  composeProject?: string | null;
  composeService?: string | null;
  state?: string;
  status?: string;
  ports?: Array<{ IP?: string; PublicPort?: number; PrivatePort?: number; Type?: string }>;
  createdAt?: string;
}): ContainerSummary {
  return {
    id: details.id,
    name: normalizeContainerName(details.name),
    image: details.image,
    composeProject: details.composeProject ?? null,
    composeService: details.composeService ?? null,
    status: getContainerStatus(details.state, details.status),
    state: details.status ?? details.state ?? "Unknown",
    ports: formatPorts(details.ports),
    created: details.createdAt ?? new Date().toISOString(),
    cpuPercent: null,
    memUsage: null,
    memPercent: null,
    netIO: null,
    memLimit: null,
    blockIO: null,
  };
}

/**
 * Endpoint settings for a recreated container, derived from the inspected one.
 *
 * Runtime-assigned identity (endpoint/network ids, the leased addresses, the
 * MAC) belongs to the container being replaced and must not be re-declared, or
 * the engine rejects the create. Everything the user actually configured
 * (static IPAM, links, aliases, driver options) is carried over.
 */
export function buildEndpointsConfig(details: Docker.ContainerInspectInfo): Docker.EndpointsConfig {
  const shortId = details.Id.slice(0, 12);
  const endpoints: Docker.EndpointsConfig = {};

  for (const [networkName, network] of Object.entries(details.NetworkSettings?.Networks ?? {})) {
    const {
      NetworkID,
      EndpointID,
      Gateway,
      IPAddress,
      IPPrefixLen,
      IPv6Gateway,
      GlobalIPv6Address,
      GlobalIPv6PrefixLen,
      MacAddress,
      Aliases,
      ...configured
    } = network;

    // Docker adds the container's own short id as an alias; re-using it would
    // point the new container's DNS name at an id that is about to disappear.
    const aliases = Array.isArray(Aliases)
      ? Aliases.filter((alias): alias is string => typeof alias === "string" && alias !== shortId)
      : [];

    endpoints[networkName] = aliases.length > 0 ? { ...configured, Aliases: aliases } : { ...configured };
  }

  return endpoints;
}

/**
 * Container `Config` fields the Docker API really returns but
 * `@types/dockerode` does not declare. They are read with `in`-narrowing rather
 * than cast, so a malformed engine response degrades to "absent" instead of
 * lying about its type.
 *
 * These matter on a recreate: a container with a custom `StopSignal` that lost
 * it would be killed with the default signal on its next stop — a silent
 * behaviour change a rebuild must never introduce.
 */
export function readUndeclaredContainerConfig(config: object): {
  StopSignal?: string;
  StopTimeout?: number;
  Shell?: string[];
  OnBuild?: string[];
  MacAddress?: string;
} {
  const toStringArray = (value: unknown) =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

  const preserved: {
    StopSignal?: string;
    StopTimeout?: number;
    Shell?: string[];
    OnBuild?: string[];
    MacAddress?: string;
  } = {};

  if ("StopSignal" in config && typeof config.StopSignal === "string" && config.StopSignal) {
    preserved.StopSignal = config.StopSignal;
  }

  if ("StopTimeout" in config && typeof config.StopTimeout === "number" && Number.isFinite(config.StopTimeout)) {
    preserved.StopTimeout = config.StopTimeout;
  }

  if ("MacAddress" in config && typeof config.MacAddress === "string" && config.MacAddress) {
    preserved.MacAddress = config.MacAddress;
  }

  if ("Shell" in config) {
    const shell = toStringArray(config.Shell);

    if (shell.length > 0) {
      preserved.Shell = shell;
    }
  }

  if ("OnBuild" in config) {
    const onBuild = toStringArray(config.OnBuild);

    if (onBuild.length > 0) {
      preserved.OnBuild = onBuild;
    }
  }

  return preserved;
}

/**
 * Create options for the replacement container, taken faithfully from the
 * inspected original: its name, image, command/entrypoint, env, labels,
 * exposed ports, stdio flags, healthcheck, stop signal/timeout, the whole
 * `HostConfig` (port bindings, restart policy, binds/mounts, resource limits)
 * and its network attachments.
 *
 * Only the first endpoint can be declared at create time — Docker rejects a
 * create that names more than one — so the caller attaches the rest afterwards.
 */
export function buildRecreateOptions(
  details: Docker.ContainerInspectInfo,
  name: string,
): Docker.ContainerCreateOptions {
  const config = details.Config;
  const shortId = details.Id.slice(0, 12);
  const [firstEndpoint] = Object.entries(buildEndpointsConfig(details));

  return {
    name,
    // An unset hostname defaults to the container's own short id; carrying the
    // old id over would pin the replacement to a dead identity.
    Hostname: config.Hostname === shortId ? undefined : config.Hostname,
    Domainname: config.Domainname,
    User: config.User,
    AttachStdin: config.AttachStdin,
    AttachStdout: config.AttachStdout,
    AttachStderr: config.AttachStderr,
    Tty: config.Tty,
    OpenStdin: config.OpenStdin,
    StdinOnce: config.StdinOnce,
    Env: config.Env,
    Cmd: config.Cmd,
    Entrypoint: config.Entrypoint,
    Image: config.Image,
    Labels: config.Labels,
    Volumes: config.Volumes,
    WorkingDir: config.WorkingDir,
    ExposedPorts: config.ExposedPorts,
    Healthcheck: config.Healthcheck,
    // StopSignal/StopTimeout/Shell/OnBuild/MacAddress — real settings that the
    // dockerode types omit, so they have to be picked up separately.
    ...readUndeclaredContainerConfig(config),
    HostConfig: details.HostConfig,
    NetworkingConfig: firstEndpoint ? { EndpointsConfig: { [firstEndpoint[0]]: firstEndpoint[1] } } : undefined,
  };
}

/**
 * Groups a stack's containers into waves that may stop together: a service stops only after everything that
 * depends on it has. Null without usable dependency labels (Compose v1, a cycle).
 */
export function planComposeStop<T extends { Labels?: Record<string, string> }>(containers: T[]): T[][] | null {
  const isLabelled = ({ Labels }: T) =>
    Labels?.["com.docker.compose.depends_on"] !== undefined && Labels["com.docker.compose.service"];
  if (!containers.every(isLabelled)) return null;

  const waves: T[][] = [];
  let remaining = containers;
  while (remaining.length > 0) {
    // Entries look like "db:service_healthy:false"; older Compose versions leave out the last field.
    const needed = new Set(
      remaining.flatMap((container) =>
        (container.Labels?.["com.docker.compose.depends_on"] ?? "").split(",").map((entry) => entry.split(":")[0].trim()),
      ),
    );
    const isNeeded = (container: T) => needed.has(container.Labels?.["com.docker.compose.service"] ?? "");
    const wave = remaining.filter((container) => !isNeeded(container));
    if (wave.length === 0) return null;
    waves.push(wave);
    remaining = remaining.filter(isNeeded);
  }
  return waves;
}

const READY_TIMEOUT_MS = 120_000;
const READY_POLL_MS = 500;

type ComposeCondition = "service_started" | "service_healthy" | "service_completed_successfully" | (string & {});

/** What a container waits for before it starts, from its Compose labels. */
function composeDependencies(container: Docker.ContainerInfo): Array<{ service: string; condition: ComposeCondition }> {
  return (container.Labels["com.docker.compose.depends_on"] ?? "").split(",").flatMap((entry) => {
    const [service, condition = "service_started"] = entry.trim().split(":");
    return service ? [{ service, condition }] : [];
  });
}

/** Waits until a started container is healthy, or has finished without an error; fails once that cannot happen. */
async function waitUntilReady(docker: Docker, id: string, service: string, condition: ComposeCondition) {
  if (condition !== "service_healthy" && condition !== "service_completed_successfully") return;
  const failed = (reason: string) =>
    new BackendError(409, "dependency_failed", `${service} ${reason}, so what depends on it was not started.`);

  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    const { State: state } = await docker.getContainer(id).inspect({ abortSignal: AbortSignal.timeout(10_000) });
    if (condition === "service_healthy") {
      if (!state.Running) throw failed("stopped");
      // No health check to wait for: running is all there is to know.
      if (!state.Health || state.Health.Status === "healthy") return;
      if (state.Health.Status === "unhealthy") throw failed("is unhealthy");
    } else if (state.Status === "exited") {
      if (state.ExitCode === 0) return;
      throw failed(`failed with exit code ${state.ExitCode}`);
    }
    if (Date.now() >= deadline) throw failed("was not ready within two minutes");
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
}

export async function createDockerBackend(
  dockerOptions: DockerConnectionOptions,
  endpoint: string,
  selectedEngineId?: string,
): Promise<DockerBackend> {
  if (dockerOptions.socketPath) {
    await ensureSocketAccessible(dockerOptions.socketPath);
  }

  const docker = createDockerClient(dockerOptions);

  /** Every container, to work out what is in use; null when it cannot be read, so the list itself still loads. */
  function listContainersForUsage(resource: string) {
    return docker.listContainers({ all: true }).catch((error: unknown) => {
      console.error(`Unable to list containers for ${resource} usage; reporting usage as unknown:`, error);
      return null;
    });
  }

  const listImages = async () => {
    try {
      const [images, containers] = await Promise.all([docker.listImages(), listContainersForUsage("image")]);
      const used = containers && new Set(containers.map((container) => container.ImageID));
      return images.map((image) => {
        const [reference] = image.RepoTags ?? [];
        // An image pulled by digest has no tag, but its repository is known.
        const { repository, tag } = reference
          ? parseImageReference(reference)
          : { repository: image.RepoDigests?.[0]?.split("@")[0] ?? "<none>", tag: "<none>" };
        return {
          id: image.Id,
          repository,
          tags: image.RepoTags ?? [],
          tag,
          size: formatDiskBytes(image.Size),
          created: formatCreatedDate(formatUnixDate(image.Created)),
          sizeBytes: image.Size,
          inUse: used && used.has(image.Id),
        };
      });
    } catch (error) {
      throw createBackendError(error);
    }
  };

  async function getContainerSummaryById(id: string) {
    const container = docker.getContainer(id);
    const details = await container.inspect();

    return mapContainerSummary({
      id: details.Id.slice(0, 12),
      name: details.Name,
      image: details.Config.Image,
      composeProject: details.Config.Labels?.["com.docker.compose.project"] ?? null,
      composeService: details.Config.Labels?.["com.docker.compose.service"] ?? null,
      state: details.State.Status,
      status: details.State.Status === "running" ? `Up since ${details.State.StartedAt}` : details.State.Status,
      ports: Object.entries(details.NetworkSettings.Ports ?? {}).flatMap(([containerPort, bindings]) => {
        if (!bindings) {
          const [privatePort, protocol] = containerPort.split("/");
          return [{ PrivatePort: Number(privatePort), Type: protocol }];
        }

        return bindings.map((binding) => ({
          IP: binding.HostIp,
          PublicPort: Number(binding.HostPort),
          PrivatePort: Number(containerPort.split("/")[0]),
          Type: containerPort.split("/")[1],
        }));
      }),
      createdAt: details.Created,
    });
  }

  /**
   * Label-only lookup — the only one `remove` may use (irreversible: force
   * removal must never be triggered by the name heuristic, see H3 in
   * CODE-AUDIT.md).
   */
  async function listLabeledProjectContainers(project: string) {
    const containers = await docker.listContainers({ all: true });
    return containers.filter((container) => (container.Labels?.["com.docker.compose.project"] ?? null) === project);
  }

  // Collect metrics independently of inventory. Each engine shares one bounded refresh.
  const STATS_CACHE_TTL_MS = 8_000;
  let cachedStats = new Map<string, ContainerStatsRow>();
  let cachedStatsAt = 0;
  let inFlightStats: Promise<Map<string, ContainerStatsRow>> | null = null;

  let sampleEpoch = 0;
  function forgetSample(id: string) {
    sampleEpoch++;
    for (const key of cachedStats.keys()) if (key.startsWith(id)) cachedStats.delete(key);
    cachedStatsAt = 0;
  }

  function refreshStatsMap(runningContainers: Array<{ Id: string }>) {
    const epoch = sampleEpoch;
    inFlightStats ??= getStatsMap(runningContainers, docker, (id, row, complete) => {
      // A row still waiting for its second sample never blanks a known CPU figure; a complete one may, after a restart.
      if (epoch === sampleEpoch && (complete || cachedStats.get(id)?.cpuPercent == null)) {
        cachedStats.set(id, row);
      }
    })
      .then((stats) => {
        if (epoch !== sampleEpoch) return cachedStats;
        // getStatsMap drops a container whose sample failed; keep its previous sample instead of blanking it.
        for (const { Id } of runningContainers) {
          const previous = cachedStats.get(Id);
          if (previous && !stats.has(Id)) stats.set(Id, previous);
        }
        cachedStats = stats;
        cachedStatsAt = Date.now();
        return stats;
      })
      .finally(() => {
        inFlightStats = null;
      });
    return inFlightStats;
  }

  async function getCachedStatsMap(runningContainers: Array<{ Id: string }>) {
    if (cachedStatsAt === 0) {
      // A cold page can use already resolved samples, but never wait a full CPU interval.
      await Promise.race([refreshStatsMap(runningContainers), new Promise<void>((resolve) => setTimeout(resolve, 35))]);
      return cachedStats;
    }
    // A container that started since the last fan-out, or whose second sample failed, gets an early refresh.
    // shortcut: one that starts while a fan-out is in flight waits one more poll (~10 s) for numbers, and one
    // whose stats call keeps failing re-triggers a background fan-out each poll; refresh-on-completion would fix
    // the first but loop on the second.
    const missing = runningContainers.some((container) => cachedStats.get(container.Id)?.cpuPercent == null);
    if ((missing || Date.now() - cachedStatsAt >= STATS_CACHE_TTL_MS) && !inFlightStats) {
      refreshStatsMap(runningContainers).catch((error: unknown) => {
        console.error("Background container stats refresh failed; keeping previous values:", error);
      });
    }
    return cachedStats;
  }

  /**
   * Same idea per container, for the detail and Stats-tab endpoints: the last
   * snapshot is served at once with the time it was really sampled, and
   * refreshed in the background once it is older than the TTL. Callers inspect
   * first, so entries are keyed by the immutable container id plus its start
   * time: a restart or a recreate under the same name never reuses old numbers,
   * and a stopped or removed container never reaches the cache at all.
   */
  type StatsSnapshotEntry = { stats: DockerStatsSnapshot; sampledAt: number };
  const MAX_STATS_SNAPSHOTS = 200;
  const statsSnapshots = new Map<string, StatsSnapshotEntry>();
  const inFlightSnapshots = new Map<string, Promise<StatsSnapshotEntry>>();

  function refreshStatsSnapshot(containerId: string, key: string) {
    let inFlight = inFlightSnapshots.get(key);
    if (!inFlight) {
      inFlight = docker
        .getContainer(containerId)
        .stats({ stream: false })
        .then((raw) => {
          const entry: StatsSnapshotEntry = { stats: raw as DockerStatsSnapshot, sampledAt: Date.now() };
          // Re-insert so Map order is least-recently-refreshed first, then cap it.
          statsSnapshots.delete(key);
          statsSnapshots.set(key, entry);
          for (const oldest of statsSnapshots.keys()) {
            if (statsSnapshots.size <= MAX_STATS_SNAPSHOTS) break;
            statsSnapshots.delete(oldest);
          }
          return entry;
        })
        .finally(() => {
          inFlightSnapshots.delete(key);
        });
      inFlightSnapshots.set(key, inFlight);
    }
    return inFlight;
  }

  const statsSnapshotKey = (details: DockerInspectInfo) => `${details.Id}@${details.State?.StartedAt ?? ""}`;

  /** Stats for an inspected container; only a running one is served from the cache. */
  async function getStatsSnapshot(details: DockerInspectInfo): Promise<StatsSnapshotEntry> {
    if (details.State?.Status !== "running") {
      // A stopped container's stats call is instant, and a cached running sample would be wrong.
      const stats = (await docker.getContainer(details.Id).stats({ stream: false })) as DockerStatsSnapshot;
      return { stats, sampledAt: Date.now() };
    }

    const key = statsSnapshotKey(details);
    const entry = statsSnapshots.get(key);
    if (!entry) {
      return await refreshStatsSnapshot(details.Id, key);
    }
    if (Date.now() - entry.sampledAt >= STATS_CACHE_TTL_MS && !inFlightSnapshots.has(key)) {
      // Existence and running state were just checked by inspect, so a failed refresh keeps the last sample.
      refreshStatsSnapshot(details.Id, key).catch((error: unknown) => {
        console.error(`Background stats refresh for ${details.Id} failed; keeping the previous sample:`, error);
      });
    }
    return entry;
  }

  async function pullImageReference(reference: string, onProgress?: (message: string) => void) {
    const stream = await docker.pull(reference);
    await new Promise<void>((resolve, reject) => {
      docker.modem.followProgress(
        stream,
        (error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        },
        (event: { status?: string; progressDetail?: { current?: number; total?: number } }) => {
          if (!event.status || !onProgress) return;
          const { current, total } = event.progressDetail ?? {};
          onProgress(
            event.status + (total && current != null ? " · layer " + Math.round((current / total) * 100) + "%" : ""),
          );
        },
      );
    });
  }

  /**
   * Undo a failed rebuild: drop the half-built replacement, put the original
   * back under its own name and restart it if it had been running. Returns the
   * first restore failure (if any) so the caller can report it alongside the
   * error that triggered the rollback instead of swallowing either.
   */
  async function restoreOriginalContainer(restore: {
    original: Docker.Container;
    replacement: Docker.Container | null;
    renamed: boolean;
    name: string;
    wasRunning: boolean;
  }): Promise<unknown> {
    let failure: unknown = null;

    const attempt = async (step: () => Promise<unknown>) => {
      try {
        await step();
      } catch (error) {
        if (isAlreadyInDesiredStateError(error)) {
          return;
        }

        failure ??= error;
      }
    };

    if (restore.replacement) {
      const replacement = restore.replacement;
      await attempt(() => replacement.remove({ force: true }));
    }

    if (restore.renamed) {
      await attempt(() => restore.original.rename({ name: restore.name }));
    }

    if (restore.wasRunning) {
      await attempt(() => restore.original.start());
    }

    return failure;
  }

  async function applyComposeProjectAction(project: string, action: "start" | "stop" | "remove", ids?: string[]) {
    const projectContainers = await listLabeledProjectContainers(project);
    checkMembership(
      projectContainers.map((c) => c.Id.slice(0, 12)),
      ids,
    );

    if (projectContainers.length === 0) {
      throw new BackendError(404, "not_found", `Compose project '${project}' was not found`);
    }

    const act = async (id: string) => {
      const container = docker.getContainer(id);

      try {
        if (action === "start") {
          await container.start();
          forgetSample(container.id);
          return;
        }

        if (action === "stop") {
          await container.stop();
          forgetSample(container.id);
          return;
        }

        await container.remove({ force: true });
      } catch (error) {
        if ((action === "start" || action === "stop") && isAlreadyInDesiredStateError(error)) {
          return;
        }

        throw error;
      }
    };

    const stopWaves = planComposeStop(projectContainers);
    const failures: unknown[] = [];
    const note = (error: unknown) => void failures.push(error);

    if (action === "start" && stopWaves) {
      // Backwards, so everything comes after what it depends on. Each container waits only for its own dependencies:
      // a broken database holds back the services that need it, not the rest of the stack.
      const started = new Map<string, Promise<unknown>>();
      // Asked once per container and condition, however many others wait for it.
      const readiness = new Map<string, Promise<void>>();
      const ready = (id: string, service: string, condition: ComposeCondition) => {
        const key = id + condition;
        const known = readiness.get(key) ?? waitUntilReady(docker, id, service, condition);
        readiness.set(key, known);
        return known;
      };
      const start = async (container: Docker.ContainerInfo) => {
        await Promise.all(
          composeDependencies(container).map(async ({ service, condition }) => {
            await started.get(service);
            const members = projectContainers.filter((c) => c.Labels["com.docker.compose.service"] === service);
            await Promise.all(members.map((member) => ready(member.Id, service, condition)));
          }),
        );
        await act(container.Id);
      };
      await forEachBounded(stopWaves.toReversed().flat(), (container) => {
        const service = container.Labels["com.docker.compose.service"];
        const starting = start(container);
        started.set(service, Promise.all([started.get(service), starting]));
        // Dependents see the same failure through `started`; only a failure nobody waits for would go unhandled.
        started.get(service)?.catch(() => {});
        return starting.catch(note);
      });
      if (failures.length > 0) throw failures[0];
      return;
    }

    // Each stop can take its full grace period, so independent services share the wait.
    for (const wave of stopWaves ?? projectContainers.map((container) => [container])) {
      await forEachBounded(wave, (c) => act(c.Id).catch(note));
      if (failures.length > 0) throw failures[0];
    }
  }

  return {
    async getEngineInfo() {
      try {
        const [version, info] = await Promise.all([docker.version(), docker.info()]);

        return {
          connected: true,
          dockerVersion: version.Version ?? "unknown",
          apiVersion: version.ApiVersion ?? "unknown",
          os: info.OperatingSystem ?? info.OSType ?? "unknown",
          arch: info.Architecture ?? "unknown",
          kernelVersion: version.KernelVersion ?? "unknown",
          totalMemory: formatBytes(info.MemTotal) ?? "unknown",
          cpus: info.NCPU ?? 0,
          storageDriver: info.Driver ?? "unknown",
          rootDir: info.DockerRootDir ?? "unknown",
          serverTime: new Date().toISOString(),
          endpoint,
          selectedEngineId,
        };
      } catch (error) {
        return {
          connected: false,
          dockerVersion: "unknown",
          apiVersion: "unknown",
          os: "Linux",
          arch: "unknown",
          kernelVersion: "unknown",
          totalMemory: "unknown",
          cpus: 0,
          storageDriver: "unknown",
          rootDir: "unknown",
          serverTime: new Date().toISOString(),
          endpoint,
          selectedEngineId,
          errorMessage: error instanceof Error ? error.message : "Unable to reach Docker Engine",
        };
      }
    },
    async listContainers() {
      try {
        const containers = await docker.listContainers({ all: true });
        const runningContainers = containers.filter((c) => c.State === "running");
        const statsMap = await getCachedStatsMap(runningContainers);

        return containers.map((container) => {
          // A cached entry can outlive the container's running state; never
          // report stale CPU/memory numbers against a stopped container.
          const stats = container.State === "running" ? statsMap.get(container.Id) : undefined;
          const summary = mapContainerSummary({
            id: container.Id.slice(0, 12),
            name: container.Names?.[0] ?? container.Id.slice(0, 12),
            image: container.Image,
            composeProject: container.Labels?.["com.docker.compose.project"] ?? null,
            composeService: container.Labels?.["com.docker.compose.service"] ?? null,
            state: container.State,
            status: container.Status,
            ports: container.Ports,
            createdAt: formatUnixDate(container.Created),
          });
          if (stats) {
            summary.sampledAt = stats.sampledAt;
            summary.cpuPercent = formatPercentage(stats.cpuPercent);
            summary.memUsage = stats.memUsage;
            summary.memPercent = formatPercentage(stats.memPercent);
            summary.netIO = stats.netIO;
          }
          return summary;
        });
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async getContainerDetails(id) {
      try {
        const container = docker.getContainer(id);
        const details = (await container.inspect()) as DockerInspectInfo;
        const key = statsSnapshotKey(details);
        if (details.State?.Status === "running" && !statsSnapshots.has(key)) {
          // The full sample makes the daemon wait ~1-2 s for CPU %; answer now from one sample (CPU unknown) and let
          // the full one land in the cache for the next call. Concurrent /stats calls share that same refresh.
          // Only the call that starts the sample logs its failure; a joining call would log it twice.
          const startsSample = !inFlightSnapshots.has(key);
          const full = refreshStatsSnapshot(details.Id, key);
          if (startsSample) {
            full.catch((error: unknown) => {
              console.error(`Background stats refresh for ${details.Id} failed:`, error);
            });
          }
          try {
            const oneSample = (await docker
              .getContainer(details.Id)
              .stats({ stream: false, "one-shot": true })) as DockerStatsSnapshot;
            return buildContainerDetailsFromInspect(details, oneSample, false);
          } catch (oneShotError) {
            // The full sample may still succeed: wait for it rather than fail the page; if it fails too, report the first error.
            const fallback = await full.catch(() => {
              throw oneShotError;
            });
            return buildContainerDetailsFromInspect(details, fallback.stats);
          }
        }
        if (details.State?.Status !== "running" && details.State?.Status !== "paused") {
          return buildContainerDetailsFromInspect(details);
        }
        const { stats } = await getStatsSnapshot(details);
        return buildContainerDetailsFromInspect(details, stats);
      } catch (error) {
        throw createContainerNotFoundError(error);
      }
    },
    async getContainerInspect(id) {
      try {
        const container = docker.getContainer(id);
        const details = (await container.inspect()) as DockerInspectInfo;
        return { raw: structuredClone(details) as Record<string, unknown> };
      } catch (error) {
        throw createContainerNotFoundError(error);
      }
    },
    async getContainerStats(id) {
      try {
        // Inspect first (milliseconds): it resolves names to the immutable id and
        // reports whether the container still runs, so no stale sample is served.
        const details = (await docker.getContainer(id).inspect()) as DockerInspectInfo;
        const { stats, sampledAt } = await getStatsSnapshot(details);
        const summary = summarizeStats(stats);
        return [
          {
            sampledAt: new Date(sampledAt).toISOString(),
            cpuPercent: summary.cpuPercent,
            memoryUsageBytes: summary.memoryUsageBytes,
            memoryLimitBytes: summary.memoryLimitBytes,
            netIO: summary.netIO,
            blockIO: summary.blockIO,
            startedAt: details.State?.StartedAt,
          },
        ];
      } catch (error) {
        throw createContainerNotFoundError(error);
      }
    },
    async runContainer(payload) {
      if (!payload.image.trim()) {
        throw new BackendError(400, "invalid_request", "Image name is required");
      }

      try {
        const exposedPorts = payload.ports.reduce<Record<string, object>>((ports, port) => {
          if (port.container) {
            ports[`${port.container}/${port.protocol ?? "tcp"}`] = {};
          }

          return ports;
        }, {});

        const portBindings = payload.ports.reduce<Record<string, Array<{ HostIp: string; HostPort: string }>>>(
          (bindings, port) => {
            if (port.host && port.container) {
              bindings[`${port.container}/${port.protocol ?? "tcp"}`] = [{ HostIp: "0.0.0.0", HostPort: port.host }];
            }

            return bindings;
          },
          {},
        );

        const container = await docker.createContainer({
          Image: payload.image.trim(),
          name: payload.name?.trim() || undefined,
          Env: payload.envVars.filter((env) => env.key.trim()).map((env) => `${env.key}=${env.value}`),
          ExposedPorts: Object.keys(exposedPorts).length > 0 ? exposedPorts : undefined,
          HostConfig: {
            Binds: payload.volumes
              .filter((volume) => volume.source && volume.target)
              .map((volume) => `${volume.source}:${volume.target}${volume.readOnly ? ":ro" : ""}`),
            PortBindings: Object.keys(portBindings).length > 0 ? portBindings : undefined,
          },
        });

        await container.start();
        forgetSample(container.id);
        return await getContainerSummaryById(container.id);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async startContainer(id) {
      try {
        const container = docker.getContainer(id);
        await container.start();
        forgetSample(container.id);
        return await getContainerSummaryById(id);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async stopContainer(id) {
      try {
        const container = docker.getContainer(id);
        await container.stop();
        forgetSample(container.id);
        return await getContainerSummaryById(id);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async restartContainer(id) {
      try {
        const container = docker.getContainer(id);
        await container.restart();
        forgetSample(container.id);
        return await getContainerSummaryById(id);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    /**
     * Recreate the container from a freshly pulled image.
     *
     * The order is load-bearing and destructive: inspect → pull → stop →
     * *rename* the original (never remove it) → create the replacement → start
     * it → and only once it is proven startable, remove the renamed original.
     * Any failure before that last step rolls the original back to its own name
     * and running state.
     */
    async rebuildContainer(id) {
      const original = docker.getContainer(id);
      let details: Docker.ContainerInspectInfo;

      try {
        details = await original.inspect();
      } catch (error) {
        throw createContainerNotFoundError(error);
      }

      const name = normalizeContainerName(details.Name);
      const wasRunning = details.State?.Running === true;
      const supersededName = `${name}-docklite-superseded-${Date.now()}`;

      try {
        await pullImageReference(details.Config.Image);
      } catch (error) {
        // A locally built image has nothing to pull from, and failing the whole
        // rebuild for that would be worse than recreating from the image the
        // engine already holds. Registry images still get refreshed.
        console.warn(
          `Rebuild of '${name}': could not pull '${details.Config.Image}', recreating from the local image instead (${getErrorMessage(error)})`,
        );
      }

      let renamed = false;
      let replacement: Docker.Container | null = null;

      try {
        if (wasRunning) {
          await original.stop();
        }

        await original.rename({ name: supersededName });
        renamed = true;

        replacement = await docker.createContainer(buildRecreateOptions(details, name));

        // Only one endpoint may be declared at create time; attach the rest
        // before the container starts so it comes up on every network it had.
        const [, ...remainingEndpoints] = Object.entries(buildEndpointsConfig(details));
        for (const [networkName, endpointConfig] of remainingEndpoints) {
          await docker.getNetwork(networkName).connect({ Container: replacement.id, EndpointConfig: endpointConfig });
        }

        if (wasRunning) {
          await replacement.start();
        }
      } catch (error) {
        const restoreFailure = await restoreOriginalContainer({ original, replacement, renamed, name, wasRunning });

        if (restoreFailure) {
          throw new BackendError(
            500,
            "rebuild_failed",
            `Rebuild of '${name}' failed (${getErrorMessage(error)}) and the original container could not be fully restored: ${getErrorMessage(restoreFailure)}`,
          );
        }

        throw createBackendError(error);
      }

      try {
        await original.remove({ force: true });
      } catch (error) {
        // The replacement is up and serving; a leftover superseded container is
        // a cleanup problem, not a reason to fail the request.
        console.warn(
          `Rebuild of '${name}': replacement is running but '${supersededName}' could not be removed (${getErrorMessage(error)})`,
        );
      }

      return await getContainerSummaryById(replacement.id);
    },
    async removeContainer(id) {
      try {
        const container = docker.getContainer(id);
        await container.remove({ force: true });
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async startComposeProject(project, ids) {
      try {
        await applyComposeProjectAction(project, "start", ids);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async stopComposeProject(project, ids) {
      try {
        await applyComposeProjectAction(project, "stop", ids);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async removeComposeProject(project, ids) {
      try {
        await applyComposeProjectAction(project, "remove", ids);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async readPolicy(id) {
      try {
        const info = await docker.getContainer(id).inspect();
        const policy = info.HostConfig.RestartPolicy;
        const name = policy?.Name || "no";
        if (name !== "no" && name !== "always" && name !== "unless-stopped" && name !== "on-failure") {
          throw new BackendError(409, "unsupported_policy", "This container has an unsupported restart policy.");
        }
        return {
          id: info.Id,
          policy: { name, retries: policy?.MaximumRetryCount ?? 0 },
          autoRemove: !!info.HostConfig.AutoRemove,
          running: info.State.Running,
        };
      } catch (error) {
        throw createContainerNotFoundError(error);
      }
    },
    async updatePolicy(id, policy) {
      try {
        await docker
          .getContainer(id)
          .update({ RestartPolicy: { Name: policy.name, MaximumRetryCount: policy.retries } });
      } catch (error) {
        throw createContainerNotFoundError(error);
      }
    },
    async subscribeToContainerLogs(id, onChunk, live) {
      try {
        const container = docker.getContainer(id);
        const info = await container.inspect();
        const stream = await container.logs({
          follow: true,
          stdout: true,
          stderr: true,
          timestamps: true,
          tail: live ? 0 : 500,
        });

        const maxPendingLineLength = 64 * 1024;

        // One per stream: stdout and stderr interleave, and a character or a line can be split between chunks.
        const createLineReader = () => {
          const decoder = new StringDecoder("utf8");
          let buffer = "";
          let discardingLine = false;

          const read = (text: string) => {
            if (discardingLine) {
              const newline = text.indexOf("\n");
              if (newline === -1) return;
              text = text.slice(newline + 1);
              discardingLine = false;
            }
            buffer += text;
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            if (buffer.length > maxPendingLineLength) {
              lines.push(`${buffer.slice(0, maxPendingLineLength)} [truncated]`);
              buffer = "";
              discardingLine = true;
            }

            const parsedLines = lines.filter(Boolean).map((raw) => {
              const line = raw.length > maxPendingLineLength ? `${raw.slice(0, maxPendingLineLength)} [truncated]` : raw;
              const firstSpace = line.indexOf(" ");
              const rawMsg = (firstSpace === -1 ? line : line.slice(firstSpace + 1)).replace(/\r$/, "");
              return {
                time: firstSpace === -1 ? new Date().toISOString() : line.slice(0, firstSpace),
                msg: rawMsg.replace(ANSI_ESCAPE_SEQUENCE, ""),
              };
            });

            if (parsedLines.length > 0) {
              onChunk({ containerId: id, lines: parsedLines });
            }
          };

          return {
            write: (chunk: Buffer) => read(decoder.write(chunk)),
            /** Output that ends without a newline is still a line. */
            end: () => read(decoder.end() + (buffer ? "\n" : "")),
          };
        };
        const readers = [createLineReader(), createLineReader()];

        if (info.Config.Tty) {
          (stream as NodeJS.ReadableStream).on("data", readers[0].write);
        } else {
          const [stdout, stderr] = readers.map(
            (reader) =>
              new Writable({
                write(chunk: Buffer, _encoding: string, callback: () => void) {
                  reader.write(chunk);
                  callback();
                },
              }),
          );
          docker.modem.demuxStream(stream, stdout, stderr);
        }
        stream.once("end", () => readers.forEach((reader) => reader.end()));

        if (live) {
          stream.once("end", live.onEnd);
          stream.once("close", live.onEnd);
        }
        (stream as NodeJS.ReadableStream).on("error", (error: unknown) => {
          if (live) return live.onEnd();
          onChunk({
            containerId: id,
            lines: [{ time: new Date().toISOString(), msg: `[ERROR] ${getErrorMessage(error)}` }],
          });
        });

        return async () => {
          const destroyableStream = stream as DestroyableStream;
          if (typeof destroyableStream.destroy === "function") {
            destroyableStream.destroy();
          }
        };
      } catch (error) {
        if (live) throw createContainerNotFoundError(error);
        onChunk({
          containerId: id,
          lines: [{ time: new Date().toISOString(), msg: `[ERROR] ${getErrorMessage(error)}` }],
        });
        return async () => {};
      }
    },
    async listImages() {
      return listImages();
    },
    async pullImage(payload, onProgress) {
      if (!payload.image.trim()) {
        throw new BackendError(400, "invalid_request", "Image name is required");
      }

      const reference = payload.image.trim();

      try {
        await pullImageReference(reference, onProgress);

        // Resolve the image the engine just stored by the very reference we
        // pulled, rather than scanning `listImages()` for a repository/tag
        // pair. A digest pull produces no matching RepoTag at all, so the scan
        // reported a 500 for a pull that had in fact succeeded (M5).
        const inspected = await docker.getImage(reference).inspect();
        const { repository, tag } = parseImageReference(inspected.RepoTags?.[0] ?? reference);

        return {
          id: inspected.Id,
          repository,
          tag,
          size: formatDiskBytes(inspected.Size),
          created: formatCreatedDate(inspected.Created),
        };
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async removeImage(id, tag, expectedTags) {
      try {
        const image = docker.getImage(id);
        if (tag || expectedTags) {
          const info = await image.inspect();
          const tags = info.RepoTags ?? [];
          if (expectedTags && (tags.length !== expectedTags.length || tags.some((v) => !expectedTags.includes(v)))) {
            throw new BackendError(409, "tags_changed", "Image references changed. Refresh the image list.");
          }
          if (tag) {
            if (!tags.includes(tag) || tags.length < 2)
              throw new BackendError(409, "tags_changed", "A remaining tag is required.");
            await docker.getImage(tag).remove({ force: false });
            return;
          }
        }
        await image.remove({ force: true });
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async listVolumes() {
      try {
        const response = await docker.listVolumes();
        // /volumes often omits UsageData. Include stopped containers when resolving references.
        const needsUsage = response.Volumes?.some((v) => v.UsageData?.RefCount == null || v.UsageData.RefCount < 0);
        const users = needsUsage ? await listContainersForUsage("volume") : null;
        const attached = users && new Set(users.flatMap((row) => row.Mounts?.map((m) => m.Name) ?? []));
        return (response.Volumes ?? []).map((volume) => ({
          name: volume.Name,
          driver: volume.Driver,
          mountpoint: volume.Mountpoint,
          created: formatCreatedDate(readVolumeCreatedAt(volume)),
          // Docker sends -1 for a size it did not work out.
          size: volume.UsageData && volume.UsageData.Size >= 0 ? formatDiskBytes(volume.UsageData.Size) : "Unknown",
          inUse: attached
            ? attached.has(volume.Name)
            : volume.UsageData?.RefCount == null || volume.UsageData.RefCount < 0
              ? null
              : volume.UsageData.RefCount > 0,
        }));
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async createVolume(payload) {
      ensureName(payload.name, "Volume");

      try {
        const volume = await docker.createVolume({ Name: payload.name.trim(), Driver: "local" });
        const details = await volume.inspect();

        return {
          name: details.Name,
          driver: details.Driver,
          mountpoint: details.Mountpoint,
          created: formatCreatedDate(readVolumeCreatedAt(details)),
          size: formatDiskBytes(details.UsageData?.Size),
          inUse: (details.UsageData?.RefCount ?? 0) > 0,
        };
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async removeVolume(name) {
      try {
        const volume = docker.getVolume(name);
        await volume.remove();
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async listNetworks() {
      try {
        // /networks leaves out who is attached, so count it from the containers; stopped ones keep their networks.
        const [networks, containers] = await Promise.all([
          docker.listNetworks(),
          listContainersForUsage("network"),
        ]);
        // By id; a container that never started may only carry the name.
        const attached = containers?.flatMap((container) =>
          Object.entries(container.NetworkSettings?.Networks ?? {}).map(([name, { NetworkID }]) => NetworkID || name),
        );
        return networks.map((network) => ({
          id: network.Id,
          name: network.Name,
          driver: network.Driver,
          scope: network.Scope,
          subnet: network.IPAM?.Config?.[0]?.Subnet ?? "",
          gateway: network.IPAM?.Config?.[0]?.Gateway ?? "",
          containers: attached?.filter((key) => key === network.Id || key === network.Name).length ?? null,
        }));
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async createNetwork(payload) {
      ensureName(payload.name, "Network");

      try {
        const network = await docker.createNetwork({
          Name: payload.name.trim(),
          Driver: payload.driver ?? "bridge",
        });
        const details = await network.inspect();
        return {
          id: details.Id,
          name: details.Name,
          driver: details.Driver,
          scope: details.Scope,
          subnet: details.IPAM?.Config?.[0]?.Subnet ?? "",
          gateway: details.IPAM?.Config?.[0]?.Gateway ?? "",
          containers: Object.keys(details.Containers ?? {}).length,
        };
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async execContainer(id: string, cols: number, rows: number) {
      try {
        const container = docker.getContainer(id);
        const exec = await container.exec({
          AttachStdin: true,
          AttachStdout: true,
          AttachStderr: true,
          Tty: true,
          Cmd: ["sh", "-c", "if command -v bash >/dev/null; then exec bash; else exec sh; fi"],
          Env: ["TERM=xterm"],
        });
        const stream = await exec.start({ stdin: true, hijack: true });
        if (cols && rows) {
          await exec.resize({ w: cols, h: rows });
        }
        return { stream, exec };
      } catch (error) {
        // Docker answers exec on a stopped or paused container with 409.
        if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 409) {
          throw new BackendError(409, "container_not_running", "Container is not running");
        }
        throw createBackendError(error);
      }
    },
    async removeNetwork(id) {
      try {
        const network = docker.getNetwork(id);
        await network.remove();
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async getDiskUsage() {
      try {
        return await readDiskUsage(docker);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    async clearBuildCache() {
      try {
        return await clearBuildCache(docker);
      } catch (error) {
        throw createBackendError(error);
      }
    },
    subscribeToChanges: (onChange, onEnd, signal) => subscribeToChanges(docker, onChange, onEnd, signal),
  };
}

export async function createDockerBackendFromTarget(selectedEngineId: string, socketPath: string) {
  return createDockerBackend({ socketPath }, `unix://${socketPath}`, selectedEngineId);
}

export async function createDockerBackendFromTcpTlsTarget(selectedEngineId: string, target: unknown) {
  const { dockerOptions, endpoint } = await createTcpTlsDockerConnectionConfig(target);
  return createDockerBackend(dockerOptions, endpoint, selectedEngineId);
}

export async function createDockerBackendFromSshTarget(selectedEngineId: string, target: unknown) {
  const { dockerOptions, endpoint } = await createSshDockerConnectionConfig(target);
  return createDockerBackend(dockerOptions, endpoint, selectedEngineId);
}

export async function createDockerBackendFromEnv() {
  if (process.env.DOCKLITE_ADAPTER === "mock") {
    return createMockBackend("system", DEFAULT_SOCKET_PATH);
  }

  return createDockerBackend({ socketPath: DEFAULT_SOCKET_PATH }, `unix://${DEFAULT_SOCKET_PATH}`, "system");
}
