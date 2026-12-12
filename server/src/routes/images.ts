import { Router } from "express";
import { z } from "zod";
import { BackendResolver } from "../types";

const pullImageSchema = z.object({
  image: z.string().min(1),
});

export function createImagesRouter(resolveBackend: BackendResolver) {
  const router = Router();

  router.get("/", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.listImages());
    } catch (error) {
      next(error);
    }
  });

  router.post("/pull", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const payload = pullImageSchema.parse(request.body);
      if (request.get("Accept") !== "application/x-ndjson") {
        response.status(201).json(await backend.pullImage(payload));
        return;
      }
      response.status(200).type("application/x-ndjson").set("Cache-Control", "no-store");
      let last = 0;
      try {
        const image = await backend.pullImage(payload, (message) => {
          if (response.destroyed || response.writableNeedDrain || Date.now() - last < 200) return;
          last = Date.now();
          response.write(JSON.stringify({ message }) + "\n");
        });
        response.end(JSON.stringify({ result: image }) + "\n");
      } catch (error) {
        if (!response.headersSent) throw error;
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : "Image pull failed" }) + "\n");
      }
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:id", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const approval = z
        .strictObject({ tag: z.string().min(1).optional(), tags: z.array(z.string()).optional() })
        .optional()
        .parse(request.body);
      await backend.removeImage(request.params.id, approval?.tag, approval?.tags);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
