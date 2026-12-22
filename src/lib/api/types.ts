export type ContainerStatus = "running" | "stopped" | "paused" | "restarting";

export interface EngineInfo {
  connected: boolean;
  dockerVersion: string;
  apiVersion: string;
  os: string;
  arch: string;
  kernelVersion: string;
  totalMemory: string;
  cpus: number;
  storageDriver: string;
  rootDir: string;
  serverTime: string;
  endpoint: string;
  selectedEngineId?: string;
  engineRevision?: string;
  engineLabel?: string;
  mock?: boolean;
  errorMessage?: string;
}

export type EngineTargetKind = "local" | "ssh" | "tcpTls";
export type EngineTargetHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";
export type EngineTargetSource = "builtin" | "saved";

export interface EngineTargetHealth {
  status: EngineTargetHealthStatus;
  message?: string;
  checkedAt?: string;
}

export interface EngineTarget {
  id: string;
  label: string;
  endpoint: string;
  active: boolean;
  available: boolean;
  kind: EngineTargetKind;
  source: EngineTargetSource;
  lastHealth: EngineTargetHealth | null;
}

export interface SelectEnginePayload {
  targetId: string;
}

export interface LocalEngineTargetPayload {
  kind: "local";
  label: string;
  socketPath: string;
}

export interface LocalEngineTargetUpdatePayload {
  kind: "local";
  label?: string;
  socketPath?: string;
}

export interface SshEngineTargetPayload {
  kind: "ssh";
  label: string;
  host: string;
  port: number;
  username: string;
  authMode: "agent" | "keyFile";
  keyPath?: string | null;
  knownHostsPath?: string | null;
  dockerHostOverride?: string | null;
}

export interface SshEngineTargetUpdatePayload {
  kind: "ssh";
  label?: string;
  host?: string;
  port?: number;
  username?: string;
  authMode?: "agent" | "keyFile";
  keyPath?: string | null;
  knownHostsPath?: string | null;
  dockerHostOverride?: string | null;
}

export interface TcpTlsEngineTargetPayload {
  kind: "tcpTls";
  label: string;
  host: string;
  port: number;
  serverName?: string | null;
  tlsMode: "serverOnly" | "mtls";
  caPath?: string | null;
  certPath?: string | null;
  keyPath?: string | null;
}

export interface TcpTlsEngineTargetUpdatePayload {
  kind: "tcpTls";
  label?: string;
  host?: string;
  port?: number;
  serverName?: string | null;
  tlsMode?: "serverOnly" | "mtls";
  caPath?: string | null;
  certPath?: string | null;
  keyPath?: string | null;
}

export type CreateEngineTargetPayload = LocalEngineTargetPayload | SshEngineTargetPayload | TcpTlsEngineTargetPayload;

export type UpdateEngineTargetPayload =
  LocalEngineTargetUpdatePayload | SshEngineTargetUpdatePayload | TcpTlsEngineTargetUpdatePayload;

export type TestEngineTargetPayload = CreateEngineTargetPayload;

export interface RestartPolicy {
  name: "no" | "always" | "unless-stopped" | "on-failure";
  retries: number;
}

export interface LogWatchStatus {
  state: "connecting" | "watching" | "waiting" | "retrying";
  matches: number;
  lastMatch?: { pattern: string; time: string };
}

export interface ContainerMonitoring {
  id: string;
  policy: RestartPolicy;
  autoRemove: boolean;
  patterns: string[];
  watch?: LogWatchStatus;
}

export interface ContainerSummary {
  watch?: LogWatchStatus;
  id: string;
  name: string;
  image: string;
  composeProject: string | null;
  composeService: string | null;
  status: ContainerStatus;
  state: string;
  ports: string;
  created: string;
  cpuPercent: number | null;
  sampledAt?: string;
  memUsage: string | null;
  memPercent: number | null;
  netIO: string | null;
  memLimit: string | null;
  blockIO: string | null;
  /** When the current run started, as the engine reports it; only on a container's details. Identifies the run. */
  startedAt?: string;
}

