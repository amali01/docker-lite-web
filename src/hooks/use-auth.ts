import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getAuthConfig,
  getAuthSession,
  login,
  logout,
  setLoginRequired,
  updateCredentials,
} from "@/lib/api/resources";
import { getApiBaseUrl, resetAuthRuntimeState, setAuthRuntimeState } from "@/lib/api/client";
import type {
  AuthLoginPayload,
  UpdateCredentialsPayload,
} from "@/lib/api/types";

export const authSessionQueryKey = ["auth-session"] as const;
export const authConfigQueryKey = ["auth-config"] as const;

export function useAuthSession() {
  return useQuery({
    queryKey: authSessionQueryKey,
    queryFn: async () => {
      const session = await getAuthSession();

      if (!session.authenticated) {
        setAuthRuntimeState({ token: null });
      }

      return session;
    },
    // The server answers "not authenticated" with a normal 200 body
    // (authenticated: false) — this query only throws (isError) on a genuine
    // transport failure (network drop, server restart, 5xx). Those are worth
    // a few automatic retries rather than immediately reporting the caller as
    // signed out.
    retry: 2,
    // Keep checking in the background while the last attempt failed, so the
    // UI recovers on its own once the server/network comes back instead of
    // requiring a manual reload.
    refetchInterval: (query) => (query.state.status === "error" ? 5000 : false),
  });
}

export function useAuthConfig() {
  return useQuery({
    queryKey: authConfigQueryKey,
    queryFn: getAuthConfig,
  });
}

async function refreshAuth(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: authSessionQueryKey }),
    queryClient.invalidateQueries({ queryKey: authConfigQueryKey }),
  ]);
}

export function useLogin() {
  const queryClient = useQueryClient();

  return useMutation({
    // Capture the issuing backend before the request goes out (see setAuthRuntimeState).
    onMutate: () => ({ issuedBy: getApiBaseUrl() }),
    mutationFn: (payload: AuthLoginPayload) => login(payload),
    onSuccess: async (session, _payload, context) => {
      setAuthRuntimeState({
        token: session.token,
        baseUrl: context.issuedBy,
      });
      await refreshAuth(queryClient);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: logout,
    onSuccess: async () => {
      resetAuthRuntimeState();
      await refreshAuth(queryClient);
    },
  });
}

export function useSetLoginRequired() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (required: boolean) => setLoginRequired(required),
    onSuccess: async (config) => {
      // Re-enabling login revokes the server-side token, so drop any local token
      // too — the next session check then routes the user through the login page.
      if (config.loginRequired) {
        resetAuthRuntimeState();
      }
      await refreshAuth(queryClient);
    },
  });
}

export function useUpdateCredentials() {
  const queryClient = useQueryClient();

  return useMutation({
    onMutate: () => ({ issuedBy: getApiBaseUrl() }),
    mutationFn: (payload: UpdateCredentialsPayload) => updateCredentials(payload),
    onSuccess: async (session, _payload, context) => {
      setAuthRuntimeState({
        token: session.token,
        baseUrl: context.issuedBy,
      });
      await refreshAuth(queryClient);
    },
  });
}
