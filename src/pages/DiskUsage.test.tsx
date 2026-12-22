import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { outdateDiskUsage } from "@/hooks/use-disk-usage";
import { TargetContext } from "@/hooks/use-target";
import Containers from "@/pages/Containers";
import DiskUsage from "@/pages/DiskUsage";
import Volumes from "@/pages/Volumes";
import { mockContainers } from "@/lib/mock-data";
import { renderWithProviders } from "@/test/render";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const GB = 1000 ** 3;
const anonymous = "ab12".repeat(16);
const stopped = mockContainers.filter((container) => container.status === "stopped");

/** A small engine: what is deleted is gone from the next measurement. */
let engine: { volumes: Record<string, { size: number; inUse: boolean | null }>; cache: number };
let measurements: number;
let measuringTakes: number;
/** Holds every measurement back while set. */
let gate: Promise<void> | null;
let failure: string | null;
let clearGate: Promise<void> | null;
let clears: number;

const measure = () => {
  const volumes = Object.values(engine.volumes);
  const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);
  return {
    images: { count: 3, sizeBytes: 12 * GB, reclaimableBytes: 5 * GB },
    volumes: {
      count: volumes.length,
      sizeBytes: sum(volumes.map((volume) => volume.size)),
      reclaimableBytes: sum(volumes.filter((volume) => volume.inUse === false).map((volume) => volume.size)),
    },
    containers: { count: 0, sizeBytes: 0, reclaimableBytes: 0 },
    buildCache: { count: 7, sizeBytes: engine.cache, reclaimableBytes: engine.cache },
    volumeSizes: Object.fromEntries(Object.entries(engine.volumes).map(([name, volume]) => [name, volume.size])),
    containerSizes: { [stopped[0].id]: 0.42 * GB },
  };
};

beforeEach(() => {
  engine = {
    volumes: { small: { size: GB, inUse: false }, [anonymous]: { size: 3 * GB, inUse: false }, busy: { size: 2 * GB, inUse: true } },
    cache: 13 * GB,
  };
  measurements = clears = measuringTakes = 0;
  gate = clearGate = failure = null;
  vi.mocked(toast.success).mockClear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/clear-build-cache")) {
      clears++;
      await clearGate;
      const freedBytes = engine.cache;
      engine.cache = 0;
      return new Response(JSON.stringify({ freedBytes }));
    }
    if (url.endsWith("/api/disk-usage")) {
      measurements++;
      const answer = JSON.stringify(measure());
      await gate;
      if (measuringTakes) await new Promise((resolve) => setTimeout(resolve, measuringTakes));
      if (failure) return new Response(JSON.stringify({ error: { code: "x", message: failure } }), { status: 500 });
      return new Response(answer);
    }
    if (init?.method === "DELETE") {
      delete engine.volumes[decodeURIComponent(url.split("/api/volumes/")[1])];
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/api/volumes"))
      return new Response(
        JSON.stringify(
          Object.entries(engine.volumes).map(([name, { inUse }]) => ({
            name, inUse, driver: "local", mountpoint: "/v/" + name, created: "2026-01-01", size: "Unknown",
          })),
        ),
      );
    if (url.endsWith("/api/containers")) return new Response(JSON.stringify([...stopped, { ...stopped[0], id: "newcomer0000", name: "newcomer" }]));
    if (url.endsWith("/api/engine")) return new Response(JSON.stringify({ connected: true, selectedEngineId: "x", endpoint: "unix:///x" }));
    throw new Error("Unhandled " + url);
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Both pages under one cache, as in the app, with a way to go back and forth. */
function Journey() {
  const [page, setPage] = useState("disk");
  return (
    <>
      <button onClick={() => setPage(page === "disk" ? "volumes" : "disk")}>Go to the other page</button>
      {page === "disk" ? <DiskUsage /> : <Volumes />}
    </>
  );
}
const switchPage = () => fireEvent.click(screen.getByRole("button", { name: "Go to the other page" }));
const accept = async (name: string) =>
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name }));

