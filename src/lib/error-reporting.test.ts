import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@/lib/api/client";
import { installErrorReporting, reportApiError } from "@/lib/error-reporting";

const fetchMock = vi.fn();
let uninstall: () => void;

function apiError(status: number, message: string) {
  const error = new ApiClientError(message, "http_error");
  error.status = status;
  return error;
}

function postedBodies() {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

describe("error reporting", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    uninstall = installErrorReporting();
  });

  afterEach(() => {
    uninstall();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts one report with the right body for a window error", async () => {
    window.dispatchEvent(new ErrorEvent("error", { message: "window boom", error: new Error("window boom") }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/client-errors");
    expect(postedBodies()[0]).toMatchObject({ kind: "error", message: "window boom", url: window.location.pathname });
    expect(postedBodies()[0].stack).toEqual(expect.stringContaining("window boom"));
  });

  it("posts an unhandled rejection", async () => {
    const event = new Event("unhandledrejection");
    Object.defineProperty(event, "reason", { value: new Error("rejected thing") });
    window.dispatchEvent(event);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(postedBodies()[0]).toMatchObject({ kind: "unhandledrejection", message: "rejected thing" });
  });

  it("posts the same message only once within 60 s", async () => {
    window.dispatchEvent(new ErrorEvent("error", { message: "repeat me" }));
    window.dispatchEvent(new ErrorEvent("error", { message: "repeat me" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not report a 404 but does report a 500", async () => {
    reportApiError(apiError(404, "not found"));
    expect(fetchMock).not.toHaveBeenCalled();
    reportApiError(apiError(500, "server exploded"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(postedBodies()[0]).toMatchObject({ kind: "api", message: "server exploded" });
  });

  it("does not report again, or throw, when the report itself fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(() => reportApiError(apiError(503, "down"))).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
