import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTargetKey } from "@/hooks/use-target";
import { clearBuildCache, getDiskUsage } from "@/lib/api/resources";

export const diskUsageQueryKey = ["disk-usage"] as const;

/** Never polled: the engine measures every volume for this, which takes seconds or more. */
export function useDiskUsage() {
  return useQuery({
    queryKey: useTargetKey(diskUsageQueryKey),
    queryFn: ({ signal }) => getDiskUsage(signal),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useClearBuildCache() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: clearBuildCache,
    onSettled: () => queryClient.invalidateQueries({ queryKey: diskUsageQueryKey }),
  });
}
