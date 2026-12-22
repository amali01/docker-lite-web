import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import DiskUsage from "@/pages/DiskUsage";
import Volumes from "@/pages/Volumes";
import { renderWithProviders } from "@/test/render";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const GB = 1024 ** 3;
const nothing = { count: 0, sizeBytes: 0, reclaimableBytes: 0 };
const anonymous = "ab12".repeat(16);
const usage = {
  images: { count: 3, sizeBytes: 12 * GB, reclaimableBytes: 5 * GB },
  volumes: { count: 2, sizeBytes: 4 * GB, reclaimableBytes: 1 * GB },
  containers: nothing,
  buildCache: { count: 7, sizeBytes: 13 * GB, reclaimableBytes: 13 * GB },
  volumeSizes: { small: 1 * GB, [anonymous]: 3 * GB },
};
const volume = (name: string, inUse: boolean | null) => ({
  name, inUse, driver: "local", mountpoint: "/v/" + name, created: "2026-01-01", size: "Unknown",
});

const fetchMock = vi.fn();
const cleared = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/clear-build-cache"));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/clear-build-cache")) return new Response(JSON.stringify({ freedBytes: 13 * GB }));
    if (url.endsWith("/api/disk-usage")) return new Response(JSON.stringify(usage));
    if (url.endsWith("/api/volumes"))
      return new Response(JSON.stringify([volume("small", false), volume(anonymous, false), volume("busy", true), volume("odd", null), volume("constructor", true)]));
    throw new Error("Unhandled " + url);
  });
});

describe("Disk usage page", () => {
  it("adds up what Docker uses and links to what can go", async () => {
    renderWithProviders(<DiskUsage />);
    expect(await screen.findByText("Docker uses 29 GB. 19 GB of that is not in use.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Review unused images" })).toHaveAttribute("href", "/images?usage=unused&sort=size");
    expect(screen.getByRole("link", { name: "Review unused volumes" })).toHaveAttribute("href", "/volumes?usage=unused&sort=size");
    expect(screen.queryByRole("link", { name: "Review stopped containers" })).toBeNull();
    expect(screen.getByText("Nothing to clean up")).toBeInTheDocument();
  });

  it("clears the build cache only after confirmation", async () => {
    renderWithProviders(<DiskUsage />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear build cache" }));
    let dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(cleared()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Clear build cache" }));
    dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear build cache" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Freed 13 GB"));
    expect(cleared()).toHaveLength(1);
  });
});

describe("Volumes page usage filter and sizes", () => {
  it("offers only volumes known to be unused, largest first, with their measured size", async () => {
    renderWithProviders(<Volumes />, "/volumes?usage=unused&sort=size");
    expect(await screen.findByText("3.0 GB")).toBeInTheDocument();
    const names = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(names).toHaveLength(2);
    expect(names[0]).toContain(anonymous.slice(0, 12) + "…");
    expect(names[1]).toContain("small");

    fireEvent.click(screen.getByRole("radio", { name: "Show in use volumes" }));
    expect(await screen.findByText("busy")).toBeInTheDocument();
    expect(screen.queryByText("odd")).toBeNull();
    // A name that also exists on every object must not be mistaken for a measured size.
    const row = screen.getByText("constructor").closest("tr");
    expect(row).toHaveTextContent("Unknown");
  });
});
