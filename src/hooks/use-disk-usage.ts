import { useIsMutating, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useTargetKey } from "@/hooks/use-target";
import { clearBuildCache, getDiskUsage } from "@/lib/api/resources";
import type { DiskUsage } from "@/lib/api/types";

export const diskUsageQueryKey = ["disk-usage"] as const;
const clearKey = ["clear-build-cache"] as const;

/** Never polled: the engine measures every volume for this, which takes seconds or more. */
export function useDiskUsage(enabled = true) {
  return useQuery({
    queryKey: useTargetKey(diskUsageQueryKey),
    // Without the abort signal on purpose: a slow measurement goes on when the page is left, ready for the return.
    queryFn: () => getDiskUsage(),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    // New sizes move the rows of a list sorted by them, away from under a selection.
    refetchOnReconnect: false,
    enabled,
  });
}

const followed = new WeakSet<Promise<unknown>>();
const followUps = new WeakSet<Promise<unknown>>();

/**
 * Call after anything that changes what takes up space. The figures are measured again when a page next needs them,
 * not right away: a bulk removal would otherwise set off one slow measurement after another.
 */
export function outdateDiskUsage(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: diskUsageQueryKey, refetchType: "none" });
  // One that is under way may have counted what is gone by now, and would pass for fresh once it finished. A page
  // showing it by then gets one more, but only one: on a busy engine each would be outdated before it is done, and
  // measuring would never stop.
  for (const query of queryClient.getQueryCache().findAll({ queryKey: diskUsageQueryKey, fetchStatus: "fetching" })) {
    const { promise, queryKey } = query;
    if (!promise || followed.has(promise)) continue;
    followed.add(promise);
    promise.then(
      () => {
        const again = !followUps.has(promise);
        void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: again ? "active" : "none" });
        if (again && query.state.fetchStatus === "fetching" && query.promise) followUps.add(query.promise);
      },
      () => {},
    );
  }
}

export function useClearBuildCache() {
  const queryClient = useQueryClient();
  // Both belong to one engine: someone can switch to another before the clearing is done.
  const usageKey = useTargetKey(diskUsageQueryKey);
  const mutationKey = useTargetKey(clearKey);
  // Counted across the app, so the button stays busy for someone who left the page and came back.
  const clearing = useIsMutating({ mutationKey }) > 0;
  const { mutateAsync } = useMutation({
    mutationKey,
    mutationFn: clearBuildCache,
    onSuccess: ({ freedBytes }) => {
      // Or a measurement from before the clearing would bring the old figures back as fresh ones.
      outdateDiskUsage(queryClient);
      queryClient.setQueryData<DiskUsage>(
        usageKey,
        (usage) => {
          if (!usage) return usage;
          const left = Math.max(0, usage.buildCache.sizeBytes - freedBytes);
          const buildCache = { count: left ? usage.buildCache.count : 0, sizeBytes: left, reclaimableBytes: 0 };
          return { ...usage, buildCache };
        },
        // Worked out, not measured: the page goes on naming the time of the real measurement.
        { updatedAt: queryClient.getQueryState(usageKey)?.dataUpdatedAt },
      );
    },
    // Not awaited: the space is free now, however long measuring it again takes.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: usageKey });
    },
  });
  return { clearing, clear: mutateAsync };
}
