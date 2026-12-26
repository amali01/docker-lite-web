import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createEngineTarget,
  deleteEngineTarget,
  getEngineInfo,
  listEngineTargets,
  retestEngineTarget,
  selectEngineTarget,
  testEngineTarget,
  updateEngineTarget,
} from "@/lib/api/resources";
import type { TestEngineTargetPayload, UpdateEngineTargetPayload } from "@/lib/api/types";

export const engineQueryKey = ["engine"] as const;
const engineTargetsQueryKey = ["engine-targets"] as const;

export function useEngineInfo() {
  return useQuery({
    queryKey: engineQueryKey,
    queryFn: () => getEngineInfo(),
    staleTime: 5000,
    refetchOnWindowFocus: "always",
    refetchInterval: 30000,
  });
}

export function useEngineTargets() {
  return useQuery({
    queryKey: engineTargetsQueryKey,
    queryFn: listEngineTargets,
  });
}

function invalidateEngineState(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: engineQueryKey }),
    queryClient.invalidateQueries({ queryKey: engineTargetsQueryKey }),
  ]);
}

function invalidateEngineTargets(queryClient: ReturnType<typeof useQueryClient>) {
  return queryClient.invalidateQueries({ queryKey: engineTargetsQueryKey });
}

function useEngineMutation<TData, TVariables>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  invalidate: (queryClient: ReturnType<typeof useQueryClient>) => Promise<unknown>,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: async () => {
      await invalidate(queryClient);
    },
  });
}

export function useCreateEngineTarget() {
  return useEngineMutation(createEngineTarget, invalidateEngineState);
}

export function useUpdateEngineTarget() {
  return useEngineMutation(
    ({ targetId, payload }: { targetId: string; payload: UpdateEngineTargetPayload }) =>
      updateEngineTarget(targetId, payload),
    invalidateEngineState,
  );
}

export function useDeleteEngineTarget() {
  return useEngineMutation(deleteEngineTarget, invalidateEngineState);
}

export function useTestEngineTarget() {
  return useEngineMutation((payload: TestEngineTargetPayload) => testEngineTarget(payload), invalidateEngineTargets);
}

export function useRetestEngineTarget() {
  return useEngineMutation(retestEngineTarget, invalidateEngineTargets);
}

export function useTestEngineConnection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (baseUrl?: string) => getEngineInfo(baseUrl),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: engineQueryKey });
    },
  });
}

export function useSelectEngineTarget() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: selectEngineTarget,
    onSuccess: async (engine) => {
      queryClient.setQueryData(engineQueryKey, engine);
      await queryClient.invalidateQueries({ queryKey: engineTargetsQueryKey });
    },
  });
}
