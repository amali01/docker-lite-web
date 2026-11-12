import type { RequestHandler } from "express";

const SLOW_MS = 500;

/** Logs one line for a response that took over 500 ms or failed with a 5xx; `now` is injectable for tests. */
export function requestLog(now: () => number = Date.now): RequestHandler {
  return (request, response, next) => {
    const startedAt = now();
    response.on("finish", () => {
      const ms = now() - startedAt;
      const path = request.originalUrl.split("?")[0];
      // Streams stay open for as long as the viewer does; their duration says nothing.
      if (path.endsWith("/logs/stream") || String(response.getHeader("Content-Type")).includes("text/event-stream")) return;
      const line = `${request.method} ${path} ${response.statusCode} ${Math.round(ms)}ms`;
      if (response.statusCode >= 500) console.error(`[server-error] ${line}`);
      else if (ms > SLOW_MS) console.warn(`[slow-request] ${line}`);
    });
    next();
  };
}
