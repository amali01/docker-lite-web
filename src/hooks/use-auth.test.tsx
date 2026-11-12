import { PropsWithChildren } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, resetAuthRuntimeState, setApiBaseUrl } from "@/lib/api/client";
import type { AuthLoginResponse } from "@/lib/api/types";
import { useUpdateCredentials } from "@/hooks/use-auth";

const updateCredentialsMock = vi.fn<() => Promise<AuthLoginResponse>>();

vi.mock("@/lib/api/resources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/resources")>()),
  updateCredentials: () => updateCredentialsMock(),
}));

describe("useUpdateCredentials", () => {
  const fetchMock = vi.fn((_input: string, _init?: RequestInit) => Promise.resolve(new Response(JSON.stringify({}))));

  beforeEach(() => {
    window.localStorage.clear();
    resetAuthRuntimeState();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetAuthRuntimeState();
  });

  it("binds a reply that lands after a backend switch to the backend that issued it", async () => {
    let reply: (response: AuthLoginResponse) => void = () => {};
    updateCredentialsMock.mockReturnValue(new Promise((resolve) => (reply = resolve)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useUpdateCredentials(), {
      wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

    act(() => result.current.mutate({ username: "admin", password: "new-password" }));
    await waitFor(() => expect(updateCredentialsMock).toHaveBeenCalled());
    setApiBaseUrl("https://b.example");
    await act(async () =>
      reply({ username: "admin", token: "token-from-a", expiresAt: "2099-01-01T00:00:00Z", defaultCredentialsActive: false }),
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    fetchMock.mockClear();
    await apiRequest("/api/engine", { auth: true });
    expect(fetchMock.mock.calls[0]).toEqual([
      "https://b.example/api/engine",
      expect.objectContaining({ headers: expect.not.objectContaining({ Authorization: expect.anything() }) }),
    ]);
  });
});