export interface ContainerMountSummary {
  source: string;
  destination: string;
  type: string;
  readOnly: boolean;
  propagation: string | null;
}

export interface ContainerPortBinding {
  ip: string | null;
  privatePort: number;
  publicPort: number | null;
  protocol: "tcp" | "udp";
}

export interface ContainerLabelEntry {
  key: string;
  value: string;
}

export interface ContainerInspectView {
  raw: Record<string, unknown>;
}

export interface ContainerStatsSample {
  sampledAt: string;
  cpuPercent: number;
  memoryUsageBytes: number;
  memoryLimitBytes: number | null;
  netIO?: string | null;
  blockIO?: string | null;
  /** The `startedAt` of the run this sample was taken from, so a sample from before a restart can be told apart. */
  startedAt?: string;
}

export interface ContainerDetails {
  summary: ContainerSummary;
  mounts: ContainerMountSummary[];
  ports: ContainerPortBinding[];
  labels: ContainerLabelEntry[];
  inspect: ContainerInspectView;
  stats: ContainerStatsSample[];
}

export interface ImageSummary {
  id: string;
  repository: string;
  tags?: string[];
  tag: string;
  size: string;
  sizeBytes?: number;
  created: string;
  /** Whether any container, running or stopped, was made from it; null when that could not be checked. */
  inUse?: boolean | null;
}

export interface VolumeSummary {
  name: string;
  driver: string;
  mountpoint: string;
  created: string;
  size: string;
  inUse: boolean | null;
}

export interface NetworkSummary {
  id: string;
  name: string;
  driver: string;
  scope: string;
  subnet: string;
  gateway: string;
  /** Containers attached, running or stopped; null when that could not be checked. */
  containers: number | null;
}

/** The lists the UI shows, named as in their API paths and query keys. */
export type ResourceKind = "containers" | "images" | "volumes" | "networks";

export interface DiskUsageEntry {
  count: number;
  sizeBytes: number;
  /** Estimate of what removing everything unused of this kind would free; layers unused images share may add to it. */
  reclaimableBytes: number;
}

export interface DiskUsage {
  images: DiskUsageEntry;
  /** Only what containers wrote on top of their images. */
  containers: DiskUsageEntry;
  volumes: DiskUsageEntry;
  buildCache: DiskUsageEntry;
  /** Bytes by volume name; the plain volume list does not report sizes. */
  volumeSizes: Record<string, number>;
  /** Bytes written by each container, by its short id. */
  containerSizes: Record<string, number>;
}

export interface KeyValueInput {
  key: string;
  value: string;
}

export interface PortMappingInput {
  host: string;
  container: string;
  protocol?: "tcp" | "udp";
}

export interface VolumeMountInput {
  source: string;
  target: string;
  readOnly?: boolean;
}

export interface RunContainerPayload {
  image: string;
  name?: string;
  ports: PortMappingInput[];
  envVars: KeyValueInput[];
  volumes: VolumeMountInput[];
}

export interface PullImagePayload {
  image: string;
}

export interface CreateVolumePayload {
  name: string;
}

export interface CreateNetworkPayload {
  name: string;
  driver?: string;
}

export interface ContainerLogLine {
  sequence?: number;
  time: string;
  msg: string;
}

export interface ContainerLogsChunk {
  containerId: string;
  lines: ContainerLogLine[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: string;
  };
}

export interface AuthConfigView {
  adminUsername: string;
  defaultCredentialsActive: boolean;
  loginRequired: boolean;
  // Whether login may be disabled at all — true only on a loopback instance.
  canDisableLogin: boolean;
}

export interface AuthSessionState {
  authenticated: boolean;
  username: string | null;
  expiresAt: string | null;
  defaultCredentialsActive: boolean;
  message: string | null;
}

export interface AuthLoginPayload {
  username: string;
  password: string;
}

export interface AuthLoginResponse {
  username: string;
  token: string;
  expiresAt: string;
  defaultCredentialsActive: boolean;
}

export interface UpdateCredentialsPayload {
  username: string;
  password: string;
}
