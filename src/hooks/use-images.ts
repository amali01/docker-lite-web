import { listImages, pullImage, removeImage } from "@/lib/api/resources";
import { useInvalidatingMutation, useResourceList } from "@/hooks/resource-query";

export const imagesQueryKey = ["images"] as const;

export function useImages() {
  return useResourceList(imagesQueryKey, listImages);
}

export function usePullImage(onProgress?: (message: string) => void) {
  return useInvalidatingMutation(imagesQueryKey, (payload: Parameters<typeof pullImage>[0]) =>
    pullImage(payload, onProgress),
  );
}

export function useRemoveImage() {
  return useInvalidatingMutation(imagesQueryKey, ({ id, tags, tag }: { id: string; tags?: string[]; tag?: string }) =>
    removeImage(id, tags, tag),
  );
}