describe("Disk usage page", () => {
  it("adds up what Docker uses and links to what can go", async () => {
    renderWithProviders(<DiskUsage />);
    expect(await screen.findByText(/^Docker uses 31 GB\. 22 GB of that is not in use\./)).toHaveTextContent(/Measured at \d/);
    expect(screen.getByRole("link", { name: "Review unused images" })).toHaveAttribute("href", "/images?usage=unused&sort=size");
    expect(screen.queryByRole("link", { name: "Review stopped containers" })).toBeNull();
    expect(screen.getByText("Nothing to clean up")).toBeInTheDocument();
  });

  it("shows the space as freed when coming back from deleting a volume", async () => {
    renderWithProviders(<Journey />);
    await screen.findByText("4 GB not used by any container");
    switchPage();
    fireEvent.click(await screen.findByRole("button", { name: "Remove " + anonymous }));
    await accept("Delete volume");
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    switchPage();
    expect(await screen.findByText("1 GB not used by any container")).toBeInTheDocument();
  });

  it("does not take a measurement that was under way during a deletion for a fresh one", async () => {
    renderWithProviders(<Journey />);
    await screen.findByText("4 GB not used by any container");
    let finish = () => {};
    gate = new Promise((resolve) => (finish = resolve));
    fireEvent.click(screen.getByRole("button", { name: "Measure again" }));
    await waitFor(() => expect(measurements).toBe(2));
    switchPage();
    fireEvent.click(await screen.findByRole("button", { name: "Remove small" }));
    await accept("Delete volume");
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    gate = null;
    finish();
    await waitFor(() => expect(measurements).toBe(2));

    switchPage();
    expect(await screen.findByText("3 GB not used by any container")).toBeInTheDocument();
  });

  it("measures once more when someone came back before an outdated measurement was done", async () => {
    let finish = () => {};
    gate = new Promise((resolve) => (finish = resolve));
    renderWithProviders(<Journey />);
    await screen.findByText("Measuring disk usage");
    switchPage();
    fireEvent.click(await screen.findByRole("button", { name: "Remove small" }));
    await accept("Delete volume");
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    switchPage();
    gate = null;
    finish();
    expect(await screen.findByText("3 GB not used by any container")).toBeInTheDocument();
    expect(measurements).toBe(2);
  });

  it("does not measure without end while the engine keeps changing", async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <DiskUsage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // Every measurement is outdated by an event before it is done.
    measuringTakes = 15;
    const events = setInterval(() => outdateDiskUsage(client), 1);
    try {
      await screen.findByText(/^Docker uses 31 GB/);
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      clearInterval(events);
    }
    expect(measurements).toBeLessThanOrEqual(2);
  });

  it("does not let an older measurement undo the clearing of the cache", async () => {
    renderWithProviders(<Journey />);
    const clearButton = await screen.findByRole("button", { name: "Clear build cache" });
    let finishOld = () => {};
    gate = new Promise((resolve) => (finishOld = resolve));
    fireEvent.click(screen.getByRole("button", { name: "Measure again" }));
    await waitFor(() => expect(measurements).toBe(2));
    let release = () => {};
    clearGate = new Promise((resolve) => (release = resolve));
    fireEvent.click(clearButton);
    await accept("Clear build cache");
    await waitFor(() => expect(clears).toBe(1));
    switchPage();
    release();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    gate = null;
    finishOld();
    await waitFor(() => expect(screen.queryByText("Measuring sizes…")).toBeNull());
    switchPage();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Clear build cache" })).toBeNull());
    expect(await screen.findByText(/^Docker uses 18 GB/)).toBeInTheDocument();
  });

  it("keeps clearing one engine's cache out of another's figures", async () => {
    const on = (scope: string) => (
      <TargetContext.Provider value={scope} key={scope}>
        <DiskUsage />
      </TargetContext.Provider>
    );
    const client = new QueryClient();
    const app = (scope: string) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{on(scope)}</MemoryRouter>
      </QueryClientProvider>
    );
    client.setQueryData(["disk-usage", "B"], { ...measure(), buildCache: { count: 2, sizeBytes: 8 * GB, reclaimableBytes: 8 * GB } });
    const { rerender } = render(app("A"));
    fireEvent.click(await screen.findByRole("button", { name: "Clear build cache" }));
    let release = () => {};
    clearGate = new Promise((resolve) => (release = resolve));
    await accept("Clear build cache");
    await waitFor(() => expect(clears).toBe(1));
    rerender(app("B"));
    expect(screen.getByRole("button", { name: "Clear build cache" })).toBeEnabled();
    release();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(client.getQueryData(["disk-usage", "B"])).toMatchObject({ buildCache: { sizeBytes: 8 * GB } });
  });

  it("goes on measuring when the page is left, instead of starting over", async () => {
    let finish = () => {};
    gate = new Promise((resolve) => (finish = resolve));
    const { unmount } = renderWithProviders(<Journey />);
    await screen.findByText("Measuring disk usage");
    switchPage();
    await screen.findByText("Measuring sizes…");
    finish();
    switchPage();
    expect(await screen.findByText(/^Docker uses 31 GB/)).toBeInTheDocument();
    expect(measurements).toBe(1);
    unmount();
  });

  it("clears the build cache only after confirmation, and says so before the space is measured again", async () => {
    renderWithProviders(<DiskUsage />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear build cache" }));
    await accept("Cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(clears).toBe(0);

    gate = new Promise(() => {}); // the next measurement never finishes
    fireEvent.click(screen.getByRole("button", { name: "Clear build cache" }));
    await accept("Clear build cache");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Freed 13 GB"));
    expect(clears).toBe(1);
    expect(screen.queryByRole("button", { name: "Clear build cache" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("passes on why measuring failed", async () => {
    failure = "driver exploded";
    renderWithProviders(<DiskUsage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t refresh disk usage. driver exploded");
  });
});

describe("Lists sorted by size", () => {
  const names = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);

  it("offers only volumes known to be unused, largest first, and adds up a selection", async () => {
    Object.assign(engine.volumes, { odd: { size: 1, inUse: null }, constructor: { size: 1, inUse: true } });
    renderWithProviders(<Volumes />, "/volumes?usage=unused&sort=size");
    await waitFor(() => expect(names()[0]).toContain(anonymous.slice(0, 12) + "…"));
    expect(names()).toHaveLength(2);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("button", { name: /Delete/ })).toHaveTextContent("Delete 2 selected · 4 GB");
  });

  it("allows no selection until the sizes are there, as rows would move under it", async () => {
    let finish = () => {};
    gate = new Promise((resolve) => (finish = resolve));
    renderWithProviders(<Volumes />, "/volumes?usage=unused&sort=size");
    expect(await screen.findByRole("checkbox", { name: "Select small" })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Select small" })).toBeEnabled());
  });

  it("says when sizes could not be measured, and leaves the list usable", async () => {
    failure = "driver exploded";
    renderWithProviders(<Volumes />, "/volumes?sort=size");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t measure sizes. driver exploded");
    expect(screen.getByRole("checkbox", { name: "Select small" })).toBeEnabled();
  });

  it("does not match words the volume list never shows", async () => {
    renderWithProviders(<Volumes />, "/volumes?q=false");
    expect(await screen.findByText(/No matches/)).toBeInTheDocument();
  });

  it("shows what each container wrote when sorted by it, and measures only then", async () => {
    const plain = renderWithProviders(<Containers />, "/containers?status=stopped");
    await screen.findByText(stopped[0].name);
    expect(measurements).toBe(0);
    plain.unmount();
    renderWithProviders(<Containers />, "/containers?status=stopped&sort=size");
    expect(await screen.findByText("420 MB written")).toBeInTheDocument();
    // Created after the measurement: unknown is not zero.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all containers" }));
    expect(screen.getByText("Size not measured yet")).toBeInTheDocument();
    expect(screen.getByText(/2 selected/)).toHaveTextContent("2 selected · at least 420 MB");
  });
});
