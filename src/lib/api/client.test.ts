import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiRequest,
  attachStreamTicket,
  getApiBaseUrl,
  getAuthToken,
  resetAuthRuntimeState,
  resolveBackend,
  resolveStreamEndpoint,
  setApiBaseUrl,
  setAuthRuntimeState,
} from "@/lib/api/client";

const fetchMock = vi.fn();

describe("api client auth behavior", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    window.localStorage.clear();
    resetAuthRuntimeState();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    resetAuthRuntimeState();
  });

  it("uses the stored backend base url", () => {
    setApiBaseUrl("http://127.0.0.1:9001");

    expect(getApiBaseUrl()).toBe("http://127.0.0.1:9001");
  });

  it("does not send the stored token to another backend", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    setAuthRuntimeState({ token: "secret" });
    await apiRequest("/api/engine", { baseUrl: "https://other.example", auth: true });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("clears the token when saving a different backend", () => {
    setAuthRuntimeState({ token: "secret" });
    setApiBaseUrl("https://other.example");
    expect(getAuthToken()).toBeNull();
    expect(window.localStorage.getItem("docklite.auth-token")).toBeNull();
  });

  it("does not send this tab's token after another tab switches the shared backend URL", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    setAuthRuntimeState({ token: "token-for-a" });
    // Another tab saved a different backend: only the shared storage changes, not this tab's memory.
    window.localStorage.setItem("docklite.api-base-url", "https://b.example");

    await apiRequest("/api/engine", { auth: true });

    expect(fetchMock.mock.calls[0][0]).toBe("https://b.example/api/engine");
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("keeps a token bound to the backend that issued it, even when it lands after a URL change", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));
    setApiBaseUrl("https://b.example");
    // A sign-in reply from backend A arriving late, after the user switched to B.
    setAuthRuntimeState({ token: "token-for-a", baseUrl: "http://127.0.0.1:9001/" });

    await apiRequest("/api/engine", { auth: true });
    await apiRequest("/api/engine", { baseUrl: "http://127.0.0.1:9001", auth: true });

    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
    expect(fetchMock.mock.calls[1][1].headers).toHaveProperty("Authorization", "Bearer token-for-a");
  });

  it("resolves backends the way fetch does before comparing them", () => {
    const origin = window.location.origin;
    expect(resolveBackend("http://127.0.0.1:9001/")).toBe(resolveBackend("http://127.0.0.1:9001"));
    expect(resolveBackend("")).toBe(`${origin}/`);
    expect(resolveBackend("/")).toBe(`${origin}/`);
    expect(resolveBackend("/prefix/")).toBe(`${origin}/prefix/`);
  });

  it("treats a saved '/' as the page origin, a different backend from the default", () => {
    setAuthRuntimeState({ token: "token-for-default" });
    setApiBaseUrl("/");
    expect(getAuthToken()).toBeNull();
  });

  it("does not send the token on a request whose explicit base resolves elsewhere", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));
    setAuthRuntimeState({ token: "token-for-default" });
    await apiRequest("/api/engine", { baseUrl: "", auth: true });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("sends a '/' base to the page origin, where its binding points, not to a host called 'api'", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));
    setAuthRuntimeState({ token: "same-origin-token", baseUrl: "/" });
    await apiRequest("/api/engine", { baseUrl: "/", auth: true });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/engine");
    expect(fetchMock.mock.calls[0][1].headers).toHaveProperty("Authorization", "Bearer same-origin-token");
  });

  it("persists the binding of a same-origin token so it survives a reload", () => {
    setAuthRuntimeState({ token: "same-origin-token", baseUrl: "" });
    expect(window.localStorage.getItem("docklite.auth-token")).toBe("same-origin-token");
    expect(window.localStorage.getItem("docklite.auth-token-base-url")).toBe(`${window.location.origin}/`);
  });

  it("adds the bearer token to authenticated requests", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ authenticated: false })));
    setAuthRuntimeState({
      token: "jwt-token",
    });

    await apiRequest("/api/auth/session", { auth: true });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:9001/api/auth/session",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer jwt-token",
        }),
      }),
    );
  });

  it("opens a stream with a single-use ticket instead of the bearer token", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ticket: "one-shot-ticket", expiresAt: "2026-01-01T00:00:00.000Z" })),
    );
    setAuthRuntimeState({ token: "stream-token" });

    const url = await attachStreamTicket(resolveStreamEndpoint("/api/containers/demo/logs/stream"));

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:9001/api/auth/stream-ticket",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer stream-token" }),
      }),
    );
    expect(url.toString()).toBe(
      "http://127.0.0.1:9001/api/containers/demo/logs/stream?ticket=one-shot-ticket",
    );
    expect(url.toString()).not.toContain("stream-token");
    expect(url.searchParams.has("access_token")).toBe(false);
  });

  it("skips the ticket round-trip when there is no token (auth-bypass mode)", async () => {
    const url = await attachStreamTicket(resolveStreamEndpoint("/api/containers/demo/logs/stream"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(url.search).toBe("");
  });

  it("tickets a websocket endpoint too, preserving its other query params", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ticket: "ws-ticket", expiresAt: "2026-01-01T00:00:00.000Z" })),
    );
    setAuthRuntimeState({ token: "ws-token" });

    const endpoint = resolveStreamEndpoint("/api/containers/demo/exec", "websocket");
    endpoint.searchParams.set("cols", "80");

    const url = await attachStreamTicket(endpoint);

    expect(url.protocol).toBe("ws:");
    expect(url.searchParams.get("cols")).toBe("80");
    expect(url.searchParams.get("ticket")).toBe("ws-ticket");
    expect(url.toString()).not.toContain("ws-token");
  });

  it("merges caller-supplied headers with the auth/default headers instead of replacing them", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    setAuthRuntimeState({ token: "jwt-token" });

    await apiRequest("/api/engine", {
      auth: true,
      headers: { "X-Custom": "value" },
    });

    const [, requestInit] = fetchMock.mock.calls[0];
    expect(requestInit.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Custom": "value",
      Authorization: "Bearer jwt-token",
    });
  });

  it("keeps default headers unchanged when a caller passes none", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    await apiRequest("/api/engine");

    const [, requestInit] = fetchMock.mock.calls[0];
    expect(requestInit.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
  });

  it("does not forward baseUrl or auth as stray fetch options", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    await apiRequest("/api/engine", { baseUrl: "http://example.test", auth: true });

    const [requestedUrl, requestInit] = fetchMock.mock.calls[0];
    expect(requestedUrl).toBe("http://example.test/api/engine");
    expect(requestInit).not.toHaveProperty("baseUrl");
    expect(requestInit).not.toHaveProperty("auth");
  });

  it("never puts the auth token in an ordinary fetch url", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    setAuthRuntimeState({ token: "jwt-token" });

    await apiRequest("/api/engine", { auth: true });

    const [requestedUrl] = fetchMock.mock.calls[0];
    expect(String(requestedUrl)).not.toContain("access_token");
    expect(String(requestedUrl)).toBe("http://127.0.0.1:9001/api/engine");
  });

  it("builds a websocket stream endpoint carrying no credential at all", () => {
    setAuthRuntimeState({ token: "ws-token" });

    const url = resolveStreamEndpoint("/api/containers/demo/exec", "websocket");

    expect(url.protocol).toBe("ws:");
    expect(url.host).toBe("127.0.0.1:9001");
    expect(url.pathname).toBe("/api/containers/demo/exec");
    expect(url.search).toBe("");
    expect(url.toString()).not.toContain("ws-token");
  });

  it("uses wss when the backend base url is https", () => {
    setApiBaseUrl("https://remote.example:9443");
    setAuthRuntimeState({ token: "ws-token" });

    const url = resolveStreamEndpoint("/api/containers/demo/exec", "websocket");

    expect(url.protocol).toBe("wss:");
    expect(url.host).toBe("remote.example:9443");
  });

  it("never puts the bearer token in a stream url", () => {
    setAuthRuntimeState({ token: "stream-token" });

    const sse = resolveStreamEndpoint("/api/containers/demo/logs/stream", "sse");

    expect(sse.searchParams.has("access_token")).toBe(false);
    expect(sse.toString()).not.toContain("stream-token");
  });

  it("preserves a configured base-url path prefix in a websocket endpoint", () => {
    setApiBaseUrl("https://host.example/proxy");

    const ws = resolveStreamEndpoint("/api/containers/demo/exec", "websocket");

    expect(ws.protocol).toBe("wss:");
    expect(ws.host).toBe("host.example");
    expect(ws.pathname).toBe("/proxy/api/containers/demo/exec");
  });

  it("resolves a relative/same-origin base against the page origin", () => {
    // e.g. VITE_API_BASE_URL="" or a "/docklite" prefix — must not throw.
    setApiBaseUrl("/docklite");

    const sse = resolveStreamEndpoint("/api/containers/demo/logs/stream", "sse");
    expect(sse.origin).toBe(window.location.origin);
    expect(sse.pathname).toBe("/docklite/api/containers/demo/logs/stream");

    const ws = resolveStreamEndpoint("/api/containers/demo/exec", "websocket");
    expect(ws.host).toBe(window.location.host);
    expect(["ws:", "wss:"]).toContain(ws.protocol);
  });
});
