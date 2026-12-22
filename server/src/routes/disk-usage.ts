import { Router } from "express";
import { BackendError, BackendResolver } from "../types";

export function createDiskUsageRouter(resolveBackend: BackendResolver) {
  const router = Router();

  router.get("/", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.getDiskUsage());
    } catch (error) {
      next(error);
    }
  });

  router.post("/clear-build-cache", async (request, response, next) => {
    try {
      // Required, not optional: the confirmation named one engine, and only that one may be cleared.
      const revision = request.get("X-DockLite-Engine");
      if (!revision) throw new BackendError(409, "engine_changed", "Refresh before clearing the build cache.");
      const backend = await resolveBackend(revision);
      response.json(await backend.clearBuildCache());
    } catch (error) {
      next(error);
    }
  });

  return router;
}
