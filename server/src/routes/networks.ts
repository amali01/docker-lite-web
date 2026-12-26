import { Router } from "express";
import { z } from "zod";
import { BackendResolver } from "../types";

const createNetworkSchema = z.object({
  name: z.string().min(1),
  driver: z.string().optional(),
});

export function createNetworksRouter(resolveBackend: BackendResolver) {
  const router = Router();

  router.get("/", async (request, response) => {
    const backend = await resolveBackend(request.get("X-DockLite-Engine"));
    response.json(await backend.listNetworks());
  });

  router.post("/", async (request, response) => {
    const backend = await resolveBackend(request.get("X-DockLite-Engine"));
    response.status(201).json(await backend.createNetwork(createNetworkSchema.parse(request.body)));
  });

  router.delete("/:id", async (request, response) => {
    const backend = await resolveBackend(request.get("X-DockLite-Engine"));
    await backend.removeNetwork(decodeURIComponent(request.params.id));
    response.status(204).send();
  });

  return router;
}
