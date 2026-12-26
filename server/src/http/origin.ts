import type { RequestHandler } from "express";
import { BackendError } from "../types";

// The split-port dev setup: Vite on :8080 calling the API on :9001.
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** CORS allowlist. An absent Origin is a non-browser request, which CORS ignores. */
export function isLoopbackOrigin(origin?: string) {
  return !origin || LOOPBACK_ORIGIN.test(origin);
}

/**
 * Trust gate for state-changing requests and the WebSocket upgrade, which CORS does not cover. Accepts a missing
 * Origin (non-browser client), an Origin matching the request Host (remote/sameOriginMode), or a loopback Origin.
 */
export function isTrustedOrigin(origin?: string, host?: string) {
  if (!origin) {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    // Opaque origins ("null" from a sandboxed iframe or file://) land here.
    return false;
  }

  return originHost === host?.toLowerCase() || LOOPBACK_ORIGIN.test(origin);
}

/** Mounted on /api regardless of sameOriginMode — CORS is not mounted there. */
export const requireTrustedOrigin: RequestHandler = (request, _response, next) => {
  if (
    !STATE_CHANGING_METHODS.has(request.method) ||
    isTrustedOrigin(request.headers.origin, request.headers.host)
  ) {
    next();
    return;
  }

  next(new BackendError(403, "forbidden_origin", "Request origin is not allowed by DockLite"));
};
