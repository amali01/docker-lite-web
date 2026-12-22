import type { PropsWithChildren } from "react";
import { type InvalidateQueryFilters, QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLiveUpdates } from "@/hooks/use-live-updates";

class FakeEventSource extends EventTarget {
  static all: FakeEventSource[] = [];
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    super();
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const latest = () => FakeEventSource.all[FakeEventSource.all.length - 1];

function setHidden(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useLiveUpdates", () => {
  let client: QueryClient;
  let invalidated: string[];
  let outdated: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.all = [];
    client = new QueryClient();
    invalidated = [];
    outdated = 0;
    vi.spyOn(client, "invalidateQueries").mockImplementation(async (filters) => {
      note(filters);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Disk usage is only marked out of date (refetchType "none"), never measured again by an event. */
  function note(filters?: InvalidateQueryFilters) {
    if (filters?.refetchType === "none") outdated++;
    else invalidated.push(String(filters?.queryKey?.[0]));
    return filters?.refetchType === "none";
  }

  function start(enabled = true) {
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(() => useLiveUpdates("scope", enabled), { wrapper });
  }

  it("refreshes exactly the lists that changed", async () => {
    start();
    await settle();
    latest().emit("ready", null);
    await settle();
    expect(invalidated).toContain("containers"); // catches what changed while the page was loading
    invalidated.length = 0;

    latest().emit("change", ["images"]);
    await settle();
    expect(invalidated).toEqual(["images"]);
    expect(outdated).toBeGreaterThan(0);
  });

  it("runs one refresh at a time and keeps what arrives meanwhile for the next", async () => {
    let finish = () => {};
    vi.mocked(client.invalidateQueries).mockImplementation((filters) => {
      if (note(filters)) return Promise.resolve();
      return new Promise((resolve) => (finish = resolve));
    });
    start();
    await settle();
    latest().emit("change", ["images"]);
    latest().emit("change", ["volumes"]);
    latest().emit("change", ["volumes"]);
    await settle();
    expect(invalidated).toEqual(["images"]);
    finish();
    await settle();
    expect(invalidated).toEqual(["images", "volumes"]);
  });

  it("reconnects after an error, waiting longer each time, and then catches up on everything", async () => {
    start();
    await settle();
    latest().onerror?.();
    expect(latest().closed).toBe(true);
    await settle(2_000);
    expect(FakeEventSource.all).toHaveLength(2);
    latest().onerror?.();
    await settle(3_900);
    expect(FakeEventSource.all).toHaveLength(2);
    await settle(100);
    expect(FakeEventSource.all).toHaveLength(3);

    latest().emit("ready", null);
    await settle();
    expect(invalidated).toEqual(expect.arrayContaining(["containers", "images", "volumes", "networks"]));
  });

  it("lets go of its connection while the tab is hidden and catches up on return", async () => {
    start();
    await settle();
    setHidden(true);
    expect(latest().closed).toBe(true);
    await settle(60_000);
    expect(FakeEventSource.all).toHaveLength(1);

    setHidden(false);
    await settle();
    expect(FakeEventSource.all).toHaveLength(2);
    latest().emit("ready", null);
    await settle();
    expect(invalidated).toContain("containers");
  });

  it("fetches again when a list was still loading for the first time as it changed", async () => {
    vi.mocked(client.invalidateQueries).mockRestore();
    const answers: Array<(value: string) => void> = [];
    const queryFn = vi.fn(() => new Promise<string>((resolve) => answers.push(resolve)));
    const observer = new QueryObserver(client, { queryKey: ["images"], queryFn });
    const stop = observer.subscribe(() => {});
    start();
    await settle();
    latest().emit("change", ["images"]);
    await settle();
    expect(queryFn).toHaveBeenCalledTimes(1);
    answers[0]("before the change");
    await settle();
    expect(queryFn).toHaveBeenCalledTimes(2);
    answers[1]("after the change");
    await settle();
    expect(client.getQueryData(["images"])).toBe("after the change");
    stop();
  });

  it("closes on unmount, and never opens while the engine is unreachable", async () => {
    const { unmount } = start();
    await settle();
    unmount();
    expect(latest().closed).toBe(true);
    start(false);
    await settle();
    expect(FakeEventSource.all).toHaveLength(1);
  });
});
