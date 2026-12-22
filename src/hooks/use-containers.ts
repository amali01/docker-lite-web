import { outdateDiskUsage } from "./use-disk-usage";
import { useTargetKey } from "./use-target";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ContainerStatsSample, ContainerSummary } from "@/lib/api/types";
import {
  getContainerDetails,
  getContainerInspect,
  getContainerStats,
  listContainers,
  removeComposeProject,
  removeContainer,
  restartContainer,
  rebuildContainer,
  runContainer,
  startComposeProject,
  startContainer,
  stopComposeProject,
  stopContainer,
} from "@/lib/api/resources";
import { engineQueryKey, useEngineInfo } from "@/hooks/use-engine";

export const containersQueryKey = ["containers"] as const;
// Prefixes: the full keys carry the engine id and container id, and TanStack
// matches by prefix, so invalidating these covers every container's detail.
export const containerDetailsQueryKey = ["container-details"] as const;
export const containerInspectQueryKey = ["container-inspect"] as const;
export const containerStatsQueryKey = ["container-stats"] as const;

export function useContainers() {
  const cpuWaitSince = useRef<number | null>(null);
  return useQuery({
    queryKey: useTargetKey(containersQueryKey),
    queryFn: ({ signal }) => listContainers(signal),
    staleTime: 2000,
    refetchOnMount: "always",
    // Poll faster while a running container still has no CPU figure (the server needs about a second for one), but not forever:
    // one whose stats keep failing would otherwise hold every tab at the fast rate.
    refetchInterval: (q) => {
      if (!q.state.data?.some((c) => c.status === "running" && c.cpuPercent === null)) {
        cpuWaitSince.current = null;
        return 10000;
      }
      cpuWaitSince.current ??= Date.now();
      return Date.now() - cpuWaitSince.current < 20000 ? 1200 : 10000;
    },
  });
}

const CPU_PENDING_REFETCH_MS = 1500;
/** CPU % normally lands within a couple of seconds; past this, stop asking and leave it as "—". */
export const CPU_PENDING_MAX_MS = 15_000;

export function useContainerDetails(containerId?: string) {
  const engineQuery = useEngineInfo();
  const selectedEngineId = engineQuery.data?.selectedEngineId ?? null;
  // Which wait for CPU % is running and since when; keyed by the run, so a restart starts a new wait.
  const cpuWait = useRef<{ id: string; since: number } | null>(null);

  return useQuery({
    queryKey: useTargetKey([...containerDetailsQueryKey, selectedEngineId, containerId ?? null] as const),
    queryFn: ({ signal }) => getContainerDetails(containerId ?? "", signal),
    enabled: Boolean(selectedEngineId && containerId),
    // A first view of a running container comes back before the server has CPU % (it needs two samples ~1 s apart),
    // so poll until it arrives. A failed refetch keeps the old data, hence the status check: a removed container
    // must not be polled forever.
    refetchInterval: (query) => {
      const summary = query.state.data?.summary;
      if (query.state.status === "error" || summary?.status !== "running" || summary.cpuPercent !== null) {
        cpuWait.current = null;
        return false;
      }
      const id = `${query.queryHash}|${summary.startedAt ?? summary.state}`;
      if (cpuWait.current?.id !== id) {
        cpuWait.current = { id, since: performance.now() };
      }
      return performance.now() - cpuWait.current.since < CPU_PENDING_MAX_MS ? CPU_PENDING_REFETCH_MS : false;
    },
  });
}

export function useContainerInspect(containerId?: string) {
  const engineQuery = useEngineInfo();
  const selectedEngineId = engineQuery.data?.selectedEngineId ?? null;

  return useQuery({
    queryKey: useTargetKey([...containerInspectQueryKey, selectedEngineId, containerId ?? null] as const),
    queryFn: ({ signal }) => getContainerInspect(containerId ?? "", signal),
    enabled: Boolean(selectedEngineId && containerId),
  });
}

export function useContainerStats(containerId?: string, refetchInterval?: number) {
  const engineQuery = useEngineInfo();
  const selectedEngineId = engineQuery.data?.selectedEngineId ?? null;

  return useQuery({
    queryKey: useTargetKey([...containerStatsQueryKey, selectedEngineId, containerId ?? null] as const),
    queryFn: ({ signal }) => getContainerStats(containerId ?? "", signal),
    enabled: Boolean(selectedEngineId && containerId),
    refetchInterval: refetchInterval ?? false,
  });
}

/** One poll per open Stats tab. The list already costs the daemon a stats call
 * per running container every 10s (CODE-AUDIT M8), so this stays slower than a
 * live `docker stats` and only runs while somebody is looking at the tab. */
export const STATS_POLL_INTERVAL_MS = 5000;
/** 2 minutes of history at the poll interval, and about as many bars as the
 * chart can show without turning into a smear. */
const STATS_HISTORY_LIMIT = 24;

/**
 * The stats endpoint answers with a single point-in-time sample, so history is
 * accumulated here, in the client, from repeated polls. It lives in the hook
 * rather than the Stats tab because it is query-lifecycle state: it resets when
 * the query key's container changes, and the polling stops when the last
 * observer unmounts — mount the hook only where the samples are on screen.
 *
 * ponytail: history is per mount and in memory, so leaving the Stats tab throws
 * it away. Persist it in the query cache (or stream stats from the server) if
 * anyone wants history that survives a tab switch.
 */
/** The run whose samples are shown, and the runs it replaced: those never come back. */
type RunTracker = { current: string | undefined; retired: string[] };

