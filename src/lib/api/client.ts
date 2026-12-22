import { ApiErrorResponse } from "./types";

const LOCAL_STORAGE_KEY = "docklite.api-base-url";
const AUTH_TOKEN_STORAGE_KEY = "docklite.auth-token";
const AUTH_TOKEN_BASE_URL_STORAGE_KEY = "docklite.auth-token-base-url";
const DEFAULT_API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://127.0.0.1:9001";

type AuthRuntimeState = {
  token: string | null;
  /** The backend that issued `token`; it is only ever sent back there. */
  tokenBaseUrl: string | null;
};

/**
 * The absolute backend a request with this base URL actually reaches, resolved
 * the way fetch resolves it (an empty or "/prefix" base is the page's origin).
 * The token binding compares these, never the raw strings.
 */
export function resolveBackend(baseUrl: string) {
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return URL.canParse(`${trimmed}/`, origin) ? new URL(`${trimmed}/`, origin).href : trimmed;
}

const authRuntimeState: AuthRuntimeState = {
  token: typeof window === "undefined" ? null : window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY),
  // A token stored before the binding existed belongs to whatever backend is configured now.
  tokenBaseUrl:
    typeof window === "undefined"
      ? null
      : (window.localStorage.getItem(AUTH_TOKEN_BASE_URL_STORAGE_KEY) ?? resolveBackend(getApiBaseUrl())),
};

export class ApiClientError extends Error {
  code: string;
  details?: string;
  status?: number;

  constructor(message: string, code = "unknown_error", details?: string) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.details = details;
  }
}

/**
 * `baseUrl` is the backend that issued the token; pass the one captured when
 * the sign-in request started, so a reply landing after the backend URL
 * changed stays bound to the backend that sent it. Defaults to the current one.
 */
export function setAuthRuntimeState(state: { token?: string | null; baseUrl?: string }) {
  if (typeof state.token !== "undefined") {
    authRuntimeState.token = state.token;
    authRuntimeState.tokenBaseUrl = state.token ? resolveBackend(state.baseUrl ?? getApiBaseUrl()) : null;

    if (typeof window !== "undefined") {
      if (state.token && authRuntimeState.tokenBaseUrl !== null) {
        window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, state.token);
        window.localStorage.setItem(AUTH_TOKEN_BASE_URL_STORAGE_KEY, authRuntimeState.tokenBaseUrl);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
        window.localStorage.removeItem(AUTH_TOKEN_BASE_URL_STORAGE_KEY);
      }
    }
  }
}

export function resetAuthRuntimeState() {
  setAuthRuntimeState({ token: null });
}

export function getAuthToken() {
  return authRuntimeState.token;
}

export function getApiBaseUrl() {
  if (typeof window === "undefined") {
    return DEFAULT_API_BASE_URL;
  }

  return window.localStorage.getItem(LOCAL_STORAGE_KEY) ?? DEFAULT_API_BASE_URL;
}

export function setApiBaseUrl(url: string) {
  if (typeof window === "undefined") {
    return;
  }

  // Compare what would be stored with what is, both resolved as requests resolve them.
  const stored = url.trim() ? url.trim().replace(/\/+$/, "") : DEFAULT_API_BASE_URL;
  if (resolveBackend(stored) !== resolveBackend(getApiBaseUrl())) {
    resetAuthRuntimeState();
  }

  if (!url.trim()) {
    window.localStorage.removeItem(LOCAL_STORAGE_KEY);
    return;
  }

  window.localStorage.setItem(LOCAL_STORAGE_KEY, url.trim().replace(/\/+$/, ""));
}

// The mounted resource view owns the target for reads, streams and writes.
let target: { base: string; revision?: string } | undefined;
export function bindTarget(revision?: string) {
  target = { base: resolveBackend(getApiBaseUrl()), revision };
}
export function currentTarget() {
  return target;
}

function expectedEngine() {
  if (target && target.base !== resolveBackend(getApiBaseUrl())) {
    throw new Error("Backend changed. Reload before continuing.");
  }
  return target?.revision;
}

type ApiRequestInit = RequestInit & {
  baseUrl?: string;
  auth?: boolean;
  onProgress?: (message: string) => void;
  /** For a read that legitimately takes longer than the default 25 s. */
  timeoutMs?: number;
};

