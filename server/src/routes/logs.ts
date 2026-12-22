import { Router } from "express";
import { DockLiteAuth } from "../auth/middleware";
import { openEventStream } from "../http/event-stream";
import { BackendResolver } from "../types";

export function createLogsRouter(resolveBackend: BackendResolver, auth: DockLiteAuth) {
  const router = Router();

  router.get("/containers/:id/logs/stream", async (request, response, next) => {
    try {
      const resolved = await auth.resolveExpressRequest(request);
      auth.assertResolvedRequest(resolved);
      request.dockliteAuth = resolved;

      const backend = await resolveBackend(
        typeof request.query?.engine === "string" ? request.query.engine : undefined,
      );

      await openEventStream(request, response, (stream) =>
        backend.subscribeToContainerLogs(request.params.id, (chunk) => stream.send("log", chunk)),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
