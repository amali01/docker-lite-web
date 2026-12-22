import { Router } from "express";
import type { ResourceKind } from "../../../src/lib/api/types";
import { DockLiteAuth } from "../auth/middleware";
import { openEventStream } from "../http/event-stream";
import { BackendResolver } from "../types";

/** Starting a stack fires dozens of events; one message per interval names every list they touched. */
const COALESCE_MS = 250;

/** Tells the browser which lists changed on the engine, whoever changed them. */
export function createEventsRouter(resolveBackend: BackendResolver, auth: DockLiteAuth) {
  const router = Router();

  router.get("/events", async (request, response, next) => {
    try {
      const resolved = await auth.resolveExpressRequest(request);
      auth.assertResolvedRequest(resolved);
      const backend = await resolveBackend(
        typeof request.query?.engine === "string" ? request.query.engine : undefined,
      );

      await openEventStream(request, response, async (stream) => {
        const changed = new Set<ResourceKind>();
        let timer: NodeJS.Timeout | null = null;
        const unsubscribe = await backend.subscribeToChanges((kinds) => {
          for (const kind of kinds) changed.add(kind);
          timer ??= setTimeout(() => {
            timer = null;
            stream.send("change", [...changed]);
            changed.clear();
          }, COALESCE_MS);
        }, stream.close, stream.signal);
        // Only now is nothing missed: the browser refreshes once on this, then follows the changes.
        stream.send("ready", null);
        return () => {
          if (timer) clearTimeout(timer);
          unsubscribe();
        };
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
