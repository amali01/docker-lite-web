import { Router } from "express";
import { z } from "zod";
import { DockLiteAuth } from "../auth/middleware";
import { hashPassword, verifyPassword } from "../auth/password";
import { BackendError } from "../types";

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

const updateCredentialsSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

const loginRequiredSchema = z.object({
  required: z.boolean(),
});

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_THROTTLE_MAX_KEYS = 1_000;

interface LoginAttempts {
  failures: number;
  pending: number;
  resetAt: number;
}

/**
 * Windowed per-IP cap on failed logins: argon2 alone is not a brute-force
 * barrier once DOCKLITE_REMOTE_ENABLED is on. A successful login clears the
 * counter, and the window always expires, so the only admin is never locked
 * out permanently.
 *
 * ponytail: in-memory Map — single process only, and it forgets everything on
 * restart. Move to a shared store (Redis/SQLite) if DockLite ever runs more
 * than one instance behind a load balancer. The size cap below is a crude
 * guard against an attacker growing the map by rotating source IPs.
 */
export function createLoginThrottle(now: () => number = Date.now) {
  const attempts = new Map<string, LoginAttempts>();

  return {
    retryAfterSeconds(key: string): number | null {
      const entry = attempts.get(key);

      if (!entry) {
        return null;
      }

      if (entry.resetAt <= now()) {
        if (entry.pending === 0) {
          attempts.delete(key);
          return null;
        }
        // Sign-ins still in flight carry into a fresh window and keep counting against it.
        entry.failures = 0;
        entry.resetAt = now() + LOGIN_WINDOW_MS;
      }

      return entry.failures + entry.pending >= LOGIN_MAX_FAILURES ? Math.ceil((entry.resetAt - now()) / 1000) : null;
    },
    /** Null when every tracked slot has a sign-in in flight: the caller refuses rather than grow the map. */
    reserve(key: string): LoginAttempts | null {
      const existing = attempts.get(key);

      if (existing) {
        // Renew an expired window in place so in-flight reservations still land on this entry.
        if (existing.resetAt <= now()) {
          existing.failures = 0;
          existing.resetAt = now() + LOGIN_WINDOW_MS;
        }
        existing.pending += 1;
        return existing;
      }

      if (attempts.size >= LOGIN_THROTTLE_MAX_KEYS) {
        // Make room from idle entries only: expired ones first, then the oldest (Map keeps insertion order).
        for (const [candidate, value] of attempts) {
          if (value.pending === 0 && value.resetAt <= now()) attempts.delete(candidate);
        }
        for (const [candidate, value] of attempts) {
          if (attempts.size < LOGIN_THROTTLE_MAX_KEYS) break;
          if (value.pending === 0) attempts.delete(candidate);
        }
        if (attempts.size >= LOGIN_THROTTLE_MAX_KEYS) return null;
      }

      const entry = { failures: 0, pending: 1, resetAt: now() + LOGIN_WINDOW_MS };
      attempts.set(key, entry);
      return entry;
    },
    finish(key: string, entry: LoginAttempts, result: "failure" | "success" | "cancel"): void {
      if (attempts.get(key) !== entry) return;
      entry.pending -= 1;
      if (result === "failure") entry.failures += 1;
      if (result === "success") entry.failures = 0;
      if (entry.pending === 0 && entry.failures === 0) attempts.delete(key);
    },
  };
}

export function createAuthRouter(auth: DockLiteAuth) {
  const router = Router();
  const loginThrottle = createLoginThrottle();

  router.get("/session", async (request, response, next) => {
    try {
      response.json(await auth.buildSessionState(await auth.resolveExpressRequest(request)));
    } catch (error) {
      next(error);
    }
  });

  router.post("/login", async (request, response, next) => {
    const clientKey = request.ip ?? request.socket.remoteAddress ?? "unknown";
    let reservation: LoginAttempts | null = null;
    try {
      const retryAfter = loginThrottle.retryAfterSeconds(clientKey);

      if (retryAfter !== null) {
        response.status(429).set("Retry-After", String(retryAfter)).json({
          error: {
            code: "too_many_login_attempts",
            message: `Too many failed sign-in attempts. Try again in ${retryAfter} second(s).`,
          },
        });
        return;
      }

      reservation = loginThrottle.reserve(clientKey);
      if (!reservation) {
        response.status(429).set("Retry-After", "1").json({
          error: { code: "too_many_login_attempts", message: "Too many sign-in attempts right now. Try again in a moment." },
        });
        return;
      }
      const resolved = await auth.resolveExpressRequest(request);
      const payload = loginSchema.parse(request.body);

      if (
        payload.username !== resolved.config.adminUsername ||
        !(await verifyPassword(resolved.config.adminPasswordHash, payload.password))
      ) {
        loginThrottle.finish(clientKey, reservation, "failure");
        reservation = null;
        response.status(401).json({
          error: {
            code: "invalid_credentials",
            message: "The admin username or password is incorrect",
          },
        });
        return;
      }

      loginThrottle.finish(clientKey, reservation, "success");
      reservation = null;
      response.json(auth.issueAuthResponse(resolved.config));
    } catch (error) {
      if (reservation) loginThrottle.finish(clientKey, reservation, "cancel");
      next(error);
    }
  });

  router.post("/logout", (_request, response) => {
    response.status(204).send();
  });

  // EventSource and WebSocket cannot send an Authorization header, so a stream
  // is opened with a ticket from here instead of with the bearer token. One
  // ticket per connection attempt — reconnects must come back for a new one.
  router.post("/stream-ticket", auth.requireAuth(), async (request, response, next) => {
    try {
      const resolved = request.dockliteAuth ?? await auth.resolveExpressRequest(request);
      response.json(auth.issueStreamTicket(resolved.config));
    } catch (error) {
      next(error);
    }
  });

  router.get("/config", auth.requireAuth(), async (request, response, next) => {
    try {
      const resolved = request.dockliteAuth ?? await auth.resolveExpressRequest(request);
      response.json(auth.getConfigView(resolved.config));
    } catch (error) {
      next(error);
    }
  });

  router.post("/credentials", auth.requireAuth(), async (request, response, next) => {
    try {
      const resolved = request.dockliteAuth ?? await auth.resolveExpressRequest(request);
      const payload = updateCredentialsSchema.parse(request.body);
      const nextConfig = await auth.configStore.write({
        ...resolved.config,
        adminUsername: payload.username.trim(),
        adminPasswordHash: await hashPassword(payload.password),
        authVersion: resolved.config.authVersion + 1,
        defaultCredentialsActive: false,
      });

      response.json(auth.issueAuthResponse(nextConfig));
    } catch (error) {
      next(error);
    }
  });

  router.post("/login-required", auth.requireAuth(), async (request, response, next) => {
    try {
      const resolved = request.dockliteAuth ?? await auth.resolveExpressRequest(request);
      const { required } = loginRequiredSchema.parse(request.body);

      if (!required && !auth.allowAuthBypass) {
        throw new BackendError(
          400,
          "login_required_locked",
          "Login can't be disabled while DockLite is reachable over the network.",
        );
      }

      const nextConfig = await auth.configStore.write({
        ...resolved.config,
        loginRequired: required,
        // Re-enabling login revokes every existing token so a fresh sign-in is
        // required; disabling leaves tokens alone (bypass is active anyway).
        authVersion: required ? resolved.config.authVersion + 1 : resolved.config.authVersion,
      });

      response.json(auth.getConfigView(nextConfig));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
