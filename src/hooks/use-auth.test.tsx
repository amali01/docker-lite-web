import { PropsWithChildren } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, resetAuthRuntimeState, setApiBaseUrl } from "@/lib/api/client";
import { useUpdateCredentials } from "@/hooks/use-auth";

describe("useUpdateCredentials", () => {
  let replyFromA: (response: Response) => void = () => {};
  const fetchMock = vi.fn((input: string, _init?: RequestInit) =>
    input.endsWith("/api/auth/credentials")
      ? new Promise<Response>((resolve) => (replyFromA = resolve))
      : Promise.resolve(new Response(JSON.stringify({}))),
  );

  beforeEach(() => {
    window.localStorage.clear();
    resetAuthRuntimeState();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetAuthRuntimeState();
  });

  it("binds a reply that lands after a backend switch to the backend that issued it", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useUpdateCredentials(), {
      wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

    act(() => result.current.mutate({ username: "admin", password: "new-password" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:9001/api/auth/credentials", expect.anything()));
    setApiBaseUrl("https://b.example");
    const token = { username: "admin", token: "token-from-a", expiresAt: "2099-01-01T00:00:00Z", defaultCredentialsActive: false };
    await act(async () => replyFromA(new Response(JSON.stringify(token))));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    fetchMock.mockClear();
    await apiRequest("/api/engine", { auth: true });
    await apiRequest("/api/engine", { baseUrl: "http://127.0.0.1:9001", auth: true });
    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty("Authorization");
    expect(fetchMock.mock.calls[1][1]?.headers).toHaveProperty("Authorization", "Bearer token-from-a");
  });
});