export async function apiRequest<T>(path: string, init?: ApiRequestInit): Promise<T> {
  const { baseUrl, auth, onProgress, timeoutMs, headers: callerHeaders, ...rest } = init ?? {};
  const includeAuth = auth ?? false;
  // Trimmed once and used for both the fetch and the token check, so they cannot disagree ("/" + "/api" would be "//api").
  const requestBase = (baseUrl ?? getApiBaseUrl()).trim().replace(/\/+$/, "");

  // Caller headers merge over the defaults (Accept/Content-Type: caller wins,
  // matching normal fetch-wrapper convention), but the bearer token is applied
  // last so a caller can never silently override or drop it when `auth: true`
  // was requested.
  const revision = /^\/api\/(containers|volumes|networks|images|disk-usage)(\/|$)/.test(path) ? expectedEngine() : undefined;
  const headers = {
    ...(revision ? { "X-DockLite-Engine": revision } : {}),
    Accept: onProgress ? "application/x-ndjson" : "application/json",
    "Content-Type": "application/json",
    ...callerHeaders,
    // Only to the backend that issued it: never to a URL being tested, nor to a
    // backend another tab switched the shared base URL to.
    ...(includeAuth && authRuntimeState.token && authRuntimeState.tokenBaseUrl === resolveBackend(requestBase)
      ? { Authorization: `Bearer ${authRuntimeState.token}` }
      : {}),
  };

  if (!rest.method || rest.method === "GET") {
    const deadline = AbortSignal.timeout(timeoutMs ?? 25_000);
    rest.signal = rest.signal ? AbortSignal.any([rest.signal, deadline]) : deadline;
  }
  const response = await fetch(`${requestBase}${path}`, {
    ...rest,
    headers,
  });

  if (!response.ok) {
    let errorBody: ApiErrorResponse | undefined;

    try {
      errorBody = (await response.json()) as ApiErrorResponse;
    } catch {
      const error = new ApiClientError(`Request failed with status ${response.status}`, "http_error");
      error.status = response.status;
      throw error;
    }

    const error = new ApiClientError(
      errorBody?.error?.message ?? `Request failed with status ${response.status}`,
      errorBody?.error?.code ?? "http_error",
      errorBody?.error?.details,
    );
    error.status = response.status;
    if (errorBody?.error?.code === "engine_changed") window.dispatchEvent(new Event("docklite:engine-changed"));
    throw error;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  if (onProgress && response.body && response.headers.get("content-type")?.includes("application/x-ndjson")) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Pull connection closed. Refresh images to check the result.");
      pending += value;
      const frames = pending.split("\n");
      pending = frames.pop() ?? "";
      for (const frame of frames) {
        const event: { error?: string; result?: T; message?: string } = JSON.parse(frame);
        if (event.error) throw new Error(event.error);
        if (event.result) return event.result;
        if (event.message) onProgress(event.message);
      }
    }
  }
  return (await response.json()) as T;
}

/**
 * Builds the URL for a stream without any credential on it. This is the single
 * seam that owns base-URL resolution and the http→ws protocol flip for both
 * stream kinds. It has no `http` transport on purpose: ordinary fetch requests
 * keep their Bearer header (see apiRequest) and must never carry a credential
 * in the URL.
 */
export function resolveStreamEndpoint(path: string, transport: "sse" | "websocket" = "sse"): URL {
  // Resolve against the page origin so a relative or empty base URL
  // (same-origin deploy, or a "/prefix" configured in Settings) still yields a
  // valid absolute URL instead of throwing. An absolute base ignores the origin.
  const origin = typeof window !== "undefined" ? window.location.origin : undefined;
  const httpUrl = new URL(`${getApiBaseUrl()}${path}`, origin);

  const url =
    transport === "websocket"
      ? new URL(
          `${httpUrl.protocol === "https:" ? "wss:" : "ws:"}//${httpUrl.host}${httpUrl.pathname}${httpUrl.search}`,
        )
      : httpUrl;

  const revision = expectedEngine();
  if (revision) url.searchParams.set("engine", revision);
  return url;
}

/**
 * EventSource and WebSocket cannot set an Authorization header. Rather than put
 * the long-lived bearer token in the URL — where it lands in server access
 * logs, proxy logs and browser history — mint a single-use, short-TTL ticket
 * over a normal authenticated request and spend that instead. Every connection
 * attempt, reconnects included, needs its own ticket: the server invalidates
 * one the moment it is redeemed.
 */
export async function attachStreamTicket(url: URL): Promise<URL> {
  // No token means either auth-bypass mode (a loopback server with login
  // disabled authenticates every request anyway) or a signed-out client.
  // Neither can mint a ticket, and the first does not need one.
  if (!authRuntimeState.token) {
    return url;
  }

  const { ticket } = await apiRequest<{ ticket: string; expiresAt: string }>("/api/auth/stream-ticket", {
    method: "POST",
    auth: true,
  });

  url.searchParams.set("ticket", ticket);

  return url;
}