/** A run seen for the first time replaces the current one. Order of arrival decides, not start times, which a
 * Docker host's clock can move backwards. */
function advanceRun(runs: RunTracker, run: string | undefined): RunTracker {
  if (run === undefined || run === runs.current || runs.retired.includes(run)) {
    return runs;
  }
  return { current: run, retired: runs.current === undefined ? runs.retired : [...runs.retired, runs.current] };
}

/** `startedAt` is the run the details report. A restart moves the shown run on whether the details or a polled
 * sample (a restart outside DockLite) report it first, and samples of a replaced run are left out. */
export function useContainerStatsHistory(
  containerId?: string,
  startedAt?: string,
  onErrorChange?: (failed: boolean) => void,
): ContainerStatsSample[] {
  const { data: samples, isError } = useContainerStats(containerId, STATS_POLL_INTERVAL_MS);
  useEffect(() => {
    onErrorChange?.(isError);
  }, [onErrorChange, isError]);
  const [history, setHistory] = useState<ContainerStatsSample[]>([]);
  const [prevContainerId, setPrevContainerId] = useState(containerId);
  const [prevSamples, setPrevSamples] = useState<ContainerStatsSample[] | undefined>(undefined);
  const [prevStartedAt, setPrevStartedAt] = useState(startedAt);
  const [runs, setRuns] = useState<RunTracker>({ current: startedAt, retired: [] });

  // Accumulate during render when the inputs change, rather than in effects
  // that would commit once with stale history and then render again.
  if (containerId !== prevContainerId) {
    setPrevContainerId(containerId);
    setPrevSamples(undefined);
    setHistory([]);
    setPrevStartedAt(startedAt);
    setRuns({ current: startedAt, retired: [] });
  } else if (startedAt !== prevStartedAt) {
    setPrevStartedAt(startedAt);
    setRuns((previous) => advanceRun(previous, startedAt));
  } else if (samples !== prevSamples) {
    // The first batch may be a cached answer from before the details' run, so only polled samples move the run on.
    const polled = prevSamples !== undefined;
    setPrevSamples(samples);
    if (samples && samples.length > 0) {
      if (polled) {
        setRuns((previous) => samples.reduce((tracker, sample) => advanceRun(tracker, sample.startedAt), previous));
      }
      setHistory((previous) => {
        // By identity, not "newer than the last": a restart may come back with an earlier clock.
        const fresh = samples.filter(
          (sample) =>
            !previous.some((seen) => seen.sampledAt === sample.sampledAt && seen.startedAt === sample.startedAt),
        );
        return fresh.length === 0 ? previous : [...previous, ...fresh].slice(-STATS_HISTORY_LIMIT);
      });
    }
  }

  return runs.current === undefined
    ? history
    : history.filter((sample) => sample.startedAt === undefined || sample.startedAt === runs.current);
}

export function useRunContainer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: runContainer,
    onSuccess: async () => {
      outdateDiskUsage(queryClient);
      await queryClient.invalidateQueries({ queryKey: containersQueryKey });
    },
  });
}

/**
 * Everything a container action can change. The detail and inspect keys are
 * there because without them the detail page keeps reporting the state from
 * before the action, even when the action was fired from the list. Stats are
 * there so an open Stats tab gets the new run's numbers now, not at its next poll.
 * After a remove the per-container queries are only marked stale: refetching them
 * would turn the page that is navigating away into "Container not found".
 */
export function invalidateContainerQueries(queryClient: QueryClient, { removed = false } = {}) {
  outdateDiskUsage(queryClient);
  return Promise.all([
    ...[containersQueryKey, engineQueryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ...[containerDetailsQueryKey, containerInspectQueryKey, containerStatsQueryKey].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey, refetchType: removed ? "none" : "active" }),
    ),
  ]);
}

function createContainerMutation(mutationFn: (id: string) => Promise<unknown>, { removes = false } = {}) {
  return function useContainerMutation() {
    const queryClient = useQueryClient();
    return useMutation({
      mutationFn,
      onSuccess: (_result, id) => {
        if (!removes) {
          return invalidateContainerQueries(queryClient);
        }
        // A removed container's page leaves at once, onto a list that already lacks it: waiting for the refresh
        // would leave the page's polls asking for the removed container. A list fetch from before the removal is
        // cancelled first, or its answer would bring the row back.
        return queryClient.cancelQueries({ queryKey: containersQueryKey }).then(() => {
          queryClient.setQueriesData<ContainerSummary[]>({ queryKey: containersQueryKey }, (list) =>
            list?.filter((container) => container.id !== id),
          );
          void invalidateContainerQueries(queryClient, { removed: true });
        });
      },
    });
  };
}

function createComposeProjectMutation(mutationFn: (project: string, ids?: string[]) => Promise<void>) {
  return function useComposeProjectMutation() {
    const queryClient = useQueryClient();
    return useMutation({
      mutationFn: ({ project, ids }: { project: string; ids: string[] }) => mutationFn(project, ids),
      onSettled: () => invalidateContainerQueries(queryClient),
    });
  };
}

export const useStartContainer = createContainerMutation(startContainer);
export const useStopContainer = createContainerMutation(stopContainer);
export const useRestartContainer = createContainerMutation(restartContainer);
export const useRemoveContainer = createContainerMutation(removeContainer, { removes: true });
export const useStartComposeProject = createComposeProjectMutation(startComposeProject);
export const useStopComposeProject = createComposeProjectMutation(stopComposeProject);
export const useRemoveComposeProject = createComposeProjectMutation(removeComposeProject);

export const useRebuildContainer = createContainerMutation(rebuildContainer);
