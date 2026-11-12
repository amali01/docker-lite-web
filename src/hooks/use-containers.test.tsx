import { PropsWithChildren } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  containerDetailsQueryKey,
  containerInspectQueryKey,
  containersQueryKey,
  useContainerStatsHistory,
  useStopContainer,
} from "@/hooks/use-containers";
import { engineQueryKey } from "@/hooks/use-engine";

const stopContainerMock = vi.fn();

// Partial mock: use-containers binds every container action at module scope, so
// a bare mock would break the import before a single test ran.
vi.mock("@/lib/api/resources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/resources")>()),
  stopContainer: (...args: unknown[]) => stopContainerMock(...args),
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("container mutations", () => {
  // A container action changes the container's own state, not just the list.
  // Without the detail keys, stopping a container from the table left the
  // detail page reporting "Running" from cache when it was next opened.
  it("invalidates the per-container detail queries, not only the list", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    stopContainerMock.mockResolvedValue(undefined);

    const { result } = renderHook(() => useStopContainer(), { wrapper: createWrapper(queryClient) });
    result.current.mutate("container-123");

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    const invalidatedKeys = invalidate.mock.calls.map(([options]) => options?.queryKey);

    expect(invalidatedKeys).toContainEqual(containersQueryKey);
    expect(invalidatedKeys).toContainEqual(engineQueryKey);
    expect(invalidatedKeys).toContainEqual(containerDetailsQueryKey);
    expect(invalidatedKeys).toContainEqual(containerInspectQueryKey);
  });
});

describe("container stats history", () => {
  const sample = (sampledAt: string) => ({ sampledAt, cpuPercent: 1, memoryUsageBytes: 2, memoryLimitBytes: null });
  const key = (id: string) => ["container-stats", null, id];

  // The keys assume no engine is known yet. Without this the engine query would
  // reach whatever answers on the default backend port and change the key.
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {}))));
  afterEach(() => vi.unstubAllGlobals());

  it("includes cached samples on the first render", () => {
    const client = new QueryClient();
    const samples = [sample("2026-01-01T00:00:00Z")];
    client.setQueryData(key("one"), samples);
    const { result } = renderHook(() => useContainerStatsHistory("one"), { wrapper: createWrapper(client) });
    expect(result.current).toEqual(samples);
  });

  it("clears history when switching containers and accumulates only new samples", async () => {
    const client = new QueryClient();
    const first = sample("2026-01-01T00:00:00Z");
    const second = sample("2026-01-01T00:00:01Z");
    const third = sample("2026-01-01T00:00:02Z");
    client.setQueryData(key("one"), [first]);
    const { result, rerender } = renderHook(({ id }) => useContainerStatsHistory(id), {
      wrapper: createWrapper(client), initialProps: { id: "one" },
    });
    expect(result.current).toEqual([first]);
    rerender({ id: "two" });
    expect(result.current).toEqual([]);
    act(() => client.setQueryData(key("two"), [second]));
    await waitFor(() => expect(result.current).toEqual([second]));
    act(() => client.setQueryData(key("two"), [third]));
    await waitFor(() => expect(result.current).toEqual([second, third]));
  });

  it("does not append a repeated sampledAt", async () => {
    const client = new QueryClient();
    const first = sample("2026-01-01T00:00:00Z");
    const next = sample("2026-01-01T00:00:01Z");
    client.setQueryData(key("one"), [first]);
    const { result } = renderHook(() => useContainerStatsHistory("one"), { wrapper: createWrapper(client) });
    act(() => client.setQueryData(key("one"), [{ ...first, cpuPercent: 9 }, next]));
    await waitFor(() => expect(result.current).toEqual([first, next]));
  });
});
