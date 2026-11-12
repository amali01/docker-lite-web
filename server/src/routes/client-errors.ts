import { Router } from "express";
import { z } from "zod";

const MAX_REPORTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
const MAX_STACK_LINES = 20;

const clientErrorSchema = z.object({
  kind: z.enum(["error", "unhandledrejection", "api"]),
  message: z.string().min(1).max(2000),
  stack: z.string().max(8000).optional(),
  url: z.string().max(500).optional(),
});

// Credentials never reach the log. Query strings go entirely (matching parameter names
// could be dodged with percent-encoding), as do bearer tokens and JWT-shaped strings.
const redact = (value: string) =>
  value
    // Everything up to whitespace or a quote is query (")" is legal in one); a stack frame's
    // trailing ":line:col" and ")" are put back so the location survives.
    .replace(/\?[^\s"'`<>]*/g, (query) => `?[query removed]${/(?::\d+:\d+)?\)?$/.exec(query)?.[0] ?? ""}`)
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted-jwt]");
// Control characters out, so a report cannot forge extra log lines; the stack keeps its own newlines.
const oneLine = (value: string) => redact(value).replace(/\p{Cc}/gu, " ");
const keepNewlines = (value: string) => redact(value).replace(/(?!\n)\p{Cc}/gu, " ");

/** Receives browser-side failures and writes them to the server log; `now` is injectable for tests. */
export function createClientErrorsRouter(now: () => number = Date.now) {
  const router = Router();
  let windowStart = 0;
  let count = 0;
  let limitLogged = false;

  router.post("/", (request, response) => {
    const report = clientErrorSchema.parse(request.body);

    if (now() - windowStart >= WINDOW_MS) {
      windowStart = now();
      count = 0;
      limitLogged = false;
    }
    if (count >= MAX_REPORTS_PER_MINUTE) {
      if (!limitLogged) {
        limitLogged = true;
        console.error("[client-error] rate limit reached, dropping reports for this minute");
      }
      response.status(429).end();
      return;
    }
    count += 1;

    const stack = report.stack
      ? keepNewlines(report.stack).split("\n").slice(0, MAX_STACK_LINES).map((line) => `  ${line}`)
      : [];
    console.error(
      [`[client-error] ${report.kind} ${oneLine(report.message)} @ ${oneLine(report.url ?? "unknown")}`, ...stack].join("\n"),
    );
    response.status(204).end();
  });

  return router;
}
