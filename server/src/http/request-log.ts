import type { RequestHandler } from "express";

const SLOW_MS = 500;
const MAX_LINES_PER_MINUTE = 60;

/** Logs one line for a response that took over 500 ms or failed with a 5xx; `now` is injectable for tests. */
export function requestLog(now: () => number = Date.now): RequestHandler {
  let windowStart = 0;
  let lines = 0;
  const write = (log: (line: string) => void, line: string) => {
    if (now() - windowStart >= 60_000) {
      windowStart = now();
      lines = 0;
    }
    lines += 1;
    // A burst can never fill the log: past the cap, one notice per minute.
    if (lines <= MAX_LINES_PER_MINUTE) log(line);
    else if (lines === MAX_LINES_PER_MINUTE + 1) console.warn("[request-log] over 60 lines this minute; suppressing the rest");
  };
  return (request, response, next) => {
    const startedAt = now();
    response.on("finish", () => {
      const ms = now() - startedAt;
      const path = request.originalUrl.split("?")[0];
      // Streams stay open for as long as the viewer does; their duration says nothing.
      if (path.endsWith("/logs/stream") || String(response.getHeader("Content-Type")).includes("text/event-stream")) return;
      const line = `${request.method} ${path} ${response.statusCode} ${Math.round(ms)}ms`;
      if (response.statusCode >= 500) write(console.error, `[server-error] ${line}`);
      else if (ms > SLOW_MS) write(console.warn, `[slow-request] ${line}`);
    });
    next();
  };
}
