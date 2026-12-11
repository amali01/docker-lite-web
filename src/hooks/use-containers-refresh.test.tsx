import { PropsWithChildren } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CPU_PENDING_MAX_MS,
  containerDetailsQueryKey,
  containersQueryKey,
  containerStatsQueryKey,
  invalidateContainerQueries,
  useContainerDetails,
  useContainers,
  useContainerStatsHistory,
  useRemoveContainer,
} from "@/hooks/use-containers";
import { mockContainerDetails, mockContainers } from "@/lib/mock-data";
import type { ContainerDetails } from "@/lib/api/types";

/**
 * How the detail page refreshes around a container's CPU %, its restarts and its removal. Kept apart from
 * use-containers.test.tsx, which covers the list and mutations.
 */
const api = vi.hoisted(() => ({
  getContainerDetails: vi.fn(),
  getContainerStats: vi.fn(),
  getEngineInfo: vi.fn(),
  listContainers: vi.fn(),
  removeContainer: vi.fn(),
}));

vi.mock("@/lib/api/resources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/resources")>()),
  getContainerDetails: (...args: unknown[]) => api.getContainerDetails(...args),
  getContainerStats: (...args: unknown[]) => api.getContainerStats(...args),
  getEngineInfo: (...args: unknown[]) => api.getEngineInfo(...args),
  listContainers: (...args: unknown[]) => api.listContainers(...args),
  removeContainer: (...args: unknown[]) => api.removeContainer(...args),
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const running = mockContainerDetails[mockContainers[0].id];
const firstRun = "2026-01-01T00:00:00Z";
const secondRun = "2026-01-01T01:00:00Z";

function detailsWith(cpuPercent: number | null, startedAt = firstRun): ContainerDetails {
  return { ...running, summary: { ...running.summary, status: "running", cpuPercent, startedAt } };
}

describe("waiting for a container's CPU %", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.getEngineInfo.mockResolvedValue({ selectedEngineId: "local" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  async function renderDetails() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHook(() => useContainerDetails("c1"), { wrapper: createWrapper(client) });
    await act(() => vi.advanceTimersByTimeAsync(1));
    return client;
  }

  it("asks again until CPU arrives, then stops", async () => {
    api.getContainerDetails.mockResolvedValueOnce(detailsWith(null)).mockResolvedValue(detailsWith(12));
    await renderDetails();
    expect(api.getContainerDetails).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(api.getContainerDetails).toHaveBeenCalledTimes(2);
  });

  it("gives up after the wait limit when CPU never arrives", async () => {
    api.getContainerDetails.mockResolvedValue(detailsWith(null));
    await renderDetails();

    await act(() => vi.advanceTimersByTimeAsync(CPU_PENDING_MAX_MS + 5_000));
    const calls = api.getContainerDetails.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(calls).toBeGreaterThan(3);
    expect(api.getContainerDetails).toHaveBeenCalledTimes(calls);
  });

  it("waits again after a restart, even when the last wait gave up", async () => {
    api.getContainerDetails.mockResolvedValue(detailsWith(null));
    const client = await renderDetails();
    await act(() => vi.advanceTimersByTimeAsync(CPU_PENDING_MAX_MS + 5_000));

    api.getContainerDetails.mockResolvedValue(detailsWith(null, secondRun));
    await act(() => client.invalidateQueries({ queryKey: containerDetailsQueryKey }));
    const afterRestart = api.getContainerDetails.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    expect(api.getContainerDetails.mock.calls.length).toBeGreaterThan(afterRestart + 1);
  });

  it("stops asking once the details request fails", async () => {
    api.getContainerDetails.mockResolvedValueOnce(detailsWith(null)).mockRejectedValue(new Error("No such container"));
    await renderDetails();

    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(api.getContainerDetails).toHaveBeenCalledTimes(2);
  });
});

