import type { Request, Response } from "express";

const MAX_BACKLOG_BYTES = 1024 * 1024;

export interface EventStream {
  send(event: string, data: unknown): void;
  /** Ends the response; the browser then reconnects. */
  close(): void;
  /** Aborted once nobody is listening, also while the subscription is still being set up. */
  signal: AbortSignal;
}

/** Holds a response open as server-sent events for as long as the browser listens. */
export async function openEventStream(
  request: Request,
  response: Response,
  subscribe: (stream: EventStream) => Promise<() => void>,
) {
  // Left while the request was still being checked: the "close" below has already been and gone.
  if (response.destroyed) return;

  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache");
  response.setHeader("Connection", "keep-alive");
  response.flushHeaders();

  const listening = new AbortController();
  let cleaned = false;
  let heartbeat: NodeJS.Timeout | null = null;
  let unsubscribe: (() => void) | null = null;

  // Registered before the subscribe await below: if the client aborts
  // while we're still waiting on the backend, this still fires and tears
  // down whatever has been set up so far.
  // `drop` destroys instead of ending: end() would wait to flush a backlog the peer never reads.
  const cleanup = (drop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) clearInterval(heartbeat);
    unsubscribe?.();
    listening.abort();
    if (drop) response.destroy();
    else if (!response.writableEnded) response.end();
  };

  // A reader this far behind gets dropped rather than buffered without
  // bound; its EventSource reconnects.
  const write = (text: string) => {
    if (cleaned) return;
    response.write(text);
    if (response.writableLength > MAX_BACKLOG_BYTES) cleanup(true);
  };

  request.on("close", () => cleanup());

  let subscribed: () => void;
  try {
    subscribed = await subscribe({
      send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      close: () => cleanup(),
      signal: listening.signal,
    });
  } catch (error) {
    // The headers are gone, so there is no error response left to send.
    if (!cleaned) console.warn("Event stream could not start:", error instanceof Error ? error.message : error);
    cleanup();
    return;
  }

  // The client may have already aborted while the await above was in
  // flight (the "close" event fires only once, before this code resumes)
  // or the socket may already be gone without the event having fired yet.
  // Either way, the subscription and heartbeat below must not outlive it.
  if (cleaned || request.destroyed) {
    subscribed();
    return;
  }

  unsubscribe = subscribed;
  heartbeat = setInterval(() => write(": heartbeat\n\n"), 15000);
}
