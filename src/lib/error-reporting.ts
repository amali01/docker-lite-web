import { ApiClientError } from "@/lib/api/client";
import { reportClientError, type ClientErrorReport } from "@/lib/api/resources";

const DEDUPE_MS = 60_000;
const MAX_TRACKED_MESSAGES = 200;
const lastSentAt = new Map<string, number>();
let warned = false;

function send(report: ClientErrorReport) {
  const message = (report.message || "Unknown error").slice(0, 2000);
  const now = Date.now();
  const last = lastSentAt.get(message);
  if (last !== undefined && now - last < DEDUPE_MS) return;
  if (lastSentAt.size >= MAX_TRACKED_MESSAGES) lastSentAt.clear();
  lastSentAt.set(message, now);

  reportClientError({
    ...report,
    message,
    stack: report.stack?.slice(0, 8000),
    url: window.location.pathname,
  }).catch((error: unknown) => {
    // Never reported or retried: a broken report channel must not feed itself.
    if (warned) return;
    warned = true;
    console.warn("Could not send an error report to the server", error);
  });
}

/** For QueryCache/MutationCache `onError`: only server failures and dropped connections, never expected 4xx. */
export function reportApiError(error: unknown) {
  if (error instanceof ApiClientError && (error.status ?? 0) < 500) return;
  if (error instanceof Error && (error instanceof ApiClientError || error instanceof TypeError)) {
    send({ kind: "api", message: error.message, stack: error.stack });
  }
}

export function installErrorReporting() {
  const onError = (event: ErrorEvent) => {
    send({ kind: "error", message: event.message, stack: event.error instanceof Error ? event.error.stack : undefined });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    send(
      reason instanceof Error
        ? { kind: "unhandledrejection", message: reason.message, stack: reason.stack }
        : { kind: "unhandledrejection", message: String(reason) },
    );
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