describe("Stats tab history across a restart", () => {
  const sample = (sampledAt: string, startedAt?: string) => ({
    sampledAt,
    cpuPercent: 1,
    memoryUsageBytes: 2,
    memoryLimitBytes: null,
    startedAt,
  });
  const beforeRestart = sample("2026-01-01T00:30:00Z", firstRun);
  const afterRestart = sample("2026-01-01T01:00:05Z", secondRun);
  const later = sample("2026-01-01T01:00:10Z", secondRun);

  beforeEach(() => {
    api.getEngineInfo.mockResolvedValue({ selectedEngineId: "local" });
  });
  afterEach(() => {
    vi.resetAllMocks();
  });

  async function renderHistory(startedAt: string, samples = [beforeRestart]) {
    api.getContainerStats.mockResolvedValue(samples);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(({ run }) => useContainerStatsHistory("c1", run), {
      wrapper: createWrapper(client),
      initialProps: { run: startedAt },
    });
    await waitFor(() => expect(api.getContainerStats).toHaveBeenCalled());
    const nextStats = async (next: typeof samples) => {
      api.getContainerStats.mockResolvedValue(next);
      await act(() => client.refetchQueries({ queryKey: containerStatsQueryKey }));
    };
    return { ...view, nextStats };
  }

  it("never shows the previous run's numbers when the tab opens right after a restart", async () => {
    const { result, nextStats } = await renderHistory(secondRun);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toEqual([]);

    await nextStats([afterRestart]);

    await waitFor(() => expect(result.current).toEqual([afterRestart]));
  });

  it("drops the previous run when the details report the restart before the new stats land", async () => {
    const { result, rerender, nextStats } = await renderHistory(firstRun);
    await waitFor(() => expect(result.current).toEqual([beforeRestart]));

    rerender({ run: secondRun });
    expect(result.current).toEqual([]);
    await nextStats([afterRestart]);

    await waitFor(() => expect(result.current).toEqual([afterRestart]));
  });

  it("keeps the new run's first sample when it lands before the details report the restart", async () => {
    const { result, rerender, nextStats } = await renderHistory(firstRun);
    await waitFor(() => expect(result.current).toEqual([beforeRestart]));
    await nextStats([afterRestart]);
    await waitFor(() => expect(result.current).toEqual([afterRestart]));

    rerender({ run: secondRun });
    expect(result.current).toEqual([afterRestart]);
    await nextStats([later]);

    await waitFor(() => expect(result.current).toEqual([afterRestart, later]));
  });

  it("keeps a new run's samples even when its clock reads earlier than the previous run's", async () => {
    const { result, rerender, nextStats } = await renderHistory(firstRun);
    await waitFor(() => expect(result.current).toEqual([beforeRestart]));
    const earlierClock = sample("2026-01-01T00:20:00Z", secondRun);

    rerender({ run: secondRun });
    await nextStats([earlierClock]);

    await waitFor(() => expect(result.current).toEqual([earlierClock]));
  });

  it("follows a restart made outside DockLite before the details catch up", async () => {
    const { result, nextStats } = await renderHistory(firstRun);
    await waitFor(() => expect(result.current).toEqual([beforeRestart]));

    await nextStats([afterRestart]);

    await waitFor(() => expect(result.current).toEqual([afterRestart]));
  });

  it("follows the order runs arrive in, not their start times, when the host clock moved backwards", async () => {
    const laterClockRun = "2026-01-01T02:00:00Z";
    const old = sample("2026-01-01T02:30:00Z", laterClockRun);
    const fresh = sample("2026-01-01T01:00:05Z", firstRun);
    const { result, rerender, nextStats } = await renderHistory(laterClockRun, [old]);
    await waitFor(() => expect(result.current).toEqual([old]));

    rerender({ run: firstRun });
    await nextStats([fresh]);
    await waitFor(() => expect(result.current).toEqual([fresh]));
    await nextStats([old]);

    await waitFor(() => expect(api.getContainerStats).toHaveBeenCalledTimes(3));
    expect(result.current).toEqual([fresh]);
  });

  it("keeps samples that carry no run, as the mock adapter sends them", async () => {
    const unmarked = sample("2026-01-01T00:30:00Z");
    const { result } = await renderHistory(secondRun, [unmarked]);

    await waitFor(() => expect(result.current).toEqual([unmarked]));
  });

  it("asks an open Stats tab for fresh numbers right after a container action", async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await invalidateContainerQueries(client);

    expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toContainEqual(containerStatsQueryKey);
  });
});

describe("removing the container a details page shows", () => {
  beforeEach(() => {
    api.getEngineInfo.mockResolvedValue({ selectedEngineId: "local" });
  });
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("does not ask for the removed container's details again while the page leaves", async () => {
    api.getContainerDetails.mockResolvedValue(detailsWith(5));
    api.removeContainer.mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => ({ details: useContainerDetails("c1"), remove: useRemoveContainer() }),
      { wrapper: createWrapper(client) },
    );
    await waitFor(() => expect(result.current.details.isSuccess).toBe(true));

    await act(() => result.current.remove.mutateAsync("c1"));

    expect(api.getContainerDetails).toHaveBeenCalledTimes(1);
    expect(result.current.details.isError).toBe(false);
  });

  it("lets the page leave without waiting for the container list to refresh", async () => {
    api.listContainers.mockReturnValue(new Promise(() => {}));
    api.removeContainer.mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => ({ list: useContainers(), remove: useRemoveContainer() }), {
      wrapper: createWrapper(client),
    });

    const outcome = await act(() =>
      Promise.race([
        result.current.remove.mutateAsync("c1").then(() => "done"),
        new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1000)),
      ]),
    );

    expect(outcome).toBe("done");
  });

  it("does not let a list fetch from before the removal bring the row back", async () => {
    let answerOldFetch: (list: typeof mockContainers) => void = () => {};
    api.listContainers.mockReturnValueOnce(new Promise((resolve) => (answerOldFetch = resolve)));
    api.listContainers.mockReturnValue(new Promise(() => {}));
    api.removeContainer.mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const [removed, kept] = mockContainers;
    client.setQueryData(containersQueryKey, [removed, kept]);
    // The list page starts a refresh, then the user opens a container's page: the list is no longer on screen.
    const listPage = renderHook(() => useContainers(), { wrapper: createWrapper(client) });
    await waitFor(() => expect(api.listContainers).toHaveBeenCalledTimes(1));
    listPage.unmount();
    const { result } = renderHook(() => useRemoveContainer(), { wrapper: createWrapper(client) });

    await act(() => result.current.mutateAsync(removed.id));
    await act(async () => answerOldFetch([removed, kept]));

    expect(client.getQueryData(containersQueryKey)).toEqual([kept]);
  });

  it("drops the removed container from the list at once", async () => {
    api.listContainers.mockReturnValue(new Promise(() => {}));
    api.removeContainer.mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const [removed, kept] = mockContainers;
    client.setQueryData(containersQueryKey, [removed, kept]);
    const { result } = renderHook(() => useRemoveContainer(), { wrapper: createWrapper(client) });

    await act(() => result.current.mutateAsync(removed.id));

    expect(client.getQueryData(containersQueryKey)).toEqual([kept]);
  });
});
