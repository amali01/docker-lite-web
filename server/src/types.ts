import type { ContainerMonitoring, RestartPolicy } from "../../src/lib/api/types";
import type { ContainerMonitors } from "./monitoring";
import type {
  CreateEngineTargetPayload,
  ContainerLogsChunk,
  ContainerDetails,
  ContainerInspectView,
  ContainerLabelEntry,
  ContainerMountSummary,
  ContainerPortBinding,
  ContainerStatsSample,
  ContainerSummary,
  CreateNetworkPayload,
  CreateVolumePayload,
  DiskUsage,
  EngineInfo,
  ResourceKind,
  TestEngineTargetPayload,
  ImageSummary,
  NetworkSummary,
  PullImagePayload,
  RunContainerPayload,
  SelectEnginePayload,
  UpdateEngineTargetPayload,
  VolumeSummary,
} from "../../src/lib/api/types";
import type {
  EngineTargetHealth,
  EngineTargetHealthStatus,
  EngineTarget as PublicEngineTarget,
  EngineTargetKind,
  EngineTargetProfile,
  EngineTargetProfileInput,
  EngineTargetSource,
  EngineTargetStoreState,
} from "./engine-targets/types";
import type { AuthConfig, AuthPathSecurityWarning } from "./auth/types";

export type {
  ContainerLogsChunk,
  ContainerDetails,
  ContainerInspectView,
  ContainerLabelEntry,
  ContainerMountSummary,
  ContainerPortBinding,
  ContainerStatsSample,
  ContainerSummary,
  CreateEngineTargetPayload,
  CreateNetworkPayload,
  CreateVolumePayload,
  EngineInfo,
  EngineTargetHealth,
  EngineTargetHealthStatus,
  EngineTargetKind,
  EngineTargetProfile,
  EngineTargetProfileInput,
  EngineTargetSource,
  EngineTargetStoreState,
  ImageSummary,
  NetworkSummary,
  PullImagePayload,
  RunContainerPayload,
  SelectEnginePayload,
  TestEngineTargetPayload,
  UpdateEngineTargetPayload,
  VolumeSummary,
  AuthConfig,
  AuthPathSecurityWarning,
};

export type EngineTarget = PublicEngineTarget;

export interface ExecSession {
  stream: NodeJS.ReadWriteStream;
  exec: {
    resize(options: { w: number; h: number }): Promise<void>;
  };
}

export interface DockerBackend {
  monitoring?: ContainerMonitors;
  readPolicy(id: string): Promise<Pick<ContainerMonitoring, "id" | "policy" | "autoRemove"> & { running: boolean }>;
  updatePolicy(id: string, policy: RestartPolicy): Promise<void>;
  getEngineInfo(): Promise<EngineInfo>;
  listContainers(): Promise<ContainerSummary[]>;
  getContainerDetails(id: string): Promise<ContainerDetails>;
  getContainerInspect(id: string): Promise<ContainerInspectView>;
  getContainerStats(id: string): Promise<ContainerStatsSample[]>;
  runContainer(payload: RunContainerPayload): Promise<ContainerSummary>;
  startContainer(id: string): Promise<ContainerSummary>;
  stopContainer(id: string): Promise<ContainerSummary>;
  restartContainer(id: string): Promise<ContainerSummary>;
  rebuildContainer(id: string): Promise<ContainerSummary>;
  removeContainer(id: string): Promise<void>;
  startComposeProject(project: string, expectedIds?: string[]): Promise<void>;
  stopComposeProject(project: string, expectedIds?: string[]): Promise<void>;
  removeComposeProject(project: string, expectedIds?: string[]): Promise<void>;
  subscribeToContainerLogs(
    id: string,
    onChunk: (chunk: ContainerLogsChunk) => void,
    live?: { onEnd: () => void },
  ): Promise<() => void>;
  listImages(): Promise<ImageSummary[]>;
  pullImage(payload: PullImagePayload, onProgress?: (message: string) => void): Promise<ImageSummary>;
  removeImage(id: string, tag?: string, expectedTags?: string[]): Promise<void>;
  listVolumes(): Promise<VolumeSummary[]>;
  createVolume(payload: CreateVolumePayload): Promise<VolumeSummary>;
  removeVolume(name: string): Promise<void>;
  listNetworks(): Promise<NetworkSummary[]>;
  createNetwork(payload: CreateNetworkPayload): Promise<NetworkSummary>;
  removeNetwork(id: string): Promise<void>;
  execContainer(id: string, cols: number, rows: number): Promise<ExecSession>;
  getDiskUsage(): Promise<DiskUsage>;
  /** Removes all build cache no running build uses. */
  clearBuildCache(): Promise<{ freedBytes: number }>;
  /** Reports which lists changed on the engine, until `signal` aborts; `onEnd` when the engine stops telling. */
  subscribeToChanges(
    onChange: (kinds: ResourceKind[]) => void,
    onEnd: () => void,
    signal: AbortSignal,
  ): Promise<() => void>;
}

/** Resolves the currently-active DockerBackend. Resource routes call this per request. */
export type BackendResolver = (revision?: string) => Promise<DockerBackend>;

/** The engine-management surface the /api/engine routes need. */
export type EngineControlSurface = EngineSwitcher & EngineTargetManager & Pick<DockerBackend, "getEngineInfo">;

export interface EngineSwitcher {
  listTargets(): Promise<EngineTarget[]>;
  selectTarget(targetId: string): Promise<EngineInfo>;
}

export interface EngineTargetManager {
  createTarget(payload: CreateEngineTargetPayload): Promise<EngineTarget>;
  updateTarget(targetId: string, payload: UpdateEngineTargetPayload): Promise<EngineTarget>;
  deleteTarget(targetId: string): Promise<void>;
  testTarget(payload: TestEngineTargetPayload): Promise<EngineTargetHealth>;
  retestTarget(targetId: string): Promise<EngineTargetHealth>;
}

export class BackendError extends Error {
  status: number;
  code: string;
  details?: string;

  constructor(status: number, code: string, message: string, details?: string) {
    super(message);
    this.name = "BackendError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
