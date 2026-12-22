import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { containerDetailsQueryKey, containerInspectQueryKey } from "@/hooks/use-containers";
import { outdateDiskUsage } from "@/hooks/use-disk-usage";
import { attachStreamTicket, resolveStreamEndpoint } from "@/lib/api/client";
import type { ResourceKind } from "@/lib/api/types";

const ALL: ResourceKind[] = ["containers", "images", "volumes", "networks"];

/**
 * Refreshes the lists as soon as something changes on the engine, also from a terminal or another tool. The lists'
 * own polling stays as the fallback. A hidden tab lets go of its stream: a browser allows only six connections per
 * server, and one held by every open tab would starve the others.
 */
export function useLiveUpdates(scope: string, enabled: boolean) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    let closed = false;
    let connecting = false;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    // Also on the first connection: something may have changed between loading a list and listening.
    let missed = true;

    const pending = new Set<ResourceKind>();
    let refreshing = false;
    // One refresh at a time: restarting a slow one on every event could keep it from ever finishing.
    const refresh = async (kinds: ResourceKind[]) => {
      for (const kind of kinds) pending.add(kind);
      outdateDiskUsage(queryClient);
      if (refreshing) return;
      refreshing = true;
      try {
        while (pending.size > 0 && !closed) {
          const keys: (readonly unknown[])[] = [...pending].map((kind) => [kind]);
          if (pending.has("containers")) keys.push(containerDetailsQueryKey, containerInspectQueryKey);
          pending.clear();
          await Promise.all(
            keys.map(async (queryKey) => {
              // A list still loading for the first time is not fetched anew but joined, and may predate the change.
              const joins = queryClient.isFetching({ queryKey, predicate: (q) => q.state.data === undefined }) > 0;
              await queryClient.invalidateQueries({ queryKey });
              if (joins) await queryClient.invalidateQueries({ queryKey });
            }),
          );
        }
      } finally {
        refreshing = false;
      }
    };

    const disconnect = () => {
      clearTimeout(retry);
      source?.close();
      source = null;
    };
    const reconnectLater = () => {
      disconnect();
      if (closed || document.hidden) return;
      missed = true;
      retry = setTimeout(() => void connect(), Math.min(30_000, 2_000 * 2 ** failures++));
    };
    const connect = async () => {
      if (closed || connecting || source || document.hidden) return;
      connecting = true;
      try {
        const url = await attachStreamTicket(resolveStreamEndpoint("/api/events"));
        if (closed || document.hidden) return;
        source = new EventSource(url.toString());
        source.addEventListener("ready", () => {
          failures = 0;
          if (missed) void refresh(ALL);
          missed = false;
        });
        source.addEventListener("change", (event: MessageEvent<string>) => {
          void refresh(JSON.parse(event.data) as ResourceKind[]);
        });
        // A stream ticket works once, so the browser's own retry of the same URL would fail: reconnect from here.
        source.onerror = reconnectLater;
      } catch {
        // Not worth a message: polling still keeps the lists current.
        reconnectLater();
      } finally {
        connecting = false;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        missed = true;
        disconnect();
      } else {
        void connect();
      }
    };

    void connect();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      closed = true;
      disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [queryClient, scope, enabled]);
}
