import { apiRequest, getApiBaseUrl } from "./client";
import {
  AuthConfigView,
  AuthLoginPayload,
  AuthLoginResponse,
  AuthSessionState,
  ContainerMonitoring,
  RestartPolicy,
  ContainerDetails,
  ContainerSummary,
  CreateEngineTargetPayload,
  CreateNetworkPayload,
  CreateVolumePayload,
  DiskUsage,
  EngineInfo,
  EngineTarget,
  EngineTargetHealth,
  ImageSummary,
  NetworkSummary,
  PullImagePayload,
  RunContainerPayload,
  SelectEnginePayload,
  TestEngineTargetPayload,
  UpdateCredentialsPayload,
  UpdateEngineTargetPayload,
  VolumeSummary,
} from "./types";

export function getAuthSession() {
  return apiRequest<AuthSessionState>("/api/auth/session", { auth: true });
}

/** `issuedBy` is the exact base the request went to, so the token can be bound to it. */
export async function login(payload: AuthLoginPayload) {
  const issuedBy = getApiBaseUrl();
  const session = await apiRequest<AuthLoginResponse>("/api/auth/login", {
    baseUrl: issuedBy,
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { ...session, issuedBy };
}

export function logout() {
  return apiRequest<void>("/api/auth/logout", {
    auth: true,
    method: "POST",
  });
}

export function shutdownServer() {
  return apiRequest<{ stopping: boolean }>("/api/shutdown", {
    auth: true,
    method: "POST",
  });
}

export function setLoginRequired(required: boolean) {
  return apiRequest<AuthConfigView>("/api/auth/login-required", {
    auth: true,
    method: "POST",
    body: JSON.stringify({ required }),
  });
}

export function getAuthConfig() {
  return apiRequest<AuthConfigView>("/api/auth/config", {
    auth: true,
  });
}

export async function updateCredentials(payload: UpdateCredentialsPayload) {
  const issuedBy = getApiBaseUrl();
  const session = await apiRequest<AuthLoginResponse>("/api/auth/credentials", {
    baseUrl: issuedBy,
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { ...session, issuedBy };
}

export function getEngineInfo(baseUrl?: string) {
  return apiRequest<EngineInfo>("/api/engine", { baseUrl, auth: true });
}

export function listEngineTargets() {
  return apiRequest<EngineTarget[]>("/api/engine/targets", { auth: true });
}

export function selectEngineTarget(payload: SelectEnginePayload) {
  return apiRequest<EngineInfo>("/api/engine/select", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createEngineTarget(payload: CreateEngineTargetPayload) {
  return apiRequest<EngineTarget>("/api/engine/targets", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateEngineTarget(targetId: string, payload: UpdateEngineTargetPayload) {
  return apiRequest<EngineTarget>(`/api/engine/targets/${encodeURIComponent(targetId)}`, {
    auth: true,
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteEngineTarget(targetId: string) {
  return apiRequest<void>(`/api/engine/targets/${encodeURIComponent(targetId)}`, {
    auth: true,
    method: "DELETE",
  });
}

export function testEngineTarget(payload: TestEngineTargetPayload) {
  return apiRequest<EngineTargetHealth>("/api/engine/targets/test", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function retestEngineTarget(targetId: string) {
  return apiRequest<EngineTargetHealth>(`/api/engine/targets/${encodeURIComponent(targetId)}/test`, {
    auth: true,
    method: "POST",
  });
}

export function listContainers(signal?: AbortSignal) {
  return apiRequest<ContainerSummary[]>("/api/containers", { auth: true, signal });
}

export function getMonitoring(id: string, signal?: AbortSignal) {
  return apiRequest<ContainerMonitoring>(`/api/containers/${encodeURIComponent(id)}/monitoring`, {
    auth: true,
    signal,
  });
}
export type MonitoringChange =
  | { kind: "policy"; expected: RestartPolicy; policy: RestartPolicy }
  | { kind: "logs"; expected: string[]; patterns: string[] };
export function updateMonitoring(id: string, change: MonitoringChange) {
  return apiRequest<ContainerMonitoring>(`/api/containers/${encodeURIComponent(id)}/monitoring`, {
    auth: true,
    method: "PUT",
    body: JSON.stringify({ id, ...change }),
  });
}

export function getContainerDetails(id: string, signal?: AbortSignal) {
  return apiRequest<ContainerDetails>(`/api/containers/${encodeURIComponent(id)}`, { auth: true, signal });
}

export function getContainerInspect(id: string, signal?: AbortSignal) {
  return apiRequest<ContainerDetails["inspect"]>(`/api/containers/${encodeURIComponent(id)}/inspect`, {
    auth: true,
    signal,
  });
}

export function getContainerStats(id: string, signal?: AbortSignal) {
  return apiRequest<ContainerDetails["stats"]>(`/api/containers/${encodeURIComponent(id)}/stats`, {
    auth: true,
    signal,
  });
}

export function runContainer(payload: RunContainerPayload) {
  return apiRequest<ContainerSummary>("/api/containers/run", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function startContainer(id: string) {
  return apiRequest<ContainerSummary>(`/api/containers/${id}/start`, {
    auth: true,
    method: "POST",
  });
}

export function stopContainer(id: string) {
  return apiRequest<ContainerSummary>(`/api/containers/${id}/stop`, {
    auth: true,
    method: "POST",
  });
}

export function restartContainer(id: string) {
  return apiRequest<ContainerSummary>(`/api/containers/${id}/restart`, {
    auth: true,
    method: "POST",
  });
}

export function rebuildContainer(id: string) {
  return apiRequest<ContainerSummary>(`/api/containers/${id}/rebuild`, {
    auth: true,
    method: "POST",
  });
}

export function removeContainer(id: string) {
  return apiRequest<void>(`/api/containers/${id}`, {
    auth: true,
    method: "DELETE",
  });
}

export function startComposeProject(project: string, ids?: string[]) {
  return apiRequest<void>(`/api/containers/compose/${encodeURIComponent(project)}/start`, {
    auth: true,
    body: ids ? JSON.stringify({ ids }) : undefined,
    method: "POST",
  });
}

export function stopComposeProject(project: string, ids?: string[]) {
  return apiRequest<void>(`/api/containers/compose/${encodeURIComponent(project)}/stop`, {
    auth: true,
    body: ids ? JSON.stringify({ ids }) : undefined,
    method: "POST",
  });
}

export function removeComposeProject(project: string, ids?: string[]) {
  return apiRequest<void>(`/api/containers/compose/${encodeURIComponent(project)}`, {
    auth: true,
    body: ids ? JSON.stringify({ ids }) : undefined,
    method: "DELETE",
  });
}

export function listImages(signal?: AbortSignal) {
  return apiRequest<ImageSummary[]>("/api/images", { auth: true, signal });
}

export function pullImage(payload: PullImagePayload, onProgress?: (message: string) => void) {
  return apiRequest<ImageSummary>("/api/images/pull", {
    onProgress,
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function removeImage(id: string, tags?: string[], tag?: string) {
  return apiRequest<void>(`/api/images/${encodeURIComponent(id)}`, {
    body: tags ? JSON.stringify({ tags, tag }) : undefined,
    auth: true,
    method: "DELETE",
  });
}

export function listVolumes(signal?: AbortSignal) {
  return apiRequest<VolumeSummary[]>("/api/volumes", { auth: true, signal });
}

export function createVolume(payload: CreateVolumePayload) {
  return apiRequest<VolumeSummary>("/api/volumes", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function removeVolume(name: string) {
  return apiRequest<void>(`/api/volumes/${encodeURIComponent(name)}`, {
    auth: true,
    method: "DELETE",
  });
}

export function listNetworks(signal?: AbortSignal) {
  return apiRequest<NetworkSummary[]>("/api/networks", { auth: true, signal });
}

export function createNetwork(payload: CreateNetworkPayload) {
  return apiRequest<NetworkSummary>("/api/networks", {
    auth: true,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function removeNetwork(id: string) {
  return apiRequest<void>(`/api/networks/${encodeURIComponent(id)}`, {
    auth: true,
    method: "DELETE",
  });
}

export function getDiskUsage(signal?: AbortSignal) {
  return apiRequest<DiskUsage>("/api/disk-usage", { auth: true, signal, timeoutMs: 180_000 });
}

export function clearBuildCache() {
  return apiRequest<{ freedBytes: number }>("/api/disk-usage/clear-build-cache", { auth: true, method: "POST" });
}

export interface ClientErrorReport {
  kind: "error" | "unhandledrejection" | "api";
  message: string;
  stack?: string;
  url?: string;
}

export function reportClientError(report: ClientErrorReport) {
  return apiRequest<void>("/api/client-errors", {
    auth: true,
    method: "POST",
    body: JSON.stringify(report),
  });
}
