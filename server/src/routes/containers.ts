import { Router } from "express";
import { z } from "zod";
import { BackendError, BackendResolver } from "../types";
import { patternsSchema } from "../monitoring";

const policySchema = z
  .object({
    name: z.enum(["no", "always", "unless-stopped", "on-failure"]),
    retries: z.number().int().min(0).max(2147483647),
  })
  .refine((p) => p.name === "on-failure" || p.retries === 0);
const monitoringChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("policy"), id: z.string(), expected: policySchema, policy: policySchema }),
  z.object({ kind: z.literal("logs"), id: z.string(), expected: patternsSchema, patterns: patternsSchema }),
]);

const runContainerSchema = z.object({
  image: z.string().min(1),
  name: z.string().optional(),
  ports: z.array(
    z.object({
      host: z.string(),
      container: z.string(),
      protocol: z.enum(["tcp", "udp"]).optional(),
    }),
  ),
  envVars: z.array(
    z.object({
      key: z.string(),
      value: z.string(),
    }),
  ),
  volumes: z.array(
    z.object({
      source: z.string(),
      target: z.string(),
      readOnly: z.boolean().optional(),
    }),
  ),
});

const approvedMembers = z.object({ ids: z.array(z.string().min(1)).min(1) }).optional();

const composeProjectSchema = z.object({
  project: z.string().min(1),
});

export function createContainersRouter(resolveBackend: BackendResolver) {
  const router = Router();

  router.get("/", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const rows = await backend.listContainers();
      response.json(
        rows.map((row) => {
          const watch = backend.monitoring?.status(row.id);
          return watch ? { ...row, watch } : row;
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/monitoring", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const { id, policy, autoRemove } = await backend.readPolicy(request.params.id);
      if (!backend.monitoring) throw new BackendError(503, "unavailable", "Log monitoring unavailable.");
      response.json({ id, policy, autoRemove, ...backend.monitoring.settings(id) });
    } catch (error) {
      next(error);
    }
  });

  router.put("/:id/monitoring", async (request, response, next) => {
    try {
      const revision = request.get("X-DockLite-Engine");
      if (!revision) throw new BackendError(409, "engine_changed", "Refresh before editing monitoring settings.");
      const change = monitoringChange.parse(request.body);
      const backend = await resolveBackend(revision);
      const current = await backend.readPolicy(request.params.id);
      if (!backend.monitoring) throw new BackendError(503, "unavailable", "Log monitoring unavailable.");
      const { id, autoRemove } = current;
      const saved = backend.monitoring.settings(id);
      const expected = change.kind === "policy" ? current.policy : saved.patterns;
      if (id !== change.id || JSON.stringify(expected) !== JSON.stringify(change.expected)) {
        throw new BackendError(
          409,
          "settings_changed",
          "Settings changed. Reload the row and review the current values.",
        );
      }
      if (change.kind === "policy") {
        if (autoRemove)
          throw new BackendError(409, "auto_remove", "Auto-removing containers cannot have a restart policy.");
        await backend.updatePolicy(id, change.policy);
      } else {
        backend.monitoring.configure(id, change.patterns);
      }
      const policy = change.kind === "policy" ? (await backend.readPolicy(id)).policy : current.policy;
      response.json({ id, policy, autoRemove, ...backend.monitoring.settings(id) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.getContainerDetails(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/inspect", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.getContainerInspect(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/stats", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.getContainerStats(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.post("/run", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.status(201).json(await backend.runContainer(runContainerSchema.parse(request.body)));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/start", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.startContainer(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/stop", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.stopContainer(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/rebuild", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.rebuildContainer(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/restart", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      response.json(await backend.restartContainer(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:id", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      await backend.removeContainer(request.params.id);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/compose/:project/start", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const { project } = composeProjectSchema.parse(request.params);
      await backend.startComposeProject(project, approvedMembers.parse(request.body)?.ids);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/compose/:project/stop", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const { project } = composeProjectSchema.parse(request.params);
      await backend.stopComposeProject(project, approvedMembers.parse(request.body)?.ids);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.delete("/compose/:project", async (request, response, next) => {
    try {
      const backend = await resolveBackend(request.get("X-DockLite-Engine"));
      const { project } = composeProjectSchema.parse(request.params);
      await backend.removeComposeProject(project, approvedMembers.parse(request.body)?.ids);
      response.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
