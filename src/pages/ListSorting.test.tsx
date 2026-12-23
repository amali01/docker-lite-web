import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@/test/render";
import Containers, { ContainerInventory } from "@/pages/Containers";
import Images from "@/pages/Images";
import Networks from "@/pages/Networks";
import Volumes from "@/pages/Volumes";

const lists: Record<string, unknown> = {};
beforeEach(() => {
  for (const key of Object.keys(lists)) delete lists[key];
  sessionStorage.clear();
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const path = Object.keys(lists).find((key) => String(input).includes("/api/" + key));
    return path ? Promise.resolve(new Response(JSON.stringify(lists[path]))) : Promise.reject(new Error("offline"));
  });
});

const container = (name: string, status: string, more: object = {}) => ({
  id: name, name, image: "img", composeProject: null, composeService: null, status, state: status, ports: "",
  created: "2026-01-01", cpuPercent: null, memUsage: null, memPercent: null, netIO: null, memLimit: null, blockIO: null,
  ...more,
});
/** Every row in the order shown, by its full name; a stack's heading as "# name". */
const shown = () =>
  screen.getAllByRole("row").slice(1).map((row) => {
    const box = within(row).getAllByRole("checkbox")[0].getAttribute("aria-label") ?? "";
    return box.replace(/^Select visible members of /, "# ").replace(/^Select (dashboard )?(container )?/, "");
  });

describe("Sorting containers", () => {
  it("shows running containers on the dashboard's first page, below the ones that need a look", async () => {
    lists.containers = [
      ...Array.from({ length: 9 }, (_, i) => container("old" + i, "stopped")),
      container("up", "running"), container("held", "paused"), container("looping", "restarting"),
    ];
    renderWithProviders(<ContainerInventory dashboard />, "/");
    await screen.findAllByText("up");
    expect(shown().slice(0, 4)).toEqual(["looping", "held", "up", "old0"]);
  });

  it("moves a stack up as a whole when any of it runs", async () => {
    const shop = { composeProject: "shop" };
    lists.containers = [
      container("shop-job", "stopped", shop), ...Array.from({ length: 8 }, (_, i) => container("old" + i, "stopped")),
      container("shop-web", "running", shop),
    ];
    renderWithProviders(<ContainerInventory dashboard />, "/");
    await screen.findAllByText("old0");
    expect(shown().slice(0, 4)).toEqual(["# shop", "shop-web", "shop-job", "old0"]);
    expect(screen.getByText(/2 containers/)).toBeInTheDocument();
  });

  it("lets a dashboard page grow to show a stack in one piece, and counts it right", async () => {
    lists.containers = [
      ...Array.from({ length: 5 }, (_, i) => container("one" + i, "running")),
      ...Array.from({ length: 12 }, (_, i) => container("big-" + i, "running", { composeProject: "big" })),
      container("last", "running"),
    ];
    renderWithProviders(<ContainerInventory dashboard />, "/");
    await screen.findAllByText("one0");
    expect(shown()).toHaveLength(5 + 1 + 12);
    expect(screen.getByText(/1–17 of 18/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(shown()).toEqual(["last"]);
    expect(screen.getByText(/18–18 of 18/)).toBeInTheDocument();
  });

  it("ranks by CPU and by the memory used, not by the share of a limit, without grouping stacks", async () => {
    const shop = { composeProject: "shop" };
    lists.containers = [
      container("off", "stopped"),
      container("shop-idle", "running", { ...shop, cpuPercent: 0.1, memUsage: "900 MiB / 31 GiB", memPercent: 2.8 }),
      container("small-limit", "running", { cpuPercent: 5, memUsage: "100 MB / 128 MB", memPercent: 78 }),
      container("shop-busy", "running", { ...shop, cpuPercent: 90, memUsage: "1.5 GB / 31 GB", memPercent: 4.8 }),
    ];
    renderWithProviders(<Containers />, "/containers?sort=cpu");
    await screen.findAllByText("off");
    expect(shown()).toEqual(["shop-busy", "small-limit", "shop-idle", "off"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort containers" }), { target: { value: "memory" } });
    expect(shown()).toEqual(["shop-busy", "shop-idle", "small-limit", "off"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort containers" }), { target: { value: "name" } });
    expect(shown()).toEqual(["off", "# shop", "shop-busy", "shop-idle", "small-limit"]);
  });
});

describe("Sorting by name", () => {
  it("orders a stack's containers by the short names shown under its heading", async () => {
    lists.containers = [
      container("cache", "running", { composeProject: "shop" }), container("shop-api", "running", { composeProject: "shop" }),
    ];
    renderWithProviders(<Containers />, "/containers?sort=name");
    await screen.findAllByText("api");
    expect(shown()).toEqual(["# shop", "shop-api", "cache"]);
  });

  it("orders networks by name, with numbers in counting order", async () => {
    lists.networks = ["net10", "net2", "bridge"].map((name) => ({
      id: name, name, driver: "bridge", scope: "local", subnet: "", gateway: "", containers: 0,
    }));
    renderWithProviders(<Networks />, "/networks?sort=name");
    await screen.findAllByText("net10");
    expect(shown()).toEqual(["bridge", "net2", "net10"]);
  });
});

describe("Sorting by size", () => {
  it("leaves a collapsed group collapsed when going back to another sort", async () => {
    const image = (repository: string) => ({
      id: repository, repository, tag: "1", tags: [], size: "1 B", sizeBytes: 1, created: "", inUse: false,
    });
    lists.images = [image("app-a"), image("app-b")];
    renderWithProviders(<Images />, "/images");
    fireEvent.click(await screen.findByRole("button", { name: /app/, expanded: true }));
    const sort = screen.getByRole("combobox", { name: "Sort images" });
    fireEvent.change(sort, { target: { value: "size" } });
    expect(shown()).toHaveLength(2);
    fireEvent.change(sort, { target: { value: "name" } });
    expect(shown()).toHaveLength(1);
  });

  it("never shows a smaller image above a larger one for the sake of a shared name", async () => {
    const image = (repository: string, sizeBytes: number) => ({
      id: repository, repository, tag: "1", tags: [repository + ":1"], size: sizeBytes + " B", sizeBytes, created: "", inUse: false,
    });
    lists.images = [image("app-tiny", 1), image("other", 50), image("app-huge", 100)];
    renderWithProviders(<Images />, "/images?sort=size");
    await screen.findAllByText("other");
    expect(shown()).toEqual(["app-huge:1", "other:1", "app-tiny:1"]);
  });

  it("does the same for volumes", async () => {
    const volume = (name: string) => ({ name, driver: "local", mountpoint: "/v", created: "", size: "", inUse: false });
    lists.volumes = [volume("app-tiny"), volume("other"), volume("app-huge")];
    lists["disk-usage"] = { volumeSizes: { "app-tiny": 1, other: 50, "app-huge": 100 }, containerSizes: {} };
    renderWithProviders(<Volumes />, "/volumes?sort=size");
    await screen.findAllByText("100 B");
    expect(shown()).toEqual(["app-huge", "other", "app-tiny"]);
  });
});
