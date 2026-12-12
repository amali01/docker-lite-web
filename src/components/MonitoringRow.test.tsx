import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MonitoringRow } from "@/components/MonitoringRow";
import { mockContainers } from "@/lib/mock-data";
import { renderWithProviders } from "@/test/render";

const fetchMock = vi.fn();
const container = mockContainers[0];
const settings = { id: container.id, policy: { name: "no", retries: 0 }, autoRemove: false, patterns: [] };

describe("MonitoringRow", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "PUT") return Promise.resolve(new Response(JSON.stringify(settings)));
      const { patterns } = JSON.parse(String(init.body));
      return Promise.resolve(new Response(JSON.stringify({ ...settings, patterns })));
    });
  });

  it("saves the typed phrases against the settings it last read", async () => {
    renderWithProviders(
      <table>
        <tbody>
          <MonitoringRow container={container} disabled={false} nested={false} onClose={() => {}} />
        </tbody>
      </table>,
    );

    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Log patterns"), { target: { value: "panic, Panic , ,fatal,panic" } });
    fireEvent.click(screen.getByRole("button", { name: "Save log monitoring" }));

    expect(await screen.findByText("Log monitoring updated.")).toBeInTheDocument();
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(String(put?.[0])).toContain(`/api/containers/${container.id}/monitoring`);
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      id: container.id,
      kind: "logs",
      expected: [],
      patterns: ["panic", "Panic", "fatal"],
    });
    await waitFor(() => expect(screen.getByLabelText("Log patterns")).toHaveValue("panic, Panic, fatal"));
  });

  it("locks the restart policy for a container Docker removes on exit", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...settings, autoRemove: true })));
    renderWithProviders(
      <table>
        <tbody>
          <MonitoringRow container={container} disabled={false} nested={false} onClose={() => {}} />
        </tbody>
      </table>,
    );

    expect(await screen.findByText("Docker removes this container when it exits.")).toBeInTheDocument();
    expect(screen.getByLabelText("Auto-restart")).toBeDisabled();
  });
});
