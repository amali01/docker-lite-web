import { createVolume, listVolumes, removeVolume } from "@/lib/api/resources";
import type { QueryClient } from "@tanstack/react-query";
import { useInvalidatingMutation, useResourceList } from "@/hooks/resource-query";
import type { VolumeSummary } from "@/lib/api/types";

export const volumesQueryKey = ["volumes"] as const;

export function useVolumes() {
  return useResourceList(volumesQueryKey, listVolumes);
}

export function useCreateVolume() {
  return useInvalidatingMutation(volumesQueryKey, createVolume);
}

/** Drop a removed volume from the cached list before the refetch settles. */
export function dropVolumeFromCache(queryClient: QueryClient, volumeName: string) {
  queryClient.setQueriesData<VolumeSummary[]>({ queryKey: volumesQueryKey }, (current = []) =>
    current.filter((volume) => volume.name !== volumeName),
  );
}

export function useRemoveVolume() {
  return useInvalidatingMutation(volumesQueryKey, removeVolume, (queryClient, _result, volumeName) =>
    dropVolumeFromCache(queryClient, volumeName),
  );
}
